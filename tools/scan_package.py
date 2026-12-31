"""Scans a packaged ResearchBase for what must not ship (TC-SEC-01, REQ-GEN-04, REQ-GEN-12).

Run after `npm run package` in apps/desktop:

    python tools/scan_package.py [--strict] [apps/desktop/release/release/ResearchBase-<platform>-<arch>]

It reads the application archive (`resources/app.asar`) entry by entry, and the files beside the executable, and
fails on:
- an archive entry outside what the packaging script stages (the four bundles, `package.json`, `pdfjs/`, `ui/`);
- an archive entry or a file beside the executable with a name that must not ship: source maps, tests, fixtures,
  environment files, keys, credential files, databases, TypeScript sources;
- a text file too large to scan (over 64 MB), in the archive or beside it;
- text that looks like a credential (the patterns of `check_project.py`);
- an absolute path into a person's home folder (`C:\\Users\\<name>` with any number of backslashes, `/c/Users/<name>`,
  `/mnt/c/Users/<name>`, `/Users/<name>`, `/home/<name>`), which would name the account that built it;
- the builder's identity: the local Git user's name and email address, the operating system's account name and the
  computer's name (each of four characters or more, and not a generic name such as `admin`; one of six characters or
  fewer only as a whole word); searched in text, and in the executable as ASCII and as UTF-16 (its version resource is
  written by the packaging script), which is also searched for home paths. A finding names the source (Git user name,
  account name and so on), never the value;
- private material, as `check_project.py` recognises it: terms of the private term list, exact copies and runs of
  words of the private files. Like that checker, it reads those files mechanically and prints neither their names
  nor their text. The term list may be the file named by RB_PRIVATE_TERMS_FILE outside the repository (D-145); a list
  that is set but cannot be used fails the scan, with or without `--strict` (review R5-6i-01);
- an identifier the owner withholds from public versions (REQ-REL-08), whose salted hash is in
  `tools/public/withheld.txt` (see `tools/withheld.py`): in text, in entry and file names (a name that holds one is
  shown as `[a file whose name is withheld]`), in the archive's binary entries, and inside archives, base64 and
  compressed PDF streams (an archive or stream that cannot be read completely fails the scan). A list
  that is there but cannot be used fails the scan, with or without `--strict`. The list is never public, so in a public
  clone (the release workflow) it is missing: that is a warning that the check did not run, and a failure with
  `--strict`, which the release evidence of this repository uses. With `--strict`, every entry of the list must also
  match one of this repository's never-public files at HEAD, or the scan fails (an entry that matches nothing searches
  for nothing; see `canary` in `tools/withheld.py`). The snapshot itself is refused without the list
  (`make_snapshot.py`).

Each run says how many private files and terms it had and how many identity names it searched, and warns when it had
none: a PASS on a computer without the private folder did not run those checks (review M17-04). With `--strict`, a
check that could not run fails the scan, for release evidence (review M18-07); only the copy and word-run checks are
a note instead when a term list was read and there are no private files here, the owner's setup of D-145.

Not checked: the content of Electron's other binaries (`.dll`, `.pak`, `.bin`, `.dat` and the like, from Electron's
release; the packaging script edits only the executable's metadata and fuses), files with a NUL in their first 8 KB
other than the executable, UTF-16 text without a byte-order mark, and text inside PDFs and images (but for the withheld
identifiers, which are searched for in the archive's binary entries as `tools/withheld.py` says).
"""
from __future__ import annotations

import fnmatch
import getpass
import json
import platform
import re
import struct
import subprocess
import sys
from dataclasses import dataclass, field
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import check_project as cp  # noqa: E402
import withheld  # noqa: E402

ROOT = Path(__file__).resolve().parent.parent
# What electron/package.mjs stages into the archive.
ALLOWED = ["main.cjs", "preload.cjs", "core.cjs", "extractor.cjs", "package.json", "pdfjs/*", "ui/*"]
FORBIDDEN = ["*.map", "*.test.*", "*.spec.*", "*/tests/*", "*/fixtures/*", "*.env", "*.env.*", "*.pem", "*.pfx",
             "*.p12", "*.key", "*id_rsa*", "*id_ed25519*", "*auth.json", "*.credentials.json", "*.sqlite", "*.db",
             "*.ts", "*.tsx"]
BINARY_SUFFIXES = (".pfb", ".ttf", ".otf", ".wasm", ".png", ".jpg", ".jpeg", ".gif", ".ico", ".woff", ".woff2",
                   ".bcmap", ".pak", ".dll", ".exe", ".bin", ".dat", ".so", ".dylib", ".node")
# A path that starts at the root (or after file://), not a segment inside a web address such as .../Home/...
# Any number of backslashes (a path escaped once or twice in JSON or JavaScript), and a name in any script, but no
# control character: Chromium's Linux binary holds the bare string "/home/" followed by NUL and "view-source", which is
# not a folder of anyone's (found by the first scan of the Linux package, review R4-4-07b).
_NAME = r"[^\s\x00-\x1f\\/\"'<>:|?*`]{1,40}"
HOME = re.compile(r"(?<![\w.%-])[A-Za-z]:(?:\\+|/+)(?i:users)(?:\\+|/+)(?!(?i:public|default|all users)\b)" + _NAME +
                  r"|(?:(?<![\w.%/:-])|(?<=file://))/(?:Users/(?!Shared\b)|home/)" + _NAME +
                  r"|(?<![\w.%-])/(?:mnt/)?[a-zA-Z]/(?i:users)/(?!(?i:public|default|all users)\b)" + _NAME)
# Account and computer names too common to mean anyone.
GENERIC_NAMES = {"user", "users", "admin", "administrator", "root", "runner", "owner", "guest", "default", "public",
                 "localhost", "build", "builder", "vagrant", "ubuntu", "ec2-user"}
MAX_ENTRY = 64 * 1024 * 1024


@dataclass
class Report:
    entries: int = 0
    scanned: int = 0
    problems: list[str] = field(default_factory=list)
    private_files: int = 0
    private_terms: int = 0
    # Which term lists were read, by label, never by an outside path (D-145).
    term_sources: list[str] = field(default_factory=list)
    identity_names: int = 0
    # How many withheld identifiers were searched for (REQ-REL-08), and whether the list was not there at all.
    withheld_entries: int = 0
    withheld_missing: bool = False
    # The Git user name and email found in the scanning repository's configuration, or None when the names were given.
    git_names: int | None = None


def asar_entries(archive: Path) -> list[tuple[str, bytes | None]]:
    """The archive's files as (path, content); content is None for files kept outside it (`unpacked`)."""
    blob = archive.read_bytes()
    if len(blob) < 16:
        raise ValueError("not an asar archive: too short")
    header_size = struct.unpack_from("<I", blob, 4)[0]
    json_size = struct.unpack_from("<I", blob, 12)[0]
    if 16 + json_size > len(blob) or 8 + header_size > len(blob):
        raise ValueError("not an asar archive: header out of bounds")
    header = json.loads(blob[16:16 + json_size].decode("utf-8"))
    base = 8 + header_size
    out: list[tuple[str, bytes | None]] = []

    def walk(node: dict, prefix: str) -> None:
        for name, entry in node.get("files", {}).items():
            path = prefix + name
            if "files" in entry:
                walk(entry, path + "/")
            elif "link" in entry:
                out.append((path, None))
            elif entry.get("unpacked"):
                out.append((path, None))
            else:
                start, size = base + int(entry["offset"]), int(entry["size"])
                if start + size > len(blob):
                    raise ValueError(f"{path}: outside the archive")
                out.append((path, blob[start:start + size]))

    walk(header, "")
    return out


def usable(value: str) -> bool:
    return len(value) >= 4 and value.lower() not in GENERIC_NAMES


# A name this short is matched as a whole word only: as a substring it would be found inside ordinary words and fail
# every package (review M18-07).
SHORT_NAME = 6


# The public repository's own addresses (D-136): the guides built into the application link to its releases and site.
# Where a builder's account name is part of the owner's public handle, these are not the builder's identity leaking:
# they are taken out of a line before the identity names are looked for, and nothing else is (seen in WSL, review R5-6).
# Held as the full address, the only form in which the public snapshot's own scan lets the handle through (R5-6c-07).
PUBLIC_ADDRESS = "https://github.com/Gursimran15/ResearchBase"
PUBLIC_REPOSITORY = PUBLIC_ADDRESS.split("github.com/", 1)[1]
_owner, _name = PUBLIC_REPOSITORY.split("/")
PUBLIC_ADDRESSES = re.compile(
    rf"(?:https?://)?(?:github\.com/{re.escape(_owner)}/{re.escape(_name)}|{re.escape(_owner.lower())}\.github\.io/{re.escape(_name)})(?![A-Za-z0-9_-])",
    re.I,
)


@dataclass(frozen=True)
class Name:
    """One identity name and where it came from; only the source is ever printed."""
    source: str
    value: str

    def text_pattern(self) -> re.Pattern[str]:
        v = re.escape(self.value)
        return re.compile(rf"(?<![A-Za-z0-9]){v}(?![A-Za-z0-9])" if len(self.value) <= SHORT_NAME else v, re.I)

    def byte_patterns(self) -> list[re.Pattern[bytes]]:
        out = []
        for enc, unit in (("utf-8", b""), ("utf-16-le", b"\0")):
            v = re.escape(self.value.encode(enc))
            if len(self.value) <= SHORT_NAME:
                word = b"[A-Za-z0-9]" + re.escape(unit)
                out.append(re.compile(b"(?<!" + word + b")" + v + b"(?!" + word + b")", re.I))
            else:
                out.append(re.compile(v, re.I))
        return out


def git_identity(root: Path) -> list[Name]:
    """The builder's identity, which must not ship: the local Git user's name and email, the account and computer names."""
    values: list[Name] = []
    for key, source in (("user.name", "Git user name"), ("user.email", "Git email")):
        try:
            proc = subprocess.run(["git", "config", "--get", key], cwd=root, capture_output=True, text=True)
        except OSError:
            continue
        values.append(Name(source, proc.stdout.strip()))
    try:
        values.append(Name("account name", getpass.getuser()))
    except (OSError, KeyError, ImportError):
        pass
    values.append(Name("computer name", platform.node().split(".")[0]))
    out: list[Name] = []
    for n in values:
        if usable(n.value) and n.value.lower() not in (o.value.lower() for o in out):
            out.append(n)
    return out


def scan_text(label: str, text: str, private: cp.Private, identity: list[Name], report: Report,
              held: withheld.Withheld) -> None:
    patterns = [(n.source, n.text_pattern()) for n in identity]
    for number, kind in held.find(text):
        report.problems.append(f"{label}:{number}: contains {withheld.describe(kind)}")
    for number, line in enumerate(text.splitlines(), 1):
        if any(p.search(line) for p in cp.SECRET_PATTERNS):
            report.problems.append(f"{label}:{number}: looks like a credential")
        if HOME.search(line):
            report.problems.append(f"{label}:{number}: an absolute path into a home folder")
        bare = PUBLIC_ADDRESSES.sub(" ", line)
        for source in sorted({s for s, pattern in patterns if pattern.search(bare)}):
            report.problems.append(f"{label}:{number}: contains the builder's identity (the {source})")
        if private.terms and any(t.search(line) for t in private.terms):
            report.problems.append(f"{label}:{number}: contains a term from the private term list")
    if private.windows:
        words = [m[0].lower() for m in cp._WORD.finditer(text)]
        if any(" ".join(words[i:i + cp.WINDOW]) in private.windows for i in range(len(words) - cp.WINDOW + 1)):
            report.problems.append(f"{label}: repeats {cp.WINDOW} or more consecutive words of a private file")


def is_binary(label: str, head: bytes) -> bool:
    return label.lower().endswith(BINARY_SUFFIXES) or (b"\0" in head[:8192] and not head.startswith((b"\xff\xfe", b"\xfe\xff")))


def scan_executable(label: str, blob: bytes, identity: list[Name], report: Report) -> None:
    """The builder's identity and home paths, as ASCII or UTF-16 text inside the executable (its version resource)."""
    for source in sorted({n.source for n in identity if any(p.search(blob) for p in n.byte_patterns())}):
        report.problems.append(f"{label}: contains the builder's identity (the {source})")
    # UTF-16 at either byte alignment, and ASCII (review M18-07).
    texts = (blob.decode("latin-1"), blob.decode("utf-16-le", errors="replace"), blob[1:].decode("utf-16-le", errors="replace"))
    if any(HOME.search(text) for text in texts):
        report.problems.append(f"{label}: an absolute path into a home folder")


def scan_blob(label: str, blob: bytes, private: cp.Private, identity: list[Name], report: Report,
              held: withheld.Withheld, name: str | None = None) -> None:
    """`name` is the file's real name when `label` hides it: it decides whether the file is binary."""
    import hashlib
    if private.hashes and hashlib.sha256(blob).hexdigest() in private.hashes:
        report.problems.append(f"{label}: identical to a private reference file")
    if is_binary(name or label, blob):
        for kind in held.find_bytes(blob):
            report.problems.append(f"{label}: contains {withheld.describe(kind)}")
        return
    report.scanned += 1
    for kind in held.find_inside(blob):
        report.problems.append(f"{label}: contains {withheld.describe(kind)}")
    scan_text(label, cp.decode(blob)[0], private, identity, report, held)


def named(label: str, held: withheld.Withheld, report: Report) -> str:
    """The label to report a file by: the hidden one, with a finding, when its name holds a withheld identifier (as
    make_snapshot.py does)."""
    kinds = sorted({k for _, k in held.find(label)})
    for kind in kinds:
        report.problems.append(f"{cp.HIDDEN}: the name holds {withheld.describe(kind)}")
    return cp.HIDDEN if kinds else label


# The canary's answer for a repository and a list, worked out once per run (it reads every never-public file).
_CANARY: dict[tuple[str, tuple[tuple[str, str], ...]], str | None] = {}


def scan(package: Path, root: Path = ROOT, identity: list[Name | str] | None = None, canary: bool = False) -> Report:
    """One package. With `canary` (the --strict run), the list's entries are checked against the never-public files of
    the repository at `root` (its HEAD) too."""
    report = Report()
    auto = identity is None
    private = cp.Private(root)
    given = git_identity(root) if identity is None else [n if isinstance(n, Name) else Name("name given", n) for n in identity]
    identity = [n for n in given if usable(n.value)]
    report.private_files, report.private_terms, report.identity_names = len(private.files), len(private.terms), len(identity)
    report.term_sources = list(private.term_sources)
    # A term list that cannot be used fails the scan, with or without --strict: it is never skipped in silence (D-145,
    # review R5-6i-01). Only its label and the kind of problem are said.
    if private.term_list_problem:
        report.problems.append(f"{private.term_list_source} {private.term_list_problem}: the term check cannot run")
    # The owner's withheld identifiers (REQ-REL-08): a list that cannot be used fails the scan, never skipped.
    held = withheld.load(root)
    if held.problem and not held.missing:
        report.problems.append(held.problem)
    elif canary and not held.problem:
        key = (str(root.resolve()), tuple(held.order))
        if key not in _CANARY:
            _CANARY[key] = withheld.canary(held, root, "HEAD")
        if _CANARY[key]:
            report.problems.append(_CANARY[key])
    report.withheld_missing = held.missing
    report.withheld_entries = held.entries
    if auto:
        report.git_names = sum(1 for n in identity if n.source.startswith("Git"))
    archive = package / "resources" / "app.asar"
    if not archive.is_file():
        archive = next(package.glob("*.app/Contents/Resources/app.asar"), archive)
    if not archive.is_file():
        report.problems.append("no resources/app.asar: not a packaged ResearchBase")
        return report
    try:
        entries = asar_entries(archive)
    except (ValueError, KeyError, json.JSONDecodeError, struct.error) as err:
        report.problems.append(f"resources/app.asar: cannot be read ({err})")
        return report
    for name, blob in entries:
        report.entries += 1
        label = named(f"app.asar/{name}", held, report)
        if not any(fnmatch.fnmatchcase(name, p) for p in ALLOWED):
            report.problems.append(f"{label}: not staged by the packaging script")
        if forbidden(name):
            report.problems.append(f"{label}: must not ship")
        if blob is None:
            report.problems.append(f"{label}: kept outside the archive")
            continue
        if len(blob) > MAX_ENTRY:
            report.problems.append(f"{label}: too large to scan")
            continue
        scan_blob(label, blob, private, identity, report, held, name)
    # Files beside the executable, judged by name as archive entries are; then by content, except Electron's binaries.
    for path in sorted(p for p in package.rglob("*") if p.is_file()):
        rel = path.relative_to(package).as_posix()
        if path == archive:
            continue
        label = named(rel, held, report)
        if forbidden(rel):
            report.problems.append(f"{label}: must not ship")
        if rel.lower().endswith((".asar",)):
            report.problems.append(f"{label}: another archive")
            continue
        if is_executable(package, path):
            scan_executable(label, path.read_bytes(), identity, report)
            continue
        with path.open("rb") as f:
            head = f.read(8192)
        if is_binary(rel, head):
            continue
        if path.stat().st_size > MAX_ENTRY:
            report.problems.append(f"{label}: too large to scan")
            continue
        scan_blob(label, path.read_bytes(), private, identity, report, held, rel)
    return report


def forbidden(name: str) -> bool:
    low = name.lower()
    return any(fnmatch.fnmatchcase(low, p) or fnmatch.fnmatchcase("x/" + low, p) for p in FORBIDDEN)


def is_executable(package: Path, path: Path) -> bool:
    """The application's executable, whose metadata the packaging script writes: ResearchBase.exe, researchbase, or
    the macOS bundle's ResearchBase."""
    return path.name in ("ResearchBase.exe", "researchbase", "ResearchBase") and (
        path.parent == package or path.parent.name == "MacOS")


def main(argv: list[str] | None = None) -> int:
    args = sys.argv[1:] if argv is None else argv
    # --strict: a check that could not run fails the scan, as release evidence needs (review M18-07).
    strict = "--strict" in args
    args = [a for a in args if a != "--strict"]
    if args:
        packages = [Path(args[0])]
    else:
        packages = sorted((ROOT / "apps/desktop/release/release").glob("ResearchBase-*"))
        if not packages:
            print("No package found: run npm run package in apps/desktop first, or name the package folder.")
            return 2
    scrub = cp.scrubber(ROOT)
    failed = False
    for package in packages:
        report = scan(package, canary=strict)
        shown = package.name if not args else args[0]
        warnings = []
        # Each warning says what did not run: terms come from a term list, copies and runs of words from private files.
        if not report.private_terms and not any("term check cannot run" in p for p in report.problems):
            warnings.append("no private term list on this computer (references/private/private_terms.txt or "
                            f"{cp.TERMS_ENV}): the term check did not run")
        # With a term list read, private files kept outside the repository are not a gap of this computer (D-145): the
        # owner's setup keeps them where no tool reads them, so it is said, and --strict does not fail on it.
        notes = []
        if not report.private_files:
            (notes if report.private_terms else warnings).append(
                "no private files in references/private/ on this computer: the copy and word-run checks did not run")
        if report.withheld_missing:
            warnings.append(f"no withheld-identifier list ({withheld.LIST}, never public): the check did not run")
        if not report.identity_names:
            warnings.append("no identity name found (Git user, account, computer): the identity check did not run")
        elif report.git_names == 0:
            warnings.append("no Git user name or email in this repository's configuration: they were not searched; "
                            "run the scan from the repository that has them (a clone does not copy them)")
        for problem in report.problems:
            print(scrub(f"  FAIL {problem}"))
        status = "FAIL" if report.problems or (strict and warnings) else "PASS"
        print(f"[{status}] {scrub(shown)}: {report.entries} archive entries, {report.scanned} text files scanned; "
              f"{report.private_files} private files and {report.private_terms} private terms compared"
              + (f" (from {' and '.join(report.term_sources)})" if report.term_sources else "") + "; "
              f"{report.identity_names} identity names searched; {report.withheld_entries} withheld identifiers searched; "
              "Electron's other binaries, text inside PDFs and images are not checked")
        for w in warnings:
            print(f"  {'FAIL' if strict else 'WARN'} {w}")
        for n in notes:
            print(f"  NOTE {n}")
        failed |= bool(report.problems) or (strict and bool(warnings))
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(main())

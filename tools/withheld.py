"""Identifiers the owner withholds from every public version (REQ-REL-08).

The list `tools/public/withheld.txt` holds no identifier. Each of its lines is a kind and the SHA-256 of the salted,
normalised value:

    doi <64 hexadecimal digits>
    number <64 hexadecimal digits>

Lines that are empty or start with `#` are comments. The list is tracked in the development repository only and is
never public: `make_snapshot.py` refuses it whatever the allowlist says, and refuses any file that quotes one of its
hashes. A list that is unreadable, malformed or empty stops the snapshot, the push of a snapshot, the package scan and
the video check (fail closed); a missing list stops the snapshot and the push, and the package scan and the video check
only with `--strict` (in a public clone the list is never there).

Each entry must also match one of the development repository's own never-public files (tracked, not in the allowlist,
not the list itself) at the commit in question; `canary` says when one does not. An entry written wrong, or a change to
the salt, the digest or the normal form, would otherwise search for nothing while saying it searched. The snapshot, the
push of a snapshot, and the `--strict` runs of the package scan and the video check refuse on it. If those never-public
records are removed or cleaned, every entry goes dead and all of these refuse: only the owner replaces the records with
another never-public tracked record that holds the identifiers, and the check is never answered by removing it.
`python tools/withheld.py scan --commit <commit>` shows which entries match where, by their place in the list, never by
value.

What is compared, in each text, file name and binary file:
- every DOI: `10.`, a registrant of 4 to 9 digits, then `/` (or that separator escaped: `%2F`, `%252F`, `\\/`,
  `\\u002f`, `&#47;` or `&#x2F;`) and a suffix, from every place such a DOI begins (so one inside another's link is
  found too). It is taken up to white space, quotes, `<`, `>`, a backtick, `|` or a control character, and also cut
  before each character of the suffix that is not an ASCII letter or digit (so a DOI followed by `}`, `+`, `=`, `%20`,
  `]` or a dash is found, and, since every escape begins with such a character, one followed by an escaped character
  too); each candidate has its escaped separators read as `/`, is percent-decoded, lower-cased and cut at `?`, `#` or
  `&`, with trailing punctuation removed;
- every number: each run of five or more decimal digits that is not part of a longer run (digits of other scripts are
  read as their ASCII digits);
- in a binary file, its bytes read as single-byte text and as UTF-16 in either byte order at both alignments; and, in
  any file, what is inside gzip archives (every member) and zip archives (every entry, and the entries' names), runs
  of 64 or more base64 characters (and base64 wrapped in lines of equal length, read as one), and compressed (Flate)
  PDF streams, to a depth of three, at most 64 MB each and 256 MB for a whole file. A file whose gzip or zip archive,
  or a compressed stream in it, cannot be read completely (damaged, encrypted, or past a limit) is reported as such,
  never passed as searched.

A finding names the file, the line and the kind, never the value. Not found: an identifier split across lines or by
markup, written in words, with its digits separated, a number inside a longer run of digits, data compressed or encoded
in any other way (fonts, images, video frames, the executable's and Electron's binaries).
"""
from __future__ import annotations

import base64
import hashlib
import io
import re
import subprocess
import sys
import unicodedata
import urllib.parse
import zipfile
import zlib
from dataclasses import dataclass, field
from pathlib import Path
from typing import Iterator

LIST = "tools/public/withheld.txt"
ALLOWLIST = "tools/public/allowlist.txt"
SALT = "researchbase/withheld/v1"
KINDS = ("doi", "number")
_LINE = re.compile(r"^(doi|number) ([0-9a-f]{64})$")
# The separator of registrant and suffix, as written or escaped: percent-encoded (once or twice), by JSON, or as an
# HTML character reference.
_ESCAPED_SEPARATOR = r"%2[fF]|%252[fF]|\\/|\\u002[fF]|&#0*47;|&#[xX]0*2[fF];"
_SEPARATORS = re.compile(_ESCAPED_SEPARATOR)
_PREFIX = r"10\.\d{4,9}(?:/|" + _ESCAPED_SEPARATOR + ")"
DOI = re.compile(_PREFIX + r"[^\s\"'<>`|\x00-\x1f\x7f]+")
# The same, from every place one begins: a DOI inside another's link, or after a comma, is a candidate of its own.
_DOI_EVERYWHERE = re.compile(r"(?=(" + DOI.pattern + r"))")
_DOI_PREFIX = re.compile(_PREFIX)
NUMBER = re.compile(r"(?<!\d)\d{5,}(?!\d)")
_TRAILING = ".,;:!)]}*_"
_HASH_TEXT = re.compile(r"[0-9a-fA-F]{64}")
# The kind a finding has when part of a file could not be searched.
UNREAD = "unread"
# Limits of what is looked into: how deep, and how much each layer may give.
MAX_DEPTH = 3
MAX_INNER = 64 * 1024 * 1024
MAX_TOTAL = 256 * 1024 * 1024
_BASE64 = re.compile(rb"[A-Za-z0-9+/]{64,}={0,2}")
# Base64 wrapped in lines (MIME wraps at 76 characters): whole rows of 16 to 1,024, the last ending the block. Rows
# begin at a line's start and are bounded, so that a long unbroken run costs one try, not one for each of its places.
_WRAPPED = re.compile(rb"(?m)^(?:[A-Za-z0-9+/]{16,1024}\r?\n)+[A-Za-z0-9+/]{1,1024}={0,2}")
_STREAM = re.compile(rb"stream\r?\n")


def normal_doi(raw: str) -> str:
    value = urllib.parse.unquote(_SEPARATORS.sub("/", raw)).lower()
    value = re.split(r"[?#&]", value, maxsplit=1)[0]
    return value.rstrip(_TRAILING)


def normal_number(raw: str) -> str:
    """Decimal digits of any script as ASCII digits; anything else is kept."""
    return "".join(str(d) if (d := unicodedata.decimal(c, None)) is not None else c for c in raw)


def digest(kind: str, value: str) -> str:
    """The hash of one value of a kind, as the list holds it."""
    if kind not in KINDS:
        raise ValueError(f"unknown kind {kind!r}")
    value = normal_doi(value) if kind == "doi" else normal_number(value)
    return hashlib.sha256(f"{SALT}\0{kind}\0{value}".encode("utf-8")).hexdigest()


def line(kind: str, value: str) -> str:
    """A line of the list for one value (for tests, and for the owner's tool that writes the list)."""
    return f"{kind} {digest(kind, value)}"


def doi_candidates(row: str) -> Iterator[str]:
    """Every way a DOI may be written in a line: from each start, the whole run and the run cut before each character of
    its suffix that is not an ASCII letter or digit. A candidate must still equal a listed DOI once normalised, so a cut
    finds the DOI followed by something, never another one."""
    for m in _DOI_EVERYWHERE.finditer(row):
        run = m[1]
        yield run
        start = _DOI_PREFIX.match(run).end()  # type: ignore[union-attr]
        for i in range(start + 1, len(run)):
            if not (run[i].isascii() and run[i].isalnum()):
                yield run[:i]


def acceptable(kind: str, value: str) -> bool:
    """Whether a value may go into the list: one that `find` can ever meet. A DOI written whole, without a
    prefix, query or trailing punctuation; a number of five or more ASCII digits."""
    if kind == "doi":
        return DOI.fullmatch(value) is not None and not re.search(r"[?#&]", value) and value.rstrip(_TRAILING) == value
    if kind == "number":
        return re.fullmatch(r"[0-9]{5,}", value) is not None
    return False


class Budget:
    """What one file's layers may still give in all (MAX_TOTAL), and whether anything in it could not be read
    completely: an archive or stream that is damaged or encrypted, or past a limit."""

    def __init__(self, total: int | None = None) -> None:
        self.left = MAX_TOTAL if total is None else total
        self.short = False

    def room(self) -> int:
        """How much the next layer may give: at most MAX_INNER, and what is left of the total."""
        return max(0, min(MAX_INNER, self.left))

    def take(self, data: bytes) -> bool:
        """Count a layer against the total; False (and short) once the total is spent."""
        if len(data) > self.left:
            self.short = True
            self.left = 0
            return False
        self.left -= len(data)
        return True


def _gzip(blob: bytes, budget: Budget) -> Iterator[bytes]:
    rest = blob
    while rest[:2] == b"\x1f\x8b":
        d = zlib.decompressobj(16 + zlib.MAX_WBITS)
        try:
            data = d.decompress(rest, budget.room())
        except zlib.error:
            budget.short = True
            return
        if d.unconsumed_tail or not d.eof:
            budget.short = True  # past a limit, or cut off
        if data and budget.take(data):
            yield data
        if not d.eof:
            return
        rest = d.unused_data  # the next member, if any


def _zip(blob: bytes, budget: Budget) -> Iterator[bytes]:
    try:
        z = zipfile.ZipFile(io.BytesIO(blob))
        infos = z.infolist()
    except (zipfile.BadZipFile, OSError, RuntimeError, NotImplementedError, zlib.error, EOFError, ValueError):
        budget.short = True
        return
    with z:
        yield "\n".join(i.filename for i in infos).encode("utf-8")
        for info in infos:
            if info.is_dir():
                continue
            if info.file_size > budget.room():
                budget.short = True
                continue
            try:
                data = z.read(info)  # each entry on its own: one that cannot be read does not end the others
            except (zipfile.BadZipFile, OSError, RuntimeError, NotImplementedError, zlib.error, EOFError, ValueError):
                budget.short = True
                continue
            if data and budget.take(data):
                yield data


def _streams(blob: bytes, budget: Budget) -> Iterator[bytes]:
    view = memoryview(blob)
    at = 0
    while m := _STREAM.search(blob, at):
        end = blob.find(b"endstream", m.end())
        if end < 0:
            return
        at = end + len(b"endstream")  # the next stream after this one, so each byte is read once
        d = zlib.decompressobj()
        try:
            data = d.decompress(view[m.end():end], budget.room())
        except zlib.error:
            continue  # not Flate (an image, a font): not looked into, as the module says
        if d.unconsumed_tail:
            budget.short = True
        if data and budget.take(data):
            yield data


def _decode64(run: bytes) -> bytes | None:
    core = run.rstrip(b"=")
    core = core[:len(core) - len(core) % 4] if len(core) % 4 == 1 else core
    try:
        return base64.b64decode(core + b"=" * (-len(core) % 4), validate=True)
    except ValueError:  # binascii.Error is one
        return None


def _base64(blob: bytes, budget: Budget) -> Iterator[bytes]:
    for m in _BASE64.finditer(blob):
        data = _decode64(m[0])
        if data and budget.take(data):
            yield data
    for m in _WRAPPED.finditer(blob):
        rows = [r.rstrip(b"\r") for r in m[0].split(b"\n")]
        # The rows of one width before the last (a row before them is other text), read as one run.
        width, first = len(rows[-2]), len(rows) - 2
        while first > 0 and len(rows[first - 1]) == width:
            first -= 1
        if width % 4 or len(rows[-1]) > width:
            continue
        data = _decode64(b"".join(rows[first:]))
        if data and budget.take(data):
            yield data


def layers(blob: bytes, depth: int = 0, budget: Budget | None = None) -> Iterator[bytes]:
    """What is inside a file, not the file itself: gzip members and zip entries (and a zip's names), base64 runs, and
    Flate PDF streams, each looked into again up to MAX_DEPTH, each given as soon as it is read. Anything that is not
    one of these is skipped; one that is, but cannot be read completely, marks the budget short."""
    budget = Budget() if budget is None else budget
    if depth >= MAX_DEPTH:
        return
    parts = []
    if blob[:2] == b"\x1f\x8b":
        parts.append(_gzip(blob, budget))
    if blob[:4] == b"PK\x03\x04":
        parts.append(_zip(blob, budget))
    if b"endstream" in blob:
        parts.append(_streams(blob, budget))
    parts.append(_base64(blob, budget))
    for part in parts:
        for x in part:
            yield x
            yield from layers(x, depth + 1, budget)


def readings(blob: bytes) -> list[str]:
    """A binary file read as text: as single bytes, and as UTF-16 in either byte order at both alignments."""
    return [blob.decode("latin-1").replace("\r", "\n")] + [b.decode(c, "replace") for c in ("utf-16-le", "utf-16-be")
                                                            for b in (blob, blob[1:])]


def text_of(blob: bytes) -> str:
    """A text file's text: UTF-16 with its byte-order mark, else UTF-8 (what is not UTF-8 is replaced)."""
    if blob.startswith((b"\xff\xfe", b"\xfe\xff")):
        return blob.decode("utf-16", "replace")
    return blob.decode("utf-8-sig", "replace")


def is_binary(blob: bytes) -> bool:
    return b"\0" in blob[:8192] and not blob.startswith((b"\xff\xfe", b"\xfe\xff"))


@dataclass
class Withheld:
    hashes: dict[str, set[str]] = field(default_factory=lambda: {k: set() for k in KINDS})
    # Why the list cannot be used, if it cannot; only the kind of problem, never a line's content.
    problem: str | None = None
    # The list is not there at all (in a public clone it never is); a list there but unusable is a `problem` only.
    missing: bool = False
    # The entries in the order of the list, so that a tool can name an entry by its place, never by its value.
    order: list[tuple[str, str]] = field(default_factory=list)

    @property
    def entries(self) -> int:
        return sum(len(v) for v in self.hashes.values())

    def _hits(self, row: str) -> set[tuple[str, str]]:
        """(kind, hash) of each entry met in a line; kind `hash` for one of the list's own hashes quoted."""
        out: set[tuple[str, str]] = set()
        if self.hashes["doi"]:
            for c in set(doi_candidates(row)):
                h = digest("doi", c)
                if h in self.hashes["doi"]:
                    out.add(("doi", h))
        if self.hashes["number"]:
            for m in NUMBER.finditer(row):
                h = digest("number", m[0])
                if h in self.hashes["number"]:
                    out.add(("number", h))
        for m in _HASH_TEXT.finditer(row):
            h = m[0].lower()
            if any(h in v for v in self.hashes.values()):
                out.add(("hash", h))
        return out

    def find(self, text: str) -> list[tuple[int, str]]:
        """(line, kind) of every withheld identifier in a text, each kind once per line."""
        out: list[tuple[int, str]] = []
        if not self.entries:
            return out
        for number, row in enumerate(text.splitlines(), 1):
            out += [(number, k) for k in sorted({k for k, _ in self._hits(row)})]
        return out

    def _texts(self, blob: bytes, binary: bool, budget: Budget) -> Iterator[str]:
        if binary:
            yield from readings(blob)
        for inner in layers(blob, budget=budget):
            yield from readings(inner)

    def _kinds(self, blob: bytes, binary: bool) -> list[str]:
        budget = Budget()
        kinds = {k for t in self._texts(blob, binary, budget) for _, k in self.find(t)}
        return sorted(kinds | ({UNREAD} if budget.short else set()))

    def find_inside(self, blob: bytes) -> list[str]:
        """The kinds met inside a file's archives, base64 runs and compressed streams (not in its own text); `unread`
        when one of them could not be read completely."""
        return self._kinds(blob, False) if self.entries else []

    def find_bytes(self, blob: bytes) -> list[str]:
        """The kinds of withheld identifiers in a binary file, read as text and looked into (no line numbers); `unread`
        when something in it could not be read completely."""
        return self._kinds(blob, True) if self.entries else []

    def matched(self, text: str) -> set[tuple[str, str]]:
        """(kind, hash) of the entries met in a text (never the list's quoted hashes)."""
        return {(k, h) for row in text.splitlines() for k, h in self._hits(row) if k != "hash"}

    def matched_blob(self, blob: bytes) -> set[tuple[str, str]]:
        """(kind, hash) of the entries met in a file, text or binary, its insides included."""
        binary = is_binary(blob)
        found = set() if binary else self.matched(text_of(blob))
        for t in self._texts(blob, binary, Budget()):
            found |= self.matched(t)
        return found


def parse(text: str | None) -> Withheld:
    w = Withheld()
    if text is None:
        w.problem = f"{LIST} is missing: the withheld-identifier check cannot run"
        w.missing = True
        return w
    for row in text.splitlines():
        row = row.strip()
        if not row or row.startswith("#"):
            continue
        m = _LINE.match(row)
        if not m:
            w.problem = f"{LIST} has a line that is neither a comment nor `<kind> <SHA-256>`: the check cannot run"
            return w
        if m[2] not in w.hashes[m[1]]:
            w.order.append((m[1], m[2]))
        w.hashes[m[1]].add(m[2])
    if not w.entries:
        w.problem = f"{LIST} holds no entry: the withheld-identifier check cannot run"
    return w


def parse_bytes(blob: bytes | None) -> Withheld:
    """The list from its bytes, as Git gives them at a commit: one that is not UTF-8 cannot be used."""
    if blob is None:
        return parse(None)
    try:
        return parse(blob.decode("utf-8"))
    except UnicodeDecodeError:
        w = Withheld()
        w.problem = f"{LIST} cannot be read as UTF-8: the withheld-identifier check cannot run"
        return w


def load(root: Path) -> Withheld:
    """The list in a working tree."""
    path = root / LIST
    try:
        return parse_bytes(path.read_bytes() if path.is_file() else None)
    except OSError:
        w = Withheld()
        w.problem = f"{LIST} cannot be read as UTF-8: the withheld-identifier check cannot run"
        return w


def describe(kind: str) -> str:
    if kind == UNREAD:
        return ("an archive or compressed stream that could not be read completely (damaged, encrypted or past a limit), "
                "so it was not searched in full for withheld identifiers (REQ-REL-08)")
    if kind == "hash":
        return "a hash of the withheld-identifier list, which is never public (REQ-REL-08)"
    return f"an identifier the owner withholds from public versions (a {kind}, REQ-REL-08)"


class GitFailed(SystemExit):
    """Git could not give what was asked: a tool stops (exit status 1), and `canary` reports it as a problem."""


def commit_blobs(repo: Path, commit: str, paths: list[str]) -> Iterator[tuple[str, bytes]]:
    """Each path's bytes at a commit, read by one `git cat-file --batch`. A path that Git does not give as a file stops
    the read: nothing named to be searched is skipped in silence. The path is not said (a name may hold an identifier)."""
    if not paths:
        return
    proc = subprocess.run(["git", "-c", "core.quotepath=off", "cat-file", "--batch"], cwd=repo, capture_output=True,
                          input="".join(f"{commit}:{p}\n" for p in paths).encode("utf-8"))
    if proc.returncode:
        raise GitFailed(f"git cat-file failed: {proc.stderr.decode('utf-8', 'replace').strip()}")
    out, at = proc.stdout, 0
    for place, p in enumerate(paths, 1):
        end = out.index(b"\n", at)
        head = out[at:end].split()
        at = end + 1
        if len(head) < 3 or head[1] != b"blob":
            raise GitFailed(f"git gave no file for the path at place {place} of the {len(paths)} asked for at that commit")
        size = int(head[2])
        yield p, out[at:at + size]
        at += size + 1


def tracked(repo: Path, commit: str) -> list[str]:
    """The files tracked at a commit (a submodule's entry is not a file and is not listed)."""
    proc = subprocess.run(["git", "-c", "core.quotepath=off", "ls-tree", "-r", "-z", commit], cwd=repo,
                          capture_output=True)
    if proc.returncode:
        raise GitFailed(f"git ls-tree failed: {proc.stderr.decode('utf-8', 'replace').strip()}")
    files = []
    for row in proc.stdout.decode("utf-8").split("\0"):
        head, _, path = row.partition("\t")
        if path and head.split(" ")[1:2] == ["blob"]:
            files.append(path)
    return files


def at_commit(repo: Path, commit: str) -> Withheld:
    """The list as the commit holds it."""
    if LIST not in tracked(repo, commit):
        return parse(None)
    return parse_bytes(next((b for _, b in commit_blobs(repo, commit, [LIST])), None))


def unmatched(held: Withheld, repo: Path, commit: str, files: list[str]) -> list[int]:
    """The places (1-based) of the list's entries that match nothing in these files at that commit."""
    found: set[tuple[str, str]] = set()
    for _, blob in commit_blobs(repo, commit, [f for f in files if f != LIST]):
        found |= held.matched_blob(blob)
    return [i for i, entry in enumerate(held.order, 1) if entry not in found]


def listed(text: str) -> list[str]:
    """The paths an allowlist names: one per line, comments and empty lines left out."""
    return [row.strip() for row in text.splitlines() if row.strip() and not row.lstrip().startswith("#")]


def never_public(repo: Path, commit: str) -> list[str] | None:
    """The files tracked at a commit that are never public: not in the allowlist, not the list itself. None when the
    commit holds no allowlist, or an empty one (then no file is known to be never public)."""
    files = tracked(repo, commit)
    if ALLOWLIST not in files:
        return None
    allow = set(listed(next(b for _, b in commit_blobs(repo, commit, [ALLOWLIST])).decode("utf-8", "replace")))
    if not allow:
        return None
    return sorted(set(files) - allow - {LIST})


def canary(held: Withheld, repo: Path, commit: str) -> str | None:
    """Why the list cannot be trusted at a commit, or None. Every entry must match one of the development repository's
    never-public files there; one that matches nothing searches for nothing while saying it searched. Entries are named
    by their place in the list, never by value. A list that cannot be used, a commit without an allowlist and a Git
    failure are problems too (fail closed)."""
    if held.problem:
        return held.problem
    try:
        corpus = never_public(repo, commit)
        if corpus is None:
            return f"{ALLOWLIST} is missing or empty at that commit: the list's entries cannot be checked against the " \
                   "never-public files"
        dead = unmatched(held, repo, commit, corpus)
    except GitFailed as e:
        return f"the list's entries cannot be checked against the never-public files: {e}"
    except OSError as e:
        return f"the list's entries cannot be checked against the never-public files: Git could not run ({e.strerror})"
    if not dead:
        return None
    return (f"{len(dead)} entr{'y' if len(dead) == 1 else 'ies'} (number {', '.join(map(str, dead))} in the list) match "
            "no never-public file of the development repository at that commit: an entry written wrong, a change to how "
            "values are normalised or hashed, or the never-public records that hold the identifiers removed or cleaned. "
            "Only the owner replaces those records; this check is never answered by removing it")


def scan(repo: Path, commit: str) -> int:
    """Which entries of the list match which files at a commit: file names, kinds and counts, never a value."""
    proc = subprocess.run(["git", "rev-parse", "--verify", f"{commit}^{{commit}}"], cwd=repo, capture_output=True, text=True)
    if proc.returncode:
        print(f"no commit {commit} in {repo}", file=sys.stderr)
        return 2
    commit = proc.stdout.strip()
    held = at_commit(repo, commit)
    if held.problem:
        print(held.problem, file=sys.stderr)
        return 2
    files = [f for f in tracked(repo, commit) if f != LIST]
    per_entry = {entry: 0 for entry in held.order}
    hits = 0
    for path, blob in commit_blobs(repo, commit, files):
        got = held.matched_blob(blob) | held.matched(path)
        if not got:
            continue
        hits += 1
        kinds = sorted({k for k, _ in got})
        print(f"  {path}: {', '.join(kinds)} (entries {', '.join(str(i) for i, entry in enumerate(held.order, 1) if entry in got)})")
        for entry in got:
            per_entry[entry] += 1
    print(f"commit {commit[:12]}: {len(files)} files searched with the list's {held.entries} entries; "
          f"{hits} file(s) hold a withheld identifier")
    for i, entry in enumerate(held.order, 1):
        print(f"  entry {i} ({entry[0]}): in {per_entry[entry]} file(s)")
    dead = [i for i, entry in enumerate(held.order, 1) if not per_entry[entry]]
    if dead:
        print(f"entries matching nothing: {', '.join(map(str, dead))}", file=sys.stderr)
        return 1
    return 0


def main(argv: list[str] | None = None) -> int:
    """`scan --commit <c> [--repo <dir>]`, or, with no argument, list lines for values given on standard input, one per
    line, as `<kind> <value>`; no value is ever printed."""
    args = sys.argv[1:] if argv is None else argv
    if args and args[0] == "scan":
        import argparse
        ap = argparse.ArgumentParser(prog="withheld.py scan")
        ap.add_argument("--commit", required=True)
        ap.add_argument("--repo", type=Path, default=Path(__file__).resolve().parents[1])
        a = ap.parse_args(args[1:])
        return scan(a.repo, a.commit)
    rows = []
    for raw in sys.stdin.read().splitlines():
        raw = raw.strip()
        if not raw or raw.startswith("#"):
            continue
        kind, _, value = raw.partition(" ")
        value = value.strip()
        if kind not in KINDS or not value:
            print("each line must be `doi <value>` or `number <value>`", file=sys.stderr)
            return 2
        if not acceptable(kind, value):
            # The value is never echoed: only which kind and what a value of it must be.
            print(f"a {kind} value cannot be listed as given: a DOI must be written whole (10.<registrant>/<suffix>, without "
                  "a prefix such as https://doi.org/ or doi:, a query or trailing punctuation); a number must be five or "
                  "more ASCII digits", file=sys.stderr)
            return 2
        rows.append(line(kind, value))
    print("\n".join(rows))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

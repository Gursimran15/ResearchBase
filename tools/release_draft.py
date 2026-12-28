"""Gathers what every system's release job made into one folder for the draft prerelease (review R5-6-06).

Called by the `draft` job of `.github/workflows/release.yml` on a tag `v<version>`:

    python tools/release_draft.py --tag v1.0.0-rc.4 --artifacts artifacts --out release --notes notes.md

1. Each job's own `installer/SHA256SUMS.txt` is checked against its files before anything is taken.
2. Every file is copied once; two jobs making a file of the same name is an error.
3. The release must be exactly the ten files of this version, named from the tag, and nothing else.
4. One `SHA256SUMS.txt` is written for all of them, and checked.
5. The release notes are the section `## <version>` of docs/CHANGELOG.md (`## <version> (…)` too), with a line on signing.

Prints what it does and exits 1 with the reason on the first problem. Standard library only.
"""

from __future__ import annotations

import argparse
import hashlib
import re
import shutil
import sys
from pathlib import Path


def expected(version: str) -> set[str]:
    """The files of a release, as installer.mjs and the release jobs name them."""
    base = f"ResearchBase-{version}"
    return {
        f"{base}-windows-x64-setup.exe",
        f"{base}-windows-x64.zip",
        f"{base}-mac-arm64.dmg",
        f"{base}-mac-arm64.zip",
        f"{base}-mac-x64.dmg",
        f"{base}-mac-x64.zip",
        f"{base}-linux-x86_64.AppImage",
        f"{base}-linux-amd64.deb",
        "server.mjs",
        "server-THIRD_PARTY_NOTICES.txt",
    }


class DraftError(Exception):
    pass


def sha256(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as f:
        for block in iter(lambda: f.read(1 << 20), b""):
            h.update(block)
    return h.hexdigest()


def read_sums(sums: Path) -> list[tuple[str, str]]:
    """The lines of a SHA256SUMS.txt: digest and name, with the binary marker `*` taken off."""
    out = []
    for number, line in enumerate(sums.read_text(encoding="utf-8").splitlines(), 1):
        if not line.strip():
            continue
        m = re.fullmatch(r"([0-9a-f]{64}) [ *](.+)", line)
        if not m:
            raise DraftError(f"{sums}:{number}: not a line of sha256sum")
        name = m.group(2)
        if "/" in name or "\\" in name or name in (".", ".."):
            raise DraftError(f"{sums}:{number}: {name} is not a file of that folder")
        out.append((m.group(1), name))
    return out


def gather(artifacts: Path, out: Path, version: str) -> list[str]:
    lists = sorted(artifacts.glob("**/installer/SHA256SUMS.txt"))
    if not lists:
        raise DraftError(f"no installer/SHA256SUMS.txt under {artifacts}")
    out.mkdir(parents=True, exist_ok=False)
    taken: list[str] = []
    for sums in lists:
        folder = sums.parent
        for digest, name in read_sums(sums):
            source = folder / name
            if not source.is_file():
                raise DraftError(f"{sums}: {name} is listed but not there")
            if sha256(source) != digest:
                raise DraftError(f"{sums}: {name} does not have the digest listed")
            if (out / name).exists():
                raise DraftError(f"two systems made a file named {name}")
            shutil.copyfile(source, out / name)
            taken.append(name)
        print(f"{sums.relative_to(artifacts)}: {len(read_sums(sums))} files, each with its listed digest")
    want = expected(version)
    missing, more = sorted(want - set(taken)), sorted(set(taken) - want)
    if missing or more:
        raise DraftError("the release is not the ten files of " + version
                         + (f"; missing: {', '.join(missing)}" if missing else "")
                         + (f"; not expected: {', '.join(more)}" if more else ""))
    lines = "".join(f"{sha256(out / n)}  {n}\n" for n in sorted(taken))
    (out / "SHA256SUMS.txt").write_text(lines, encoding="utf-8", newline="\n")
    for digest, name in read_sums(out / "SHA256SUMS.txt"):
        if sha256(out / name) != digest:
            raise DraftError(f"SHA256SUMS.txt does not hold for {name}")
    return sorted(taken)


def notes(changelog: Path, version: str) -> str:
    """The section `## <version>` or `## <version> (…)` of the changelog, up to the next `## `."""
    text = changelog.read_text(encoding="utf-8")
    section, on = [], False
    for line in text.splitlines():
        if line.startswith("## "):
            if on:
                break
            on = line == f"## {version}" or line.startswith(f"## {version} ")
            continue
        if on:
            section.append(line)
    body = "\n".join(section).strip()
    if not body:
        raise DraftError(f"{changelog} has no section ## {version}")
    return body + "\n\nNothing here is signed: see the guide to installing for what each system asks. Check a download against SHA256SUMS.txt.\n"


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    ap.add_argument("--tag", required=True)
    ap.add_argument("--artifacts", type=Path, required=True)
    ap.add_argument("--out", type=Path, required=True)
    ap.add_argument("--notes", type=Path, required=True)
    ap.add_argument("--changelog", type=Path, default=Path("docs/CHANGELOG.md"))
    args = ap.parse_args(argv)
    try:
        if not re.fullmatch(r"v\d+\.\d+\.\d+(-[0-9A-Za-z.]+)?", args.tag):
            raise DraftError(f"{args.tag} is not a version tag v<major>.<minor>.<patch>[-<pre>]")
        version = args.tag[1:]
        files = gather(args.artifacts, args.out, version)
        args.notes.write_text(notes(args.changelog, version), encoding="utf-8", newline="\n")
    except DraftError as e:
        print(f"release_draft: {e}", file=sys.stderr)
        return 1
    print(f"{args.out}: {len(files)} files and SHA256SUMS.txt for {version}; notes in {args.notes}")
    return 0


if __name__ == "__main__":
    sys.exit(main())

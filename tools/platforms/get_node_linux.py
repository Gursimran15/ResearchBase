"""Puts a portable Node.js for Linux (x64) into .tools/node-linux (ignored by Git) for tools/platforms/verify-package.sh
when it runs in WSL on this computer. Checks the download against the SHA-256 that nodejs.org publishes for the
release. Nothing is installed system-wide. Run: python tools/platforms/get_node_linux.py

Node.js 26.15.0 was published on 2026-12-09, more than seven days before it was chosen (ADR 0008). It is the version
the project is developed with on Windows.
"""
from __future__ import annotations

import hashlib
import shutil
import urllib.request
from pathlib import Path

VERSION = "v26.15.0"
NAME = f"node-{VERSION}-linux-x64.tar.xz"
URL = f"https://nodejs.org/dist/{VERSION}/{NAME}"
SHA256 = "8cca2e7a67e8e7d21ba7929638b18c5ad1c77a3229c1105b687dd1522b7c3fc6"  # nodejs.org/dist/v26.15.0/SHASUMS256.txt

ROOT = Path(__file__).resolve().parents[2]
dest = ROOT / ".tools" / "downloads" / NAME


def sha256(p: Path) -> str:
    h = hashlib.sha256()
    with p.open("rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


if not (dest.exists() and sha256(dest) == SHA256):
    dest.parent.mkdir(parents=True, exist_ok=True)
    part = dest.with_suffix(".part")
    with urllib.request.urlopen(URL, timeout=120) as r, part.open("wb") as f:
        shutil.copyfileobj(r, f)
    got = sha256(part)
    if got != SHA256:
        part.unlink()
        raise SystemExit(f"{NAME}: SHA-256 {got} is not the published {SHA256}; deleted")
    part.replace(dest)
print(f"{NAME}: SHA-256 matches nodejs.org; unpack it on Linux with: tar -xJf .tools/downloads/{NAME} -C .tools/node-linux --strip-components=1")

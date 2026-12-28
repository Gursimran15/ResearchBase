"""Gets the tools that make the tutorial videos into .tools/ (ignored by Git), checks each download, and writes
.tools/tools.json. Nothing is installed system-wide and no administrator rights are needed. Run: python tools/tutorials/setup_tools.py

- FFmpeg 9.1, the "essentials" build of gyan.dev (linked from ffmpeg.org's download page), GPL-3.0. Used on this
  computer only to make the videos; it is not part of ResearchBase or its installer.
- Kokoro-82M v1.0 (Apache-2.0) in ONNX form with its voices, from the kokoro-onnx project's releases.
- A Python environment with kokoro-onnx and its dependencies at the versions in tts-requirements.txt.

Every version here was published at least seven days before it was chosen (the dependency age rule of ADR 0008 and
ADR 0055). A file whose SHA-256 differs from the one written below is deleted and the script stops.
"""
from __future__ import annotations

import hashlib
import json
import os
import shutil
import subprocess
import sys
import urllib.request
import zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
TOOLS = Path(os.environ.get("RB_TUTORIAL_TOOLS", ROOT / ".tools"))
HERE = Path(__file__).resolve().parent

DOWNLOADS = {
    # name: (url, sha256, where its two sources agree)
    "ffmpeg-9.1-essentials_build.zip": (
        "https://www.gyan.dev/ffmpeg/builds/packages/ffmpeg-9.1-essentials_build.zip",
        "b9bbbb3acece000cbeec994f856649354e52c773807841e78908374b24d658fd",
        "gyan.dev's .sha256 file and the GitHub release digest of GyanD/codexffmpeg 9.1 (published 2026-11-20)",
    ),
    "kokoro-v1.0.onnx": (
        "https://github.com/thewh1teagle/kokoro-onnx/releases/download/model-files-v1.1/kokoro-v1.0.onnx",
        "beb0d1848dee9a49da392cc3df26958d46cfa35d321edf434f52949153f0df3a",
        "GitHub's release digest (model-files-v1.1, published 2025-03-01)",
    ),
    "voices-v1.0.bin": (
        "https://github.com/thewh1teagle/kokoro-onnx/releases/download/model-files-v1.1/voices-v1.0.bin",
        "bca610b8308e8d99f32e6fe4197e7ec01679264efed0cac9140fe9c29f1fbf7d",
        "GitHub's release digest (model-files-v1.1, published 2025-03-01)",
    ),
}


def sha256(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def fetch(name: str, dest: Path) -> Path:
    url, want, _ = DOWNLOADS[name]
    if dest.exists() and sha256(dest) == want:
        return dest
    dest.parent.mkdir(parents=True, exist_ok=True)
    tmp = dest.with_suffix(dest.suffix + ".part")
    print(f"downloading {name}")
    with urllib.request.urlopen(url, timeout=120) as r, tmp.open("wb") as f:
        shutil.copyfileobj(r, f)
    got = sha256(tmp)
    if got != want:
        tmp.unlink()
        raise SystemExit(f"{name}: SHA-256 {got} is not the expected {want}; deleted")
    os.replace(tmp, dest)
    return dest


def main() -> int:
    TOOLS.mkdir(parents=True, exist_ok=True)
    zip_path = fetch("ffmpeg-9.1-essentials_build.zip", TOOLS / "downloads" / "ffmpeg-9.1-essentials_build.zip")
    bin_dir = TOOLS / "ffmpeg" / "ffmpeg-9.1-essentials_build" / "bin"
    if not (bin_dir / "ffmpeg.exe").exists():
        with zipfile.ZipFile(zip_path) as z:
            for member in z.namelist():  # refuse paths that would leave the folder
                if member.startswith(("/", "\\")) or ".." in Path(member).parts:
                    raise SystemExit(f"unsafe path in the archive: {member}")
            z.extractall(TOOLS / "ffmpeg")
    for name in ("kokoro-v1.0.onnx", "voices-v1.0.bin"):
        fetch(name, TOOLS / "kokoro" / name)

    venv = TOOLS / "tts-venv"
    python = venv / ("Scripts/python.exe" if os.name == "nt" else "bin/python")
    if not python.exists():
        subprocess.run([sys.executable, "-m", "venv", str(venv)], check=True)
    subprocess.run([str(python), "-m", "pip", "install", "-q", "--disable-pip-version-check", "--no-deps",
                    "-r", str(HERE / "tts-requirements.txt")], check=True)
    subprocess.run([str(python), "-m", "pip", "check", "--disable-pip-version-check"], check=True)

    ffmpeg = bin_dir / ("ffmpeg.exe" if os.name == "nt" else "ffmpeg")
    ffprobe = bin_dir / ("ffprobe.exe" if os.name == "nt" else "ffprobe")
    version = subprocess.run([str(ffmpeg), "-hide_banner", "-version"], capture_output=True, text=True, check=True).stdout.split("\n")[0]
    manifest = {"ffmpeg": str(ffmpeg), "ffprobe": str(ffprobe), "python": str(python), "ffmpegVersion": version,
                "kokoro": {n: DOWNLOADS[n][1] for n in ("kokoro-v1.0.onnx", "voices-v1.0.bin")}}
    (TOOLS / "tools.json").write_text(json.dumps(manifest, indent=1), encoding="utf-8")
    print(f"ready: {version}; narration environment at {venv.name}; tools.json written")
    return 0


if __name__ == "__main__":
    sys.exit(main())

"""Checks finished tutorial videos (Run 5 acceptance K-3; the checks of rc.3's record, RUN4_RC3_OWNER_PREP §4, as a tool).

    python tools/tutorials/check_videos.py <folder> [id ...] [--ocr WORK] [--sheets DIR]

For each video `<id>` in the folder (all with a manifest `<id>.json` when no id is given):

- **Integrity:** every file the manifest lists has its SHA-256; the MP4's index (`moov`) comes before its data.
- **Streams:** H.264 at 1920 x 1080 and 30 frames a second, AAC at 48 kHz; the duration equals the manifest's to
  0.05 s.
- **Captions and chapters inside** (review R5-6d-04): the caption track inside has the sidecar `.en.vtt`'s cues, each
  start and end to a millisecond; the chapters FFmpeg reads have the manifest's titles and starts (to 0.05 s); the
  chapter track (the MP4's text track of chapters, which some players read alone) has one sample per chapter, and
  the chapters are that track's: in its time base, the last ending where it ends (R5-6e-03).
- **Decoding:** a full decode reports no error; the video's frames (its packets, counted without decoding) are
  duration x 30 (to one frame), and a walkthrough's are exactly its parts' frames, since it is joined by copying;
  no gap between frame times longer than 2.5 frame periods; no black stretch of 0.3 s or more. A walkthrough's
  manifest also names each part's MP4 by SHA-256: those parts must be the folder's, in chapter order.
- **Narration:** integrated loudness between LOUDNESS's bounds, and the loudest 100 ms of every caption cue, which must
  be above -35 dB: a cue over silence means captions and voice have come apart (a small offset is not found). A
  captions file without a cue fails.
- **Private text** in the captions, chapters, description and transcript, in the MP4's own tags and in the caption
  tracks inside it: a home folder, a temporary folder, the
  builder's identity (Git name and address, account and computer names, as `scan_package.py` finds them), an e-mail
  address other than a reserved example, a key-like string (`apps/desktop/tutorials/privacy.ts`'s pattern), and a
  term of the private term list as `check_project.py` reads it, also the outside list named by RB_PRIVATE_TERMS_FILE
  (D-145; review R5-6i). A term found is named only as such; a list that is set but cannot be used fails the run.
- With `--ocr WORK`: a frame every 4 s is written to WORK and read by Windows' own OCR (`Windows.Media.Ocr`); the text
  read is searched the same way. Windows only. Fewer than nine frames in ten with text read fails: an OCR without a
  language reads nothing. OCR does not read blurred regions, can misread, and a frame every 4 s can miss something
  shown for less.
- An identifier the owner withholds from public versions (REQ-REL-08), whose salted hash is in
  `tools/public/withheld.txt` (see `tools/withheld.py`), in the same text and the text read by OCR. The list is never
  public: without it the check does not run, which `--strict` fails; a list that is there but cannot be used fails the
  run always. With `--strict`, every entry of the list must also match one of this repository's never-public files at
  HEAD, or the run fails (an entry that matches nothing searches for nothing; see `canary` in `tools/withheld.py`).
- The manifest must list the five files of a video. With `--strict`, a run that found no identity name, no private
  term or no withheld-identifier list to search for, fails.
- With `--sheets DIR`: contact sheets of a frame every 8 s, 4 x 4 to a sheet, for looking at by eye.

Nothing found is ever printed: only the file or frame time and the kind. Exit status 1 if anything failed.
FFmpeg is taken from `.tools/` (`tools/tutorials/setup_tools.py`) unless RB_FFMPEG_DIR names its `bin` folder.
"""
from __future__ import annotations

import argparse
import hashlib
import json
import os
import re
import subprocess
import sys
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "tools"))
import check_project as cp  # noqa: E402
import scan_package as sp  # noqa: E402
import withheld  # noqa: E402

FPS = 30
LOUDNESS = (-20.0, -12.0)  # LUFS; the narration is made at about -16 (rc.3 -16.0 to -17.2)
OCR_READ = 0.9
SUFFIXES = (".mp4", ".en.vtt", ".chapters.vtt", ".description.txt", ".transcript.md")
TEXT_FILES = (".en.vtt", ".chapters.vtt", ".description.txt", ".transcript.md")
EMAIL = re.compile(r"[A-Za-z0-9._%+-]+@([A-Za-z0-9-]+\.)+[A-Za-z]{2,}")
EXAMPLE_MAIL = re.compile(r"@(?:[A-Za-z0-9-]+\.)*(?:example\.(?:org|com|net)|invalid|test)$", re.I)
TEMP = re.compile(r"AppData[\\/]+Local[\\/]+Temp|(?<![A-Za-z0-9])/tmp/|\\Temp\\rb-", re.I)


def keylike() -> re.Pattern[str]:
    source = (ROOT / "apps/desktop/tutorials/privacy.ts").read_text(encoding="utf-8")
    m = re.search(r"KEYLIKE_SOURCE = String\.raw`([^`]+)`", source)
    if not m:
        raise SystemExit("the key-like pattern was not found in privacy.ts")
    return re.compile(m.group(1))


def tools() -> tuple[str, str]:
    given = os.environ.get("RB_FFMPEG_DIR")
    bins = [Path(given)] if given else sorted((ROOT / ".tools" / "ffmpeg").glob("*/bin"))
    for b in bins:
        exe = ".exe" if os.name == "nt" else ""
        if (b / f"ffmpeg{exe}").exists():
            return str(b / f"ffmpeg{exe}"), str(b / f"ffprobe{exe}")
    raise SystemExit("FFmpeg not found: run tools/tutorials/setup_tools.py or set RB_FFMPEG_DIR")


def run(args: list[str]) -> subprocess.CompletedProcess[str]:
    return subprocess.run(args, capture_output=True, text=True, encoding="utf-8", errors="replace")


def probe(ffprobe: str, path: Path, *args: str) -> dict:
    return json.loads(run([ffprobe, "-v", "error", "-of", "json", *args, str(path)]).stdout or "{}")


def moov_first(path: Path) -> bool:
    with path.open("rb") as f:
        while True:
            head = f.read(8)
            if len(head) < 8:
                return False
            size, kind = int.from_bytes(head[:4], "big"), head[4:8]
            if kind == b"moov":
                return True
            if kind == b"mdat":
                return False
            if size == 1:
                size = int.from_bytes(f.read(8), "big") - 8
            f.seek(size - 8, 1)


def cues(vtt: str) -> list[tuple[float, float]]:
    def secs(t: str) -> float:
        parts = [float(p) for p in t.replace(",", ".").split(":")]
        return sum(p * 60 ** i for i, p in enumerate(reversed(parts)))
    return [(secs(a), secs(b)) for a, b in re.findall(r"([\d:.]+) --> ([\d:.]+)", vtt)]


class Markers:
    """What must not appear: found by kind, never shown."""

    def __init__(self) -> None:
        self.identity = sp.git_identity(ROOT)
        self.key = keylike()
        self.private = cp.Private(ROOT)
        self.held = withheld.load(ROOT)

    def kinds(self, line: str) -> list[str]:
        found = []
        if sp.HOME.search(line):
            found.append("a home folder")
        if TEMP.search(line):
            found.append("a temporary folder")
        bare = sp.PUBLIC_ADDRESSES.sub(" ", line)
        for n in self.identity:
            if n.text_pattern().search(bare):
                found.append(f"the builder's identity ({n.source})")
        if any(t.search(bare) for t in self.private.terms):
            found.append("a term from the private term list")
        if any(not EXAMPLE_MAIL.search(m.group(0)) for m in EMAIL.finditer(line)):
            found.append("an e-mail address")
        if self.key.search(line) or any(p.search(line) for p in cp.SECRET_PATTERNS):
            found.append("a key-like string")
        found += [f"a withheld identifier (a {k})" for k in sorted({k for _, k in self.held.find(line)})]
        return found


OCR_SCRIPT = r"""
param([string]$Dir, [string]$Out)
Add-Type -AssemblyName System.Runtime.WindowsRuntime
$null = [Windows.Storage.StorageFile, Windows.Storage, ContentType = WindowsRuntime]
$null = [Windows.Media.Ocr.OcrEngine, Windows.Foundation, ContentType = WindowsRuntime]
$null = [Windows.Graphics.Imaging.BitmapDecoder, Windows.Graphics, ContentType = WindowsRuntime]
$asTask = ([System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object {
    $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation`1' })[0]
function Wait-Op($op, [type]$t) { $task = $asTask.MakeGenericMethod($t).Invoke($null, @($op)); $null = $task.Wait(-1); $task.Result }
$engine = [Windows.Media.Ocr.OcrEngine]::TryCreateFromUserProfileLanguages()
$lines = foreach ($f in Get-ChildItem -LiteralPath $Dir -Filter *.png | Sort-Object Name) {
    $file = Wait-Op ([Windows.Storage.StorageFile]::GetFileFromPathAsync($f.FullName)) ([Windows.Storage.StorageFile])
    $stream = Wait-Op ($file.OpenAsync([Windows.Storage.FileAccessMode]::Read)) ([Windows.Storage.Streams.IRandomAccessStream])
    $decoder = Wait-Op ([Windows.Graphics.Imaging.BitmapDecoder]::CreateAsync($stream)) ([Windows.Graphics.Imaging.BitmapDecoder])
    $bitmap = Wait-Op ($decoder.GetSoftwareBitmapAsync()) ([Windows.Graphics.Imaging.SoftwareBitmap])
    $result = Wait-Op ($engine.RecognizeAsync($bitmap)) ([Windows.Media.Ocr.OcrResult])
    $stream.Dispose()
    $f.BaseName + "`t" + (($result.Lines | ForEach-Object { $_.Text }) -join "`t")
}
[System.IO.File]::WriteAllLines($Out, [string[]]$lines, (New-Object System.Text.UTF8Encoding($false)))
"""


def ocr(ffmpeg: str, mp4: Path, work: Path) -> list[tuple[float, list[str]]]:
    """A frame every 4 s, read by Windows' OCR; (time, lines read) per frame."""
    frames = work / mp4.stem
    frames.mkdir(parents=True, exist_ok=True)
    for old in frames.glob("*.png"):
        old.unlink()
    run([ffmpeg, "-v", "error", "-i", str(mp4), "-vf", "fps=1/4", str(frames / "%05d.png")])
    script = work / "ocr.ps1"
    script.write_text(OCR_SCRIPT, encoding="utf-8-sig")
    out = work / f"{mp4.stem}.ocr.txt"
    p = run(["powershell.exe", "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", str(script),
             "-Dir", str(frames), "-Out", str(out)])
    if p.returncode != 0 or not out.exists():
        raise SystemExit(f"OCR failed for {mp4.name}: {p.stderr.strip()[:300]}")
    result = []
    for line in out.read_text(encoding="utf-8").splitlines():
        name, *read = line.split("\t")
        # ffmpeg's fps filter puts frame n (from 1) at (n - 1) x 4 s, the middle of its interval rounded down.
        result.append(((int(name) - 1) * 4.0, [r for r in read if r.strip()]))
    return result


def manifest_problems(vid: str, manifest: dict) -> list[str]:
    missing = [f"{vid}{s}" for s in SUFFIXES if f"{vid}{s}" not in manifest.get("files", {})]
    return [f"{vid}.json: does not list {', '.join(missing)}"] if missing else []


def parts_problems(vid: str, manifest: dict, folder: Path) -> list[str]:
    """A walkthrough (D-144) names each part's MP4 by its SHA-256: each part must be in the same folder, with that MP4,
    in the order of its chapters."""
    out = []
    parts = manifest.get("parts", [])
    titles = [c.get("title") for c in manifest.get("chapters", [])]
    for i, part in enumerate(parts):
        pm = folder / f"{part.get('id')}.json"
        if not pm.is_file():
            out.append(f"{vid}.json: its part {part.get('id')} is not in this folder")
            continue
        own = json.loads(pm.read_text(encoding="utf-8"))
        if own.get("files", {}).get(f"{part['id']}.mp4") != part.get("mp4"):
            out.append(f"{vid}.json: its part {part['id']} is not the {part['id']}.mp4 of this folder")
        if i >= len(titles) or titles[i] != own.get("title"):
            out.append(f"{vid}.json: chapter {i + 1} is not the title of its part {part['id']}")
    if len(titles) != len(parts):
        out.append(f"{vid}.json: {len(titles)} chapters for {len(parts)} parts")
    return out


def caption_track_problems(vid: str, inner: list[tuple[float, float]], side: list[tuple[float, float]]) -> list[str]:
    """The caption track inside against the sidecar captions: the same cues, to a millisecond."""
    if len(inner) != len(side):
        return [f"{vid}.mp4: {len(inner)} cues inside, {len(side)} in {vid}.en.vtt"]
    off = [i for i, (a, b) in enumerate(zip(inner, side)) if abs(a[0] - b[0]) > 0.0015 or abs(a[1] - b[1]) > 0.0015]
    return [f"{vid}.mp4: {len(off)} cues inside differ in time from {vid}.en.vtt, the first at {side[off[0]][0]:.3f} s"] if off else []


def chapter_problems(vid: str, read: list[tuple[float, str]], listed: list[tuple[float, str]], samples: list[int]) -> list[str]:
    """The chapters FFmpeg reads (start, title) against the manifest's, and the chapter track's sample counts."""
    out = []
    if len(read) != len(listed):
        out.append(f"{vid}.mp4: {len(read)} chapters, the manifest has {len(listed)}")
    else:
        for i, ((s, title), (at, want)) in enumerate(zip(read, listed), 1):
            if title != want or abs(s - at) > 0.051:
                out.append(f"{vid}.mp4: chapter {i} starts at {s:.2f} s as {title!r}; the manifest has {at} s, {want!r}")
    if samples != [len(listed)]:
        out.append(f"{vid}.mp4: the chapter track has {samples or 'no'} samples, not one for each of {len(listed)} chapters")
    return out


def chapter_source_problems(vid: str, chapters: list[dict], tracks: list[dict]) -> list[str]:
    """That FFmpeg's chapters come from the chapter track itself (review R5-6e-03): each in the track's time base, and
    the track ending where the last chapter ends. Chapters read from the MP4's other list would be in its own time
    base, and a track that holds other times would end elsewhere."""
    if len(tracks) != 1 or not chapters:
        return []  # chapter_problems says so
    base, end = tracks[0].get("time_base"), str(tracks[0].get("duration_ts", ""))
    out = []
    if any(c.get("time_base") != base for c in chapters):
        out.append(f"{vid}.mp4: the chapters are not in the chapter track's time base {base}")
    if str(chapters[-1].get("end", "")) != end:
        out.append(f"{vid}.mp4: the chapter track ends at {end}, the last chapter at {chapters[-1].get('end')}")
    return out


def loudness_problems(vid: str, log: str) -> list[str]:
    found = re.findall(r"I:\s+(-?[\d.]+) LUFS", log)
    if not found:
        return [f"{vid}.mp4: no loudness reading"]
    value = float(found[-1])
    low, high = LOUDNESS
    return [] if low <= value <= high else [f"{vid}.mp4: loudness {value} LUFS, outside {low} to {high}"]


def cue_problems(vid: str, levels: list[tuple[float, float]]) -> list[str]:
    """(start, loudest 100 ms in dB) per cue."""
    if not levels:
        return [f"{vid}.en.vtt: no caption cue"]
    return [f"{vid}.en.vtt: the cue at {s:.1f} s has no speech (loudest 100 ms {top:.1f} dB)" for s, top in levels if top < -35]


def ocr_problems(vid: str, frames: list[tuple[float, list[str]]], markers: "Markers") -> list[str]:
    out = []
    read = sum(1 for _, lines in frames if lines)
    if not frames or read < OCR_READ * len(frames):
        out.append(f"{vid}.mp4: OCR read text in {read} of {len(frames)} frames, fewer than {OCR_READ:.0%}")
    for at, lines in frames:
        for kind in sorted({k for l in lines for k in markers.kinds(l)}):
            out.append(f"{vid}.mp4 at {at:.0f} s (OCR): {kind}")
    return out


def check(folder: Path, vid: str, ffmpeg: str, ffprobe: str, markers: Markers, work: Path | None, sheets: Path | None) -> list[str]:
    bad: list[str] = []
    manifest = json.loads((folder / f"{vid}.json").read_text(encoding="utf-8"))
    bad += manifest_problems(vid, manifest)
    if "parts" in manifest:
        bad += parts_problems(vid, manifest, folder)
    for name, digest in manifest["files"].items():
        p = folder / name
        if not p.exists():
            bad.append(f"{name}: missing")
        elif hashlib.sha256(p.read_bytes()).hexdigest() != digest:
            bad.append(f"{name}: not the file its manifest lists")
    mp4 = folder / f"{vid}.mp4"
    if not moov_first(mp4):
        bad.append(f"{mp4.name}: the index is not at the front")
    info = probe(ffprobe, mp4, "-show_streams", "-show_format", "-show_chapters")
    streams = info.get("streams", [])
    video = [s for s in streams if s.get("codec_type") == "video"]
    audio = [s for s in streams if s.get("codec_type") == "audio"]
    subs = [s for s in streams if s.get("codec_type") == "subtitle"]
    if not (video and video[0].get("codec_name") == "h264" and (video[0].get("width"), video[0].get("height")) == (1920, 1080)
            and video[0].get("r_frame_rate") == f"{FPS}/1"):
        bad.append(f"{mp4.name}: the video stream is not H.264 1920 x 1080 at {FPS} fps")
    if not (audio and audio[0].get("codec_name") == "aac" and audio[0].get("sample_rate") == "48000"):
        bad.append(f"{mp4.name}: the sound is not AAC at 48 kHz")
    if not subs:
        bad.append(f"{mp4.name}: no caption track inside")
    read = [(float(c.get("start_time", 0)), c.get("tags", {}).get("title", "")) for c in info.get("chapters", [])]
    listed = [(float(c.get("at", 0)), c.get("title", "")) for c in manifest.get("chapters", [])]
    # The chapter track's samples as the MP4 lists them: FFmpeg reads that track into its chapters and passes on no
    # packet of it, so they cannot be counted as packets.
    data = probe(ffprobe, mp4, "-select_streams", "d", "-show_entries", "stream=nb_frames,time_base,duration_ts").get("streams", [])
    bad += chapter_problems(vid, read, listed, [int(s.get("nb_frames") or 0) for s in data])
    bad += chapter_source_problems(vid, info.get("chapters", []), data)
    duration = float(info.get("format", {}).get("duration", 0))
    if abs(duration - float(manifest["seconds"])) > 0.05:
        bad.append(f"{mp4.name}: {duration:.2f} s long, the manifest says {manifest['seconds']}")

    # One full decode: errors, black stretches, loudness.
    p = run([ffmpeg, "-hide_banner", "-nostats", "-loglevel", "level+info", "-i", str(mp4),
             "-vf", "blackdetect=d=0.3:pix_th=0.10", "-af", "ebur128=framelog=quiet", "-f", "null", "-"])
    errors = [l for l in p.stderr.splitlines() if l.startswith(("[error]", "[fatal]")) or "] [error]" in l or "] [fatal]" in l]
    if p.returncode != 0 or errors:
        bad.append(f"{mp4.name}: {len(errors)} decoding errors (exit {p.returncode})")
    blacks = [l for l in p.stderr.splitlines() if "black_start" in l]
    if blacks:
        bad.append(f"{mp4.name}: {len(blacks)} black stretches of 0.3 s or more")
    loud = re.findall(r"I:\s+(-?[\d.]+) LUFS", p.stderr)
    bad += loudness_problems(vid, p.stderr)
    def pts(f: Path) -> list[float]:
        return sorted(float(t) for t in run([ffprobe, "-v", "error", "-select_streams", "v:0", "-show_entries", "packet=pts_time",
                                            "-of", "csv=p=0", str(f)]).stdout.split() if t.strip())
    times = pts(mp4)
    frames = len(times)
    if "parts" in manifest:
        # A walkthrough is joined by copying: exactly its parts' frames, none lost or doubled at a join.
        own = sum(len(pts(folder / f"{p['id']}.mp4")) for p in manifest["parts"] if (folder / f"{p['id']}.mp4").is_file())
        if frames != own:
            bad.append(f"{mp4.name}: {frames} frames, its parts have {own}")
    elif abs(frames - round(duration * FPS)) > 1:
        bad.append(f"{mp4.name}: {frames} frames, {duration:.2f} s x {FPS} is {round(duration * FPS)}")
    gap = max((b - a for a, b in zip(times, times[1:])), default=0)
    if gap > 2.5 / FPS:
        bad.append(f"{mp4.name}: a gap of {gap:.3f} s between frames")

    vtt = (folder / f"{vid}.en.vtt").read_text(encoding="utf-8")
    levels = []
    for start, end in cues(vtt):
        q = run([ffmpeg, "-hide_banner", "-nostats", "-ss", f"{start:.3f}", "-to", f"{end:.3f}", "-i", str(mp4), "-vn",
                 "-af", "asetnsamples=4800,astats=metadata=1:reset=1,ametadata=print:key=lavfi.astats.Overall.RMS_level",
                 "-f", "null", "-"])
        rms = [float(v) for v in re.findall(r"RMS_level=(-?[\d.]+|-inf)", q.stderr) if v != "-inf"]
        levels.append((start, max(rms, default=-200.0)))
    bad += cue_problems(vid, levels)
    quietest = min((top for _, top in levels), default=0.0)

    for suffix in TEXT_FILES:
        for number, line in enumerate((folder / f"{vid}{suffix}").read_text(encoding="utf-8").splitlines(), 1):
            for kind in markers.kinds(line):
                bad.append(f"{vid}{suffix}:{number}: {kind}")
    # The MP4's own tags and the caption tracks inside it (review R5-6c-12).
    tags = [f"{k}={v}" for s in [info.get("format", {}), *streams] for k, v in s.get("tags", {}).items()]
    for n in range(len(subs)):
        inner = run([ffmpeg, "-v", "error", "-i", str(mp4), "-map", f"0:s:{n}", "-f", "webvtt", "-"]).stdout
        tags += inner.splitlines()
        if n == 0:
            bad += caption_track_problems(vid, cues(inner), cues(vtt))
    for kind in sorted({k for line in tags for k in markers.kinds(line)}):
        bad.append(f"{mp4.name} (its tags and inner captions): {kind}")

    read_frames = 0
    if work is not None:
        frames_read = ocr(ffmpeg, mp4, work)
        read_frames = sum(1 for _, lines in frames_read if lines)
        bad += ocr_problems(vid, frames_read, markers)
    if sheets is not None:
        sheets.mkdir(parents=True, exist_ok=True)
        run([ffmpeg, "-v", "error", "-y", "-i", str(mp4), "-vf", "fps=1/8,scale=480:-1,tile=4x4", str(sheets / f"{vid}-%02d.png")])

    print(f"{vid}: {duration:.1f} s, {frames} frames, {len(info.get('chapters', []))} chapters, {len(cues(vtt))} cues, "
          f"loudness {loud[-1] if loud else '?'} LUFS, quietest cue {quietest:.1f} dB, "
          f"{manifest.get('wordsPerMinute')} words a minute, build {manifest.get('build')}"
          + (f", {read_frames} frames read by OCR" if work is not None else "")
          + (": PASS" if not bad else f": {len(bad)} FAILED"))
    return bad


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    ap.add_argument("folder", type=Path)
    ap.add_argument("ids", nargs="*")
    ap.add_argument("--ocr", type=Path, help="a work folder for the frames read by OCR (Windows)")
    ap.add_argument("--sheets", type=Path, help="a folder for contact sheets")
    ap.add_argument("--strict", action="store_true", help="fail when no identity name, or no private term, was found to search for")
    a = ap.parse_args(argv)
    ids = a.ids or sorted(p.name[:-5] for p in a.folder.glob("*.json"))
    if not ids:
        print("no video manifest found", file=sys.stderr)
        return 1
    ffmpeg, ffprobe = tools()
    markers = Markers()
    private = markers.private
    print(f"{len(markers.identity)} identity names and {len(private.terms)} private terms searched"
          + (f" (from {' and '.join(private.term_sources)})" if private.term_sources else ""))
    failed = [] if markers.identity or not a.strict else ["no identity name found (Git user, account, computer): the identity check did not run"]
    if private.term_list_problem:
        failed.append(f"{private.term_list_source} {private.term_list_problem}: the term check cannot run")
    elif a.strict and not private.terms:
        failed.append(f"no private term list (references/private/private_terms.txt or {cp.TERMS_ENV}): the term check did not run")
    held = markers.held
    print(f"{held.entries} withheld identifier(s) searched for ({withheld.LIST})")
    if held.problem and not held.missing:
        failed.append(held.problem)
    elif held.missing and a.strict:
        failed.append(f"no withheld-identifier list ({withheld.LIST}, never public): the check did not run")
    elif a.strict and (dead := withheld.canary(held, ROOT, "HEAD")):
        failed.append(dead)
    for vid in ids:
        failed += check(a.folder, vid, ffmpeg, ffprobe, markers, a.ocr, a.sheets)
    for f in failed:
        print(f"FAIL {f}")
    print(f"{len(ids)} videos: " + ("PASS" if not failed else f"{len(failed)} problems"))
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(main())

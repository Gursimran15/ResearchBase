"""Narration for the tutorial videos, made on this computer with Kokoro-82M (Apache-2.0), no service and no account.

Two commands, run with the Python of the tools' own environment (tools/tutorials/setup_tools.py makes it):

    narrate.py serve  --cache DIR [--voice af_heart] [--speed 0.9]
        Reads one JSON object a line on standard input, {"text": "..."}; answers one JSON line each,
        {"file": "<cache>/<sha256>.wav", "seconds": 2.41, "cached": true}. Kept running by the recorder.
    narrate.py mix    --timeline timeline.json --out narration.wav
        Places each clip of the timeline ({"clips": [{"file", "at"}], "seconds": total}) at its time in one track.

The spoken text may differ from the caption: the recorder sends what is to be said (tutorials/speech.ts turns
"ResearchBase" into "Research Base" and the like); the cache key is the spoken text, the voice and the speed.
"""
from __future__ import annotations

import argparse
import hashlib
import json
import os
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
ROOT = HERE.parent.parent
TOOLS = Path(os.environ.get("RB_TUTORIAL_TOOLS", ROOT / ".tools"))
RATE = 24_000


def key(text: str, voice: str, speed: float) -> str:
    return hashlib.sha256(f"kokoro-v1.0|{voice}|{speed:.3f}|{text}".encode("utf-8")).hexdigest()


def serve(args: argparse.Namespace) -> int:
    import soundfile as sf
    from kokoro_onnx import Kokoro

    cache = Path(args.cache)
    cache.mkdir(parents=True, exist_ok=True)
    kokoro = None
    for line in sys.stdin:
        line = line.strip()
        if not line:
            continue
        try:
            req = json.loads(line)
            text = str(req["text"]).strip()
            voice = str(req.get("voice") or args.voice)
            speed = float(req.get("speed") or args.speed)
            if not text:
                raise ValueError("empty text")
            path = cache / f"{key(text, voice, speed)}.wav"
            cached = path.exists()
            if not cached:
                if kokoro is None:
                    kokoro = Kokoro(str(TOOLS / "kokoro" / "kokoro-v1.0.onnx"), str(TOOLS / "kokoro" / "voices-v1.0.bin"))
                samples, rate = kokoro.create(text, voice=voice, speed=speed, lang="en-us")
                if rate != RATE:
                    raise ValueError(f"unexpected sample rate {rate}")
                tmp = path.with_suffix(".tmp.wav")
                sf.write(str(tmp), samples, rate, subtype="PCM_16")
                os.replace(tmp, path)
            info = sf.info(str(path))
            out = {"file": str(path), "seconds": round(info.frames / info.samplerate, 3), "cached": cached}
        except Exception as e:  # one bad line must not end the recording; the recorder reports it
            out = {"error": f"{type(e).__name__}: {e}"}
        sys.stdout.write(json.dumps(out) + "\n")
        sys.stdout.flush()
    return 0


def mix(args: argparse.Namespace) -> int:
    import numpy as np
    import soundfile as sf

    timeline = json.loads(Path(args.timeline).read_text(encoding="utf-8"))
    total = float(timeline["seconds"])
    track = np.zeros(int(total * RATE) + RATE, dtype=np.float32)
    for clip in timeline["clips"]:
        data, rate = sf.read(clip["file"], dtype="float32")
        if rate != RATE:
            raise SystemExit(f"{clip['file']}: sample rate {rate}, expected {RATE}")
        if data.ndim > 1:
            data = data.mean(axis=1)
        start = int(round(float(clip["at"]) * RATE))
        if start < 0:
            raise SystemExit(f"clip before the start: {clip}")
        end = start + len(data)
        if end > len(track):
            track = np.concatenate([track, np.zeros(end - len(track), dtype=np.float32)])
        track[start:end] += data
    track = track[: int(total * RATE)]
    peak = float(np.max(np.abs(track))) if len(track) else 0.0
    if peak > 0.98:  # overlapping clips would clip; scale down rather than distort
        track *= 0.98 / peak
    sf.write(args.out, track, RATE, subtype="PCM_16")
    print(json.dumps({"out": args.out, "seconds": round(len(track) / RATE, 3), "clips": len(timeline["clips"])}))
    return 0


def main() -> int:
    p = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    sub = p.add_subparsers(dest="cmd", required=True)
    s = sub.add_parser("serve")
    s.add_argument("--cache", required=True)
    s.add_argument("--voice", default="af_heart")
    s.add_argument("--speed", type=float, default=0.9)
    m = sub.add_parser("mix")
    m.add_argument("--timeline", required=True)
    m.add_argument("--out", required=True)
    args = p.parse_args()
    return serve(args) if args.cmd == "serve" else mix(args)


if __name__ == "__main__":
    sys.exit(main())

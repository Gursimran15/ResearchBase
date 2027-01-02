"""Narration for the tutorial videos, made on this computer, no service and no account: since D-256 with Chatterbox
(MIT; tools/tutorials/chatterbox_voice.py, which checks every line before it is used), before it with Kokoro-82M
(Apache-2.0), kept as the owner's fallback (`--engine kokoro`).

Run with the Python of the engine's own environment (.tools/chatterbox-venv, or .tools/tts-venv for Kokoro, which
tools/tutorials/setup_tools.py makes):

    narrate.py serve  --cache DIR [--engine chatterbox|kokoro] [--voice af_heart] [--speed 0.9]
        Reads one JSON object a line on standard input, {"text": "..."}; answers one JSON line each,
        {"file": "<cache>/<sha256>.wav", "seconds": 2.41, "cached": true}. Kept running by the recorder. A Chatterbox
        line that no attempt says correctly is answered with an error, which stops the recording.
    narrate.py selftest --cache DIR [--lines 20]
        The checker on prepared lines: each must pass as made and fail when damaged (a piece cut out, said twice, a
        long silence put in).
    narrate.py prepare --cache DIR --lines lines.jsonl [--report report.json]
        Makes and checks every line of the list (apps/desktop/tutorials/lines.ts writes it) into the same cache before
        anything is recorded, and reports each line's attempts and findings.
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
sys.path.insert(0, str(HERE))  # chatterbox_voice, beside this file (run with -I, which leaves the script's folder out)
ROOT = HERE.parent.parent
TOOLS = Path(os.environ.get("RB_TUTORIAL_TOOLS", ROOT / ".tools"))
RATE = 24_000


def key(text: str, voice: str, speed: float) -> str:
    return hashlib.sha256(f"kokoro-v1.0|{voice}|{speed:.3f}|{text}".encode("utf-8")).hexdigest()


def ffmpeg() -> str:
    return json.loads((TOOLS / "tools.json").read_text(encoding="utf-8"))["ffmpeg"]


def chatterbox_line(voice_box: dict, cache: Path, text: str) -> dict:
    import soundfile as sf
    import chatterbox_voice as cv

    path = cache / f"{cv.key(text)}.wav"
    sidecar = path.with_suffix(".json")
    cached = path.exists() and sidecar.exists()
    if not cached:
        if "voice" not in voice_box:
            voice_box["voice"] = cv.Voice(ffmpeg())
        samples, report = voice_box["voice"].say(text)
        cv.write(path, samples, report)
    report = json.loads(sidecar.read_text(encoding="utf-8"))
    info = sf.info(str(path))
    out = {"file": str(path), "seconds": round(info.frames / info.samplerate, 3), "cached": cached, "passed": report["passed"],
           "attempts": len(report["attempts"])}
    if not report["passed"]:
        last = min(report["attempts"], key=lambda a: a["cer"])
        out["error"] = f"no attempt of {len(report['attempts'])} said it correctly: {last['problems']} (heard: {last['heard']!r})"
    return out


def serve(args: argparse.Namespace) -> int:
    import soundfile as sf

    cache = Path(args.cache)
    cache.mkdir(parents=True, exist_ok=True)
    if args.engine == "chatterbox":
        box: dict = {}
        for line in sys.stdin:
            if not line.strip():
                continue
            try:
                out = chatterbox_line(box, cache, str(json.loads(line)["text"]).strip())
            except Exception as e:  # one bad line must not end the recording; the recorder reports it
                out = {"error": f"{type(e).__name__}: {e}"}
            sys.stdout.write(json.dumps(out) + "\n")
            sys.stdout.flush()
        return 0
    from kokoro_onnx import Kokoro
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


def prepare(args: argparse.Namespace) -> int:
    """In rounds, so that each model has the graphics card to itself: the voice makes every line still to make, then the
    recogniser checks them all; a line that failed is made again with the next seed in the next round."""
    import time
    import soundfile as sf
    import chatterbox_voice as cv

    cache = Path(args.cache)
    cache.mkdir(parents=True, exist_ok=True)
    lines = [json.loads(l) for l in Path(args.lines).read_text(encoding="utf-8").splitlines() if l.strip()]
    state: dict[str, dict] = {}
    for line in lines:
        text = line["spoken"]
        path = cache / f"{cv.key(text)}.wav"
        side = path.with_suffix(".json")
        done = json.loads(side.read_text(encoding="utf-8")) if path.exists() and side.exists() else None
        state[text] = {"line": line, "path": path, "tried": [], "best": None, "done": done}
    for round_ in range(cv.ATTEMPTS):
        todo = [s for s in state.values() if not (s["done"] and s["done"]["passed"]) and len(s["tried"]) == round_]
        if not todo:
            break
        print(json.dumps({"round": round_ + 1, "to make": len(todo)}), flush=True)
        speaker = cv.Speaker(ffmpeg())
        made = []
        for n, s in enumerate(todo, 1):
            t0 = time.monotonic()
            samples = speaker.make(s["line"]["spoken"], round_)
            made.append((s, samples, round(time.monotonic() - t0, 1)))
            if n % 20 == 0:
                print(json.dumps({"round": round_ + 1, "made": n, "of": len(todo)}), flush=True)
        speaker.close()
        listener = cv.Listener(on_gpu=True)
        for s, samples, made_in in made:
            t1 = time.monotonic()
            c = listener.check(samples, s["line"]["spoken"])
            s["tried"].append(cv.attempt(c, round_, made_in, round(time.monotonic() - t1, 1)))
            if s["best"] is None or c.score < s["best"][1].score:
                s["best"] = (samples, c, round_)
            if c.ok:
                s["done"] = cv.report(s["line"]["spoken"], True, round_, s["tried"])
                cv.write(s["path"], samples, s["done"])
        listener.close()
        print(json.dumps({"round": round_ + 1, "passed": sum(1 for s, _, _ in made if s["done"] and s["done"]["passed"]), "of": len(made)}), flush=True)
    results = []
    for s in state.values():
        if not (s["done"] and s["done"]["passed"]) and s["best"] is not None:
            samples, c, seed = s["best"]
            s["done"] = cv.report(s["line"]["spoken"], False, seed, s["tried"])
            cv.write(s["path"], samples, s["done"])
        info = sf.info(str(s["path"]))
        results.append({**s["line"], "file": str(s["path"]), "seconds": round(info.frames / info.samplerate, 3),
                        "passed": s["done"]["passed"], "attempts": len(s["done"]["attempts"])})
    if args.report:
        Path(args.report).write_text(json.dumps(results, indent=1, ensure_ascii=False), encoding="utf-8")
    failed = [r for r in results if not r["passed"]]
    for r in failed:
        print(json.dumps({"failed": r["spoken"], "video": r.get("video")}, ensure_ascii=False))
    print(json.dumps({"lines": len(results), "failed": len(failed)}))
    return 1 if failed else 0


def selftest(args: argparse.Namespace) -> int:
    """The checker on real lines: each prepared line must pass as made, and fail with a piece cut out, a piece said twice,
    or a long silence put in, at three places each. Prints one line per case and the counts."""
    import random
    import numpy as np
    import soundfile as sf
    import chatterbox_voice as cv

    reports = sorted(Path(args.cache).glob("*.json"))
    random.Random(7).shuffle(reports)
    listener = cv.Listener(on_gpu=True)
    counts = {"as made": [0, 0], "cut": [0, 0], "twice": [0, 0], "silence": [0, 0]}
    for side in reports[: args.lines]:
        rep_ = json.loads(side.read_text(encoding="utf-8"))
        if not rep_["passed"]:
            continue
        text = rep_["text"]
        w, _ = sf.read(str(side.with_suffix(".wav")), dtype="float32")
        cases = [("as made", w)]
        for at in (0.3, 0.5, 0.7):
            p = int(len(w) * at)
            cases += [("cut", np.concatenate([w[: p - int(0.35 * RATE)], w[p + int(0.35 * RATE):]])),
                      ("twice", np.concatenate([w[:p], w[p - int(0.6 * RATE):p], w[p:]])),
                      ("silence", np.concatenate([w[:p], np.zeros(int(1.6 * RATE), dtype="float32"), w[p:]]))]
        for kind, s in cases:
            c = listener.check(s, text)
            caught = not c.ok
            right = caught if kind != "as made" else not caught
            counts[kind][0 if right else 1] += 1
            print(json.dumps({"case": kind, "right": right, "problems": c.problems, "text": text[:60]}, ensure_ascii=False), flush=True)
    print(json.dumps({k: {"right": v[0], "wrong": v[1]} for k, v in counts.items()}))
    return 0 if all(v[1] == 0 for v in counts.values()) else 1


def main() -> int:
    p = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    sub = p.add_subparsers(dest="cmd", required=True)
    s = sub.add_parser("serve")
    s.add_argument("--cache", required=True)
    s.add_argument("--voice", default="af_heart")
    s.add_argument("--speed", type=float, default=0.9)
    s.add_argument("--engine", choices=["chatterbox", "kokoro"], default="chatterbox")
    r = sub.add_parser("prepare")
    r.add_argument("--cache", required=True)
    r.add_argument("--lines", required=True)
    r.add_argument("--report")
    st = sub.add_parser("selftest")
    st.add_argument("--cache", required=True)
    st.add_argument("--lines", type=int, default=20)
    m = sub.add_parser("mix")
    m.add_argument("--timeline", required=True)
    m.add_argument("--out", required=True)
    args = p.parse_args()
    return {"serve": serve, "prepare": prepare, "selftest": selftest, "mix": mix}[args.cmd](args)


if __name__ == "__main__":
    sys.exit(main())

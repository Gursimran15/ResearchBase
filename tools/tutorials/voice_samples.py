"""Comparison samples of the tutorial narration: one scene of the reading tutorial (04), spoken by several voices and in
two styles, for the owner to choose a narrator before any video is made again (owner's request of 2027-01-02).

    .tools/tts-venv/Scripts/python.exe tools/tutorials/voice_samples.py kokoro --out DIR
    .tools/chatterbox-venv/Scripts/python.exe tools/tutorials/voice_samples.py chatterbox --out DIR

Each sample is written as DIR/<name>.wav (24 kHz for Kokoro, 24 kHz for Chatterbox), then normalised by
`normalise` to the same loudness (EBU R128, -16 LUFS, true peak -1.5 dB) as DIR/<name>.m4a.

- The baseline is what the videos do now: each caption spoken on its own by Kokoro's af_heart at speed 0.9, with an
  even pause between them (apps/desktop/tutorials/director.ts waits for the action, which makes the pauses nearly even).
- The other samples speak a script rewritten to be said rather than read, a paragraph at a time, so that the voice
  carries one thought across its sentences; the pauses between paragraphs follow the script (a shorter one inside a
  topic, a longer one where the topic changes), not a fixed length.

Nothing is sent anywhere: both models run on this computer. Kokoro-82M and its voices are Apache-2.0; Chatterbox
(Resemble AI) is MIT, code and weights, and marks its audio with Resemble's imperceptible Perth watermark. Only
the models' own built-in voices are used: no voice is cloned.
"""
from __future__ import annotations

import argparse
import json
import subprocess
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
ROOT = HERE.parent.parent
TOOLS = ROOT / ".tools"

# The captions of the scene, as the reading tutorial says them now (04-reading.tutorial.ts, lines 37 to 54), with
# "Research Base" spelled as tutorials/speech.ts gives it to the voice.
CAPTIONS = [
    "Select a passage, and its actions appear beside it: highlight it by kind, underline it, add a note, keep it as a nugget, or copy it with its citation.",
    "The kinds help you read with purpose: a research question, a claim, evidence, an assumption. Choose the kind for new marks here, or make your own kinds and colours.",
    "A note is kept with its passage. It is private unless you share it.",
    "Previous and Next go through your marks, all of them or one kind.",
]

# The same scene, written to be spoken: (paragraph, pause after it in seconds).
SPOKEN = [
    ("When you select a passage, a few actions appear right beside it. You can highlight it, underline it, add a note, "
     "keep it as a nugget for later, or copy it together with its citation.", 0.55),
    ("Highlights come in kinds, such as a research question, a claim, a piece of evidence, or an assumption. "
     "That way, each mark also records why you made it.", 0.35),
    ("You choose the kind here. And if these don't match the way you read, you can make your own.", 0.8),
    ("A note stays with the passage it belongs to, and it's private, unless you decide to share it.", 0.7),
    ("Later, when you go back over a paper, Previous and Next take you through your marks: all of them, or just one kind.", 0.0),
]

KOKORO = [
    # name, voice, speed, style
    ("1-baseline-af_heart", "af_heart", 0.9, "captions"),
    ("2-af_heart-conversational", "af_heart", 1.0, "spoken"),
    ("3-am_michael-conversational", "am_michael", 1.0, "spoken"),
    ("4-bf_emma-conversational", "bf_emma", 0.97, "spoken"),
]


def silence(seconds: float, rate: int):
    import numpy as np
    return np.zeros(int(round(seconds * rate)), dtype=np.float32)


def kokoro(out: Path) -> None:
    import numpy as np
    import soundfile as sf
    from kokoro_onnx import Kokoro

    model = Kokoro(str(TOOLS / "kokoro" / "kokoro-v1.0.onnx"), str(TOOLS / "kokoro" / "voices-v1.0.bin"))
    for name, voice, speed, style in KOKORO:
        parts = []
        rate = 24_000
        if style == "captions":
            for i, text in enumerate(CAPTIONS):
                samples, rate = model.create(text, voice=voice, speed=speed, lang="en-gb" if voice.startswith("b") else "en-us")
                parts += [samples.astype(np.float32), silence(0.6 if i < len(CAPTIONS) - 1 else 0, rate)]
        else:
            for text, pause in SPOKEN:
                samples, rate = model.create(text, voice=voice, speed=speed, lang="en-gb" if voice.startswith("b") else "en-us")
                parts += [samples.astype(np.float32), silence(pause, rate)]
        sf.write(str(out / f"{name}.wav"), np.concatenate(parts), rate, subtype="PCM_16")
        print(json.dumps({"sample": name, "voice": voice, "speed": speed, "style": style}))


def chatterbox(out: Path) -> None:
    import numpy as np
    import soundfile as sf
    import torch
    from chatterbox.tts import ChatterboxTTS

    device = "cuda" if torch.cuda.is_available() else "cpu"
    model = ChatterboxTTS.from_pretrained(device=device)
    torch.manual_seed(7)
    parts = []
    for text, pause in SPOKEN:
        # Its built-in voice; a calm delivery (exaggeration below the default 0.5) at a measured pace.
        wav = model.generate(text, exaggeration=0.35, cfg_weight=0.5, temperature=0.7)
        parts += [wav.squeeze(0).cpu().numpy().astype(np.float32), silence(pause, model.sr)]
    name = "5-chatterbox-conversational"
    sf.write(str(out / f"{name}.wav"), np.concatenate(parts), model.sr, subtype="PCM_16")
    print(json.dumps({"sample": name, "model": "chatterbox-tts 0.1.7", "device": device, "rate": model.sr}))


def normalise(out: Path) -> None:
    ffmpeg = json.loads((TOOLS / "tools.json").read_text(encoding="utf-8"))["ffmpeg"]
    for wav in sorted(out.glob("*.wav")):
        subprocess.run([ffmpeg, "-v", "error", "-y", "-i", str(wav), "-af", "loudnorm=I=-16:TP=-1.5:LRA=11", "-ar", "48000",
                        "-c:a", "aac", "-b:a", "160k", str(wav.with_suffix(".m4a"))], check=True)
        print(json.dumps({"normalised": wav.with_suffix(".m4a").name}))


def main() -> int:
    p = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    p.add_argument("model", choices=["kokoro", "chatterbox", "normalise"])
    p.add_argument("--out", required=True)
    a = p.parse_args()
    out = Path(a.out)
    out.mkdir(parents=True, exist_ok=True)
    {"kokoro": kokoro, "chatterbox": chatterbox, "normalise": normalise}[a.model](out)
    return 0


if __name__ == "__main__":
    sys.exit(main())

"""The tutorials' narrator since D-256: Chatterbox (Resemble AI, MIT, its built-in voice, no cloning), made a little
slower, with every line checked before it is used.

A line is made, trimmed of the silence around it, slowed by `TEMPO` (ffmpeg's atempo, which keeps the pitch), and
then heard back twice: by a literal recogniser (wav2vec2, Apache-2.0), which catches a stretch said twice, and by a speech recogniser (OpenAI's Whisper medium.en, weights Apache-2.0, on this computer). It is kept only when what was heard is the
line: no word skipped, repeated or added, no word said so badly that the recogniser hears another, no long silence
inside it, a pace within bounds. A line that fails is made again with another seed, up to `ATTEMPTS` times; the
best attempt and every attempt's findings are written beside the clip as <clip>.json. A line no attempt passes is
reported as failed, never used in silence.

Chatterbox marks its audio with Resemble's imperceptible Perth watermark. Nothing is sent anywhere.
"""
from __future__ import annotations

import difflib
import os
import json
import re
import subprocess
from dataclasses import dataclass, field
from pathlib import Path

RATE = 24_000
MODEL = "chatterbox-tts 0.1.7"
# The delivery the owner chose from the samples (sample 5), slowed by about 6 % (owner's answer, D-256).
STYLE = {"exaggeration": 0.35, "cfg_weight": 0.5, "temperature": 0.7}
TEMPO = 0.94
ATTEMPTS = 6
RECOGNISER = "openai/whisper-medium.en"
# A second, literal recogniser (Apache-2.0): Whisper tidies speech and often leaves out a stretch said twice; this one
# writes what it hears letter by letter, so a repetition or a babble shows as letters the line does not have.
LITERAL = "facebook/wav2vec2-base-960h"

# Written forms the recogniser may give for what the narrator was asked to say (tutorials/speech.ts), taken to be
# the same word when the two are compared. Both sides are normalised with this table.
SAME = {
    "researchbase": "research base", "bibtex": "bib tech", "biblatex": "bib lay tech", "latex": "lay tech",
    "arxiv": "archive", "doi": "d o i", "dois": "d o eyes", "d.o.i.": "d o i", "json": "jason", "csl": "c s l",
    "ollama": "oh lama", "o lama": "oh lama", "openalex": "open alex", "crossref": "cross ref", "ai": "a i",
    "a.i.": "a i", "url": "u r l", "mcp": "m c p", "pdf": "p d f", "pdfs": "p d fs", "ris": "r i s",
    "onedrive": "one drive", "sharepoint": "share point", "webdav": "web dav", "ok": "okay", "e-mail": "email",
    # Spellings of one word (the recogniser writes American English; the captions keep the application's words).
    "organise": "organize", "organised": "organized", "recognise": "recognize", "recognising": "recognizing",
    "colour": "color", "colours": "colors", "licence": "license", "licences": "licenses", "catalogue": "catalog",
    "catalogues": "catalogs", "behaviour": "behavior", "favourite": "favorite", "centre": "center", "cancelled": "canceled",
}
NUMBERS = {"0": "zero", "1": "one", "2": "two", "3": "three", "4": "four", "5": "five", "6": "six", "7": "seven",
           "8": "eight", "9": "nine", "10": "ten", "12": "twelve", "14": "fourteen", "20": "twenty", "23": "twenty three"}


def words(text: str) -> list[str]:
    """The words of a line as the comparison sees them: lower case, no punctuation, the table above applied."""
    t = text.lower().replace("’", "'").replace("‘", "'")
    t = re.sub(r"\b(\d+)\.(\d+)\.(\d+)\.(\d+)\b", r"\1 dot \2 dot \3 dot \4", t)
    t = re.sub(r"\brc\.?\s*(\d)", r"release candidate \1", t)
    t = re.sub(r"(\d)\.(?=\d)", r"\1 point ", t)
    t = re.sub(r"(?<=\w)-(?=\w)", " ", t)
    out: list[str] = []
    for w in re.findall(r"[a-z0-9.']+", t):
        w = w.strip(".'")
        if not w:
            continue
        w = SAME.get(w, w)
        w = NUMBERS.get(w, w)
        out.extend(w.split())
    return out


def letters(ws: list[str]) -> str:
    return "".join(ws)


def distance(a: str, b: str) -> int:
    prev = list(range(len(b) + 1))
    for i, ca in enumerate(a, 1):
        cur = [i]
        for j, cb in enumerate(b, 1):
            cur.append(min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (ca != cb)))
        prev = cur
    return prev[-1]


@dataclass
class Check:
    heard: str
    cer: float
    missing: list[str] = field(default_factory=list)
    extra: list[str] = field(default_factory=list)
    changed: list[tuple[str, str]] = field(default_factory=list)
    repeated: list[str] = field(default_factory=list)
    seconds: float = 0.0
    words_per_minute: float = 0.0
    longest_silence: float = 0.0
    literal: str = ""
    literal_run: int = 0
    literal_growth: int = 0
    problems: list[str] = field(default_factory=list)

    @property
    def ok(self) -> bool:
        return not self.problems

    @property
    def score(self) -> float:
        """Lower is better: used to keep the best of several failed attempts."""
        return self.cer + 0.05 * len(self.problems)


def compare(said: str, heard: str) -> Check:
    want, got = words(said), words(heard)
    # Compared letter by letter with the spaces removed, "research base" and "researchbase" are the same.
    a, b = letters(want), letters(got)
    cer = distance(a, b) / max(1, len(a))
    c = Check(heard=heard, cer=round(cer, 4))
    for op, i1, i2, j1, j2 in difflib.SequenceMatcher(a=want, b=got, autojunk=False).get_opcodes():
        if op == "delete":
            c.missing += want[i1:i2]
        elif op == "insert":
            c.extra += got[j1:j2]
        elif op == "replace":
            w, g = " ".join(want[i1:i2]), " ".join(got[j1:j2])
            if w.replace(" ", "") != g.replace(" ", ""):
                c.changed.append((w, g))
    for k in range(1, 4):  # a run of one to three words said twice in a row, which the line does not have
        for i in range(len(got) - 2 * k + 1):
            run = got[i:i + k]
            if run == got[i + k:i + 2 * k] and " ".join(run + run) not in " ".join(want):
                c.repeated.append(" ".join(run))
    return c


def inserted(said: str, literal: str) -> tuple[int, int]:
    """(the longest run of letters the literal transcript has beyond the line, how many letters more it has)."""
    a, b = letters(words(said)), re.sub(r"[^a-z0-9]", "", literal.lower())
    runs = [(j2 - j1) - (i2 - i1) for op, i1, i2, j1, j2 in difflib.SequenceMatcher(a=a, b=b, autojunk=False).get_opcodes()
            if op in ("insert", "replace")]
    return max(runs, default=0), len(b) - len(a)


def judge(c: Check, said: str) -> Check:
    n = len(words(said))
    if c.cer > 0.06:
        c.problems.append(f"heard differs from the line ({c.cer:.1%} of letters)")
    # Every word counts: a word skipped, added, or heard as another (said so that it sounds like another) fails.
    if c.missing or c.extra:
        c.problems.append(f"words skipped or added: -{c.missing} +{c.extra}")
    if c.changed:
        c.problems.append(f"heard as other words: {c.changed}")
    if c.repeated:
        c.problems.append(f"repeated: {c.repeated}")
    if c.seconds and n:
        # The pace is set by TEMPO; these bounds catch a line that was rushed or stalled, far from the voice's own pace
        # (the chosen sample speaks at about 239 of these words a minute without its pauses, 207 with them).
        if c.words_per_minute > 260:
            c.problems.append(f"too fast ({c.words_per_minute:.0f} words a minute)")
        if c.words_per_minute < 110:
            c.problems.append(f"too slow ({c.words_per_minute:.0f} words a minute): a stall or a long pause")
    # Measured on good and damaged lines (docs/evidence/RUN7_NARRATION.md): good lines at most 2 letters in a run, a
    # stretch said twice 6 to 22.
    if c.literal and (c.literal_run >= 5 or c.literal_growth >= 8):
        c.problems.append(f"sound the line does not have, as if said twice ({c.literal_run} letters in a run, {c.literal_growth} more in all)")
    if c.longest_silence > 1.1:
        c.problems.append(f"a silence of {c.longest_silence:.1f} s inside the line")
    return c


def silences(samples, rate: int = RATE, floor_db: float = -45.0):
    """(start, end) of the stretches below `floor_db` (relative to the line's peak), in seconds, by 20 ms frames."""
    import numpy as np
    hop = int(rate * 0.02)
    if len(samples) < hop:
        return []
    frames = samples[: len(samples) // hop * hop].reshape(-1, hop)
    level = 20 * np.log10(np.sqrt((frames ** 2).mean(axis=1)) + 1e-9)
    quiet = level < (level.max() + floor_db)
    out, start = [], None
    for i, q in enumerate(quiet):
        if q and start is None:
            start = i
        if not q and start is not None:
            out.append((start * 0.02, i * 0.02))
            start = None
    if start is not None:
        out.append((start * 0.02, len(quiet) * 0.02))
    return out


def trim(samples, rate: int = RATE, keep: float = 0.08):
    """The line without the silence before and after it, with `keep` seconds left at each end."""
    s = silences(samples, rate)
    start = s[0][1] if s and s[0][0] == 0 else 0.0
    end = len(samples) / rate
    if s and abs(s[-1][1] - end) < 0.03:
        end = s[-1][0]
    a, b = max(0, int((start - keep) * rate)), min(len(samples), int((end + keep) * rate))
    return samples[a:b] if b > a else samples


def slow(samples, ffmpeg: str, tempo: float = TEMPO, rate: int = RATE):
    """The line at `tempo` of its speed, same pitch (ffmpeg atempo)."""
    import numpy as np
    raw = samples.astype(np.float32).tobytes()
    out = subprocess.run([ffmpeg, "-v", "error", "-f", "f32le", "-ar", str(rate), "-ac", "1", "-i", "pipe:0",
                          "-af", f"atempo={tempo}", "-f", "f32le", "-ar", str(rate), "-ac", "1", "pipe:1"],
                         input=raw, capture_output=True, check=True).stdout
    return np.frombuffer(out, dtype=np.float32).copy()


def _free(torch) -> None:
    import gc
    gc.collect()
    if torch.cuda.is_available():
        torch.cuda.empty_cache()


class Speaker:
    """Chatterbox, on the graphics card if there is one."""

    def __init__(self, ffmpeg: str, tempo: float = TEMPO):
        import torch
        from chatterbox.tts import ChatterboxTTS

        self.torch = torch
        self.device = "cuda" if torch.cuda.is_available() else "cpu"
        self.model = ChatterboxTTS.from_pretrained(device=self.device)
        if self.model.sr != RATE:
            raise ValueError(f"Chatterbox speaks at {self.model.sr} Hz, expected {RATE}")
        self.ffmpeg, self.tempo = ffmpeg, tempo

    def make(self, text: str, seed: int):
        self.torch.manual_seed(seed)
        if self.device == "cuda":
            self.torch.cuda.manual_seed_all(seed)
        wav = self.model.generate(text, **STYLE).squeeze(0).cpu().numpy().astype("float32")
        if self.device == "cuda":
            self.torch.cuda.empty_cache()  # give back the generation's scratch memory
        return slow(trim(wav), self.ffmpeg, self.tempo)

    def close(self) -> None:
        del self.model
        _free(self.torch)


class Listener:
    """The recogniser. Beside the speaker it does not fit a 6 GB card, so there it runs on the processor; alone, on the
    card (narrate.py prepare loads the two in turn)."""

    def __init__(self, on_gpu: bool):
        import torch
        from transformers import pipeline

        self.torch = torch
        on_gpu = on_gpu and torch.cuda.is_available()
        self.asr = pipeline("automatic-speech-recognition", model=RECOGNISER, device=0 if on_gpu else -1,
                            dtype=torch.float16 if on_gpu else torch.float32)
        from transformers import Wav2Vec2ForCTC, Wav2Vec2Processor
        self.device = "cuda" if on_gpu else "cpu"
        self.ctc_proc = Wav2Vec2Processor.from_pretrained(LITERAL)
        self.ctc = Wav2Vec2ForCTC.from_pretrained(LITERAL).to(self.device).eval()

    def hear(self, samples) -> tuple[str, str]:
        import librosa
        audio = librosa.resample(samples, orig_sr=RATE, target_sr=16_000)
        text = str(self.asr({"raw": audio, "sampling_rate": 16_000})["text"]).strip()
        x = self.ctc_proc(audio, sampling_rate=16_000, return_tensors="pt").input_values.to(self.device)
        with self.torch.no_grad():
            ids = self.ctc(x).logits.argmax(-1)
        return text, self.ctc_proc.batch_decode(ids)[0].lower()

    def check(self, samples, said: str) -> Check:
        heard, literal = self.hear(samples)
        c = compare(said, heard)
        c.literal = literal
        c.literal_run, c.literal_growth = inserted(said, literal)
        c.seconds = round(len(samples) / RATE, 3)
        c.words_per_minute = round(len(words(said)) / max(c.seconds, 0.1) * 60, 1)
        inner = [e - s for s, e in silences(samples) if s > 0.15 and e < c.seconds - 0.15]
        c.longest_silence = round(max(inner, default=0.0), 2)
        return judge(c, said)

    def close(self) -> None:
        del self.asr, self.ctc
        _free(self.torch)


def attempt(c: Check, seed: int, made_in: float, checked_in: float) -> dict:
    return {"seed": seed, "passed": c.ok, "problems": c.problems, "heard": c.heard, "cer": c.cer, "missing": c.missing,
            "extra": c.extra, "changed": c.changed, "repeated": c.repeated, "seconds": c.seconds,
            "wpm": c.words_per_minute, "longest_silence": c.longest_silence, "literal": c.literal,
            "literal_run": c.literal_run, "literal_growth": c.literal_growth, "made_in": made_in, "checked_in": checked_in}


def report(text: str, passed: bool, seed: int, tried: list[dict], tempo: float = TEMPO) -> dict:
    return {"model": MODEL, "style": STYLE, "tempo": tempo, "recogniser": RECOGNISER, "literal": LITERAL, "text": text, "passed": passed,
            "seed": seed, "attempts": tried}


class Voice:
    """Both at once, for a line made while recording (the recorder's narrator): the recogniser on the processor."""

    def __init__(self, ffmpeg: str, attempts: int = ATTEMPTS, tempo: float = TEMPO):
        self.speaker = Speaker(ffmpeg, tempo)
        self.listener = Listener(on_gpu=os.environ.get("RB_RECOGNISER_DEVICE", "cpu") == "cuda")
        self.attempts, self.tempo = attempts, tempo

    def say(self, text: str, first_seed: int = 0):
        """(samples, report): the first attempt that passes, or the best one with `passed: false`."""
        import time
        tried, best = [], None
        for n in range(self.attempts):
            seed = first_seed + n
            t0 = time.monotonic()
            samples = self.speaker.make(text, seed)
            t1 = time.monotonic()
            c = self.listener.check(samples, text)
            tried.append(attempt(c, seed, round(t1 - t0, 1), round(time.monotonic() - t1, 1)))
            if best is None or c.score < best[1].score:
                best = (samples, c, seed)
            if c.ok:
                break
        samples, c, seed = best
        return samples, report(text, c.ok, seed, tried, self.tempo)


def key(text: str, tempo: float = TEMPO) -> str:
    import hashlib
    style = json.dumps(STYLE, sort_keys=True)
    return hashlib.sha256(f"{MODEL}|{style}|{tempo:.3f}|{text}".encode("utf-8")).hexdigest()


def write(path: Path, samples, report: dict) -> None:
    import os
    import soundfile as sf
    tmp = path.with_suffix(".tmp.wav")
    sf.write(str(tmp), samples, RATE, subtype="PCM_16")
    os.replace(tmp, path)
    path.with_suffix(".json").write_text(json.dumps(report, indent=1, ensure_ascii=False), encoding="utf-8")

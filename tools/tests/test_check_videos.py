"""Tests of the parts of tools/tutorials/check_videos.py that need no video: cues, the MP4 index, the private text."""
from __future__ import annotations

import contextlib
import io
import json
import os
import re
import subprocess
import sys
import types
import tempfile
import unittest
import unittest.mock
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "tutorials"))
import check_videos as cv  # noqa: E402
import scan_package as sp  # noqa: E402

cp = cv.cp


def box(kind: bytes, body: bytes = b"") -> bytes:
    return (8 + len(body)).to_bytes(4, "big") + kind + body


class CheckVideos(unittest.TestCase):
    def setUp(self):
        # Never the owner's term list (D-145, review R5-6j-06): a test that wants one sets its own.
        patcher = unittest.mock.patch.dict(os.environ)
        patcher.start()
        self.addCleanup(patcher.stop)
        os.environ.pop(cp.TERMS_ENV, None)

    def test_cues_are_read_with_hours_or_without(self):
        vtt = "WEBVTT\n\n1\n00:00.500 --> 00:03.250\nHello.\n\n2\n01:02:03.000 --> 01:02:04.500\nLater.\n"
        self.assertEqual(cv.cues(vtt), [(0.5, 3.25), (3723.0, 3724.5)])

    def test_the_index_must_come_before_the_data(self):
        with tempfile.TemporaryDirectory() as tmp:
            good, late = Path(tmp) / "a.mp4", Path(tmp) / "b.mp4"
            good.write_bytes(box(b"ftyp", b"isom") + box(b"moov", b"x" * 20) + box(b"mdat", b"y" * 50))
            late.write_bytes(box(b"ftyp", b"isom") + box(b"mdat", b"y" * 50) + box(b"moov", b"x" * 20))
            self.assertTrue(cv.moov_first(good))
            self.assertFalse(cv.moov_first(late))

    def test_private_text_is_found_by_kind_and_public_text_passes(self):
        m = cv.Markers()
        m.identity = [sp.Name("account name", "synthbuilder")]
        cases = {
            r"C:\Users\someone\Documents\x.pdf": ["a home folder"],
            r"C:\Users\Public\AppData\Local\Temp\rb-1": ["a temporary folder"],
            "/tmp/rb-node-x/bin": ["a temporary folder"],
            "made by synthbuilder today": ["the builder's identity (account name)"],
            # Assembled, so that this file holds no address the public snapshot's scan would refuse (R5-6c-07).
            "write to ada" + "@" + "university.edu": ["an e-mail address"],
            "key sk-ant-" + "a1" * 12: ["a key-like string"],
        }
        for line, kinds in cases.items():
            with self.subTest(line=line[:12]):
                self.assertEqual(m.kinds(line), kinds)
        for line in ["Invented for the ResearchBase tutorials", "ada@example.org and admin@lab.test",
                     "http://localhost:8787/ and 127.0.0.1", "commit e3cff296ab",
                     "3f2a1b4c-5d6e-4f70-8a9b-0c1d2e3f4a5b"]:
            with self.subTest(line=line[:12]):
                self.assertEqual(m.kinds(line), [])

    def test_what_once_passed_unseen_now_fails(self):
        # Review R5-6c-08: an OCR that read nothing, captions without a cue, a manifest that lists too little, a
        # loudness out of bounds or missing.
        m = cv.Markers()
        m.identity = []
        self.assertEqual(cv.ocr_problems("v", [(0.0, []), (4.0, [])], m), ["v.mp4: OCR read text in 0 of 2 frames, fewer than 90%"])
        self.assertEqual(cv.ocr_problems("v", [], m), ["v.mp4: OCR read text in 0 of 0 frames, fewer than 90%"])
        ten = [(4.0 * i, ["ResearchBase Library"]) for i in range(9)] + [(36.0, [])]
        self.assertEqual(cv.ocr_problems("v", ten, m), [])
        self.assertEqual(cv.ocr_problems("v", ten[:8] + [(32.0, []), (36.0, [])], m)[0][:30], "v.mp4: OCR read text in 8 of 1")
        self.assertEqual(cv.ocr_problems("v", [(8.0, [r"C:\Users\someone\x"])] * 10, m)[-1], "v.mp4 at 8 s (OCR): a home folder")
        self.assertEqual(cv.cue_problems("v", []), ["v.en.vtt: no caption cue"])
        self.assertEqual(cv.cue_problems("v", [(1.0, -12.0), (5.5, -40.0)]), ["v.en.vtt: the cue at 5.5 s has no speech (loudest 100 ms -40.0 dB)"])
        full = {"files": {f"v{s}": "x" for s in cv.SUFFIXES}}
        self.assertEqual(cv.manifest_problems("v", full), [])
        self.assertEqual(cv.manifest_problems("v", {"files": {"v.mp4": "x"}}),
                         ["v.json: does not list v.en.vtt, v.chapters.vtt, v.description.txt, v.transcript.md"])
        self.assertEqual(cv.loudness_problems("v", "  I:         -16.5 LUFS"), [])
        self.assertEqual(cv.loudness_problems("v", "  I:         -31.0 LUFS"), ["v.mp4: loudness -31.0 LUFS, outside -20.0 to -12.0"])
        self.assertEqual(cv.loudness_problems("v", "nothing"), ["v.mp4: no loudness reading"])

    def test_a_walkthrough_is_made_of_exactly_the_videos_beside_it(self):
        # D-144: each part named by its MP4's SHA-256, in chapter order, in the same folder.
        with tempfile.TemporaryDirectory() as d:
            folder = Path(d)
            for vid, title, digest in [("00-a", "A", "aa"), ("01-b", "B", "bb")]:
                (folder / f"{vid}.json").write_text(json.dumps({"title": title, "files": {f"{vid}.mp4": digest}}), encoding="utf-8")
            good = {"chapters": [{"title": "A"}, {"title": "B"}], "parts": [{"id": "00-a", "mp4": "aa"}, {"id": "01-b", "mp4": "bb"}]}
            self.assertEqual(cv.parts_problems("w", good, folder), [])
            other = {**good, "parts": [{"id": "00-a", "mp4": "aa"}, {"id": "01-b", "mp4": "old"}]}
            self.assertEqual(cv.parts_problems("w", other, folder), ["w.json: its part 01-b is not the 01-b.mp4 of this folder"])
            swapped = {**good, "parts": list(reversed(good["parts"]))}
            self.assertEqual(len(cv.parts_problems("w", swapped, folder)), 2)
            missing = {"chapters": good["chapters"] + [{"title": "C"}], "parts": good["parts"] + [{"id": "02-c", "mp4": "cc"}]}
            self.assertEqual(cv.parts_problems("w", missing, folder), ["w.json: its part 02-c is not in this folder"])
            short = {**good, "chapters": good["chapters"][:1]}
            self.assertIn("w.json: 1 chapters for 2 parts", cv.parts_problems("w", short, folder))

    def test_the_captions_and_chapters_inside_must_be_those_listed(self):
        # Review R5-6d-04: the inner track against the sidecar, to a millisecond; chapters by start and title; one
        # chapter-track sample per chapter.
        side = [(1.0, 3.0), (80.0, 82.5)]
        self.assertEqual(cv.caption_track_problems("v", [(1.0, 3.0), (80.0005, 82.5)], side), [])
        self.assertEqual(cv.caption_track_problems("v", [(0.001, 0.003), (0.08, 0.0825)], side),
                         ["v.mp4: 2 cues inside differ in time from v.en.vtt, the first at 1.000 s"])
        self.assertEqual(cv.caption_track_problems("v", side[:1], side), ["v.mp4: 1 cues inside, 2 in v.en.vtt"])
        listed = [(0.0, "A"), (72.2, "B")]
        self.assertEqual(cv.chapter_problems("v", [(0.0, "A"), (72.2, "B")], listed, [2]), [])
        self.assertEqual(cv.chapter_problems("v", [(0.0, "A"), (72.2, "B")], listed, []),
                         ["v.mp4: the chapter track has no samples, not one for each of 2 chapters"])
        self.assertEqual(len(cv.chapter_problems("v", [(0.0, "A"), (72.2, "B")], listed, [1])), 1)
        self.assertEqual(cv.chapter_problems("v", [(0.0, "A"), (75.0, "B")], listed, [2]),
                         ["v.mp4: chapter 2 starts at 75.00 s as 'B'; the manifest has 72.2 s, 'B'"])
        self.assertEqual(len(cv.chapter_problems("v", [(0.0, "A"), (72.2, "C")], listed, [2])), 1)
        self.assertEqual(cv.chapter_problems("v", [(0.0, "A")], listed, [2])[0], "v.mp4: 1 chapters, the manifest has 2")

    def test_the_chapters_must_be_the_chapter_tracks(self):
        # Review R5-6e-03: the figures ffprobe gave for 08-wiki-ideas.mp4, then chapters from elsewhere.
        track = [{"time_base": "1/6000000", "duration_ts": 677892000, "nb_frames": "2"}]
        own = [{"time_base": "1/6000000", "end": 390264000}, {"time_base": "1/6000000", "end": 677892000}]
        self.assertEqual(cv.chapter_source_problems("v", own, track), [])
        other = [{"time_base": "1/1000", "end": 65044}, {"time_base": "1/1000", "end": 112982}]
        self.assertEqual(cv.chapter_source_problems("v", other, track), [
            "v.mp4: the chapters are not in the chapter track's time base 1/6000000",
            "v.mp4: the chapter track ends at 677892000, the last chapter at 112982"])
        short = [own[0], {"time_base": "1/6000000", "end": 600000000}]
        self.assertEqual(len(cv.chapter_source_problems("v", short, track)), 1)
        self.assertEqual(cv.chapter_source_problems("v", own, []), [])  # no track: chapter_problems says so

    def test_strict_fails_when_no_identity_name_was_found(self):
        # Review R5-6d-07: --strict, tested without a video.
        class NoIdentity:
            identity: list = []
            private = types.SimpleNamespace(terms=[re.compile("x")], term_sources=["a list"], term_list_problem=None, term_list_source="")
            held = cv.withheld.parse("number " + "0" * 64 + "\n")
        saved = (cv.tools, cv.Markers, cv.check)
        cv.tools, cv.Markers, cv.check = (lambda: ("ffmpeg", "ffprobe")), NoIdentity, (lambda *a: [])
        try:
            with tempfile.TemporaryDirectory() as d:
                (Path(d) / "00-a.json").write_text("{}", encoding="utf-8")
                with contextlib.redirect_stdout(io.StringIO()), contextlib.redirect_stderr(io.StringIO()):
                    self.assertEqual(cv.main([d]), 0)
                    self.assertEqual(cv.main([d, "--strict"]), 1)
        finally:
            cv.tools, cv.Markers, cv.check = saved

    def test_a_private_term_is_found_by_kind_and_the_term_list_decides_the_run(self):
        # Review R5-6i: the videos are searched for the private term list too, the outside one included. Invented terms;
        # a scratch folder stands for the repository, so that no list of this computer is read.
        with tempfile.TemporaryDirectory() as d, tempfile.TemporaryDirectory(prefix="rb-outside-") as o:
            listed = Path(o) / "outside" / "list.txt"
            listed.parent.mkdir()
            listed.write_text("Quorvelle Atelier\n", encoding="utf-8")
            (Path(d) / "videos").mkdir()
            (Path(d) / "videos" / "00-a.json").write_text("{}", encoding="utf-8")
            recorder = Path(d) / "apps/desktop/tutorials/privacy.ts"
            recorder.parent.mkdir(parents=True)
            recorder.write_bytes((cv.ROOT / "apps/desktop/tutorials/privacy.ts").read_bytes())
            saved = (cv.ROOT, cv.tools, cv.check)
            cv.ROOT, cv.tools, cv.check = Path(d), (lambda: ("ffmpeg", "ffprobe")), (lambda *a: [])
            try:
                with unittest.mock.patch.dict(os.environ, {cp.TERMS_ENV: str(listed)}):
                    m = cv.Markers()
                m.identity = []
                self.assertEqual(m.kinds("Lab of QUORVELLE ATELIER, 2026"), ["a term from the private term list"])
                self.assertEqual(m.kinds("Quorvelle Atelierwork"), [])
                # (the outside list, --strict, exit code, what the output must say)
                for value, strict, code, says in ((str(listed), True, None, "1 private terms searched (from the term list named by RB_PRIVATE_TERMS_FILE)"),
                                                  (str(Path(o) / "outside" / "missing.txt"), False, 1, "FAIL the term list named by RB_PRIVATE_TERMS_FILE does not exist or cannot be reached"),
                                                  (None, True, 1, "FAIL no private term list"),
                                                  (None, False, None, "0 private terms searched")):
                    env = {k: v for k, v in os.environ.items() if k != cp.TERMS_ENV}
                    if value:
                        env[cp.TERMS_ENV] = value
                    with self.subTest(value=bool(value), strict=strict), unittest.mock.patch.dict(os.environ, env, clear=True):
                        out = io.StringIO()
                        with contextlib.redirect_stdout(out), contextlib.redirect_stderr(io.StringIO()):
                            got = cv.main([str(Path(d) / "videos")] + (["--strict"] if strict else []))
                        if code is not None:
                            self.assertEqual(got, code, out.getvalue())
                        self.assertIn(says, out.getvalue())
                        self.assertNotIn("outside", out.getvalue())
                        self.assertNotIn("quorvelle", out.getvalue().lower())
            finally:
                cv.ROOT, cv.tools, cv.check = saved

    def test_a_withheld_identifier_is_found_by_kind_and_the_list_decides_the_run(self):
        # The list of tools/public/withheld.txt, searched in the videos' text; an invented identifier,
        # in a scratch folder that stands for the repository.
        doi, number = "10.99991/8810432.8810437", "8810432"
        with tempfile.TemporaryDirectory() as d:
            (Path(d) / "videos").mkdir()
            (Path(d) / "videos" / "00-a.json").write_text("{}", encoding="utf-8")
            listed = Path(d) / cv.withheld.LIST
            listed.parent.mkdir(parents=True)
            listed.write_text(cv.withheld.line("doi", doi) + "\n" + cv.withheld.line("number", number) + "\n", encoding="utf-8")
            recorder = Path(d) / "apps/desktop/tutorials/privacy.ts"
            recorder.parent.mkdir(parents=True)
            recorder.write_bytes((cv.ROOT / "apps/desktop/tutorials/privacy.ts").read_bytes())
            saved = (cv.ROOT, cv.tools, cv.check)
            cv.ROOT, cv.tools, cv.check = Path(d), (lambda: ("ffmpeg", "ffprobe")), (lambda *a: [])
            env = unittest.mock.patch.dict(os.environ, {k: v for k, v in os.environ.items() if k != cp.TERMS_ENV}, clear=True)
            env.start()
            try:
                m = cv.Markers()
                m.identity = []
                self.assertEqual(m.kinds(f"see https://doi.org/{doi}"), ["a withheld identifier (a doi)", "a withheld identifier (a number)"])
                self.assertEqual(m.kinds("Proceedings 18810432"), [])
                # (the list, --strict, exit code, what the output must say)
                for content, strict, code, says in ((True, True, None, "2 withheld identifier(s) searched for"),
                                                    (False, False, None, "0 withheld identifier(s) searched for"),
                                                    (False, True, 1, "FAIL no withheld-identifier list"),
                                                    ("# nothing\n", False, 1, "holds no entry")):
                    with self.subTest(content=content, strict=strict):
                        if content is False:
                            listed.unlink(missing_ok=True)
                        elif isinstance(content, str):
                            listed.write_text(content, encoding="utf-8")
                        out = io.StringIO()
                        with contextlib.redirect_stdout(out), contextlib.redirect_stderr(io.StringIO()):
                            got = cv.main([str(Path(d) / "videos")] + (["--strict"] if strict else []))
                        if code is not None:
                            self.assertEqual(got, code, out.getvalue())
                        self.assertIn(says, out.getvalue())
                        self.assertNotIn(number, out.getvalue())
            finally:
                env.stop()
                cv.ROOT, cv.tools, cv.check = saved

    def test_with_strict_every_entry_must_match_a_never_public_file(self):
        # An entry that matches none of the repository's never-public files at HEAD searches for nothing: a strict run
        # fails on it, naming the entry by its place only. An invented identifier, in a scratch repository.
        doi, number = "10.99991/8810432.8810437", "8810432"
        with tempfile.TemporaryDirectory() as d:
            root = Path(d)
            (root / "videos").mkdir()
            (root / "videos" / "00-a.json").write_text("{}", encoding="utf-8")
            listed = root / cv.withheld.LIST
            listed.parent.mkdir(parents=True)
            listed.write_text(cv.withheld.line("doi", doi) + "\n" + cv.withheld.line("number", number) + "\n", encoding="utf-8")
            (root / cv.withheld.ALLOWLIST).write_text("README.md\n", encoding="utf-8")
            (root / "docs").mkdir()
            (root / "docs" / "RECORD.md").write_text(f"https://doi.org/{doi}\n", encoding="utf-8")
            recorder = root / "apps/desktop/tutorials/privacy.ts"
            recorder.parent.mkdir(parents=True)
            recorder.write_bytes((cv.ROOT / "apps/desktop/tutorials/privacy.ts").read_bytes())
            env = {**os.environ, "GIT_AUTHOR_NAME": "t", "GIT_AUTHOR_EMAIL": "t@example.org", "GIT_COMMITTER_NAME": "t",
                   "GIT_COMMITTER_EMAIL": "t@example.org"}
            for args in (["init", "--quiet"], ["add", "--all"], ["commit", "--quiet", "-m", "x"]):
                subprocess.run(["git", "-c", "commit.gpgsign=false", *args], cwd=root, check=True, capture_output=True, env=env)
            saved = (cv.ROOT, cv.tools, cv.check)
            cv.ROOT, cv.tools, cv.check = root, (lambda: ("ffmpeg", "ffprobe")), (lambda *a: [])
            try:
                def run(*flags: str) -> str:
                    out = io.StringIO()
                    with contextlib.redirect_stdout(out), contextlib.redirect_stderr(io.StringIO()):
                        cv.main([str(root / "videos"), *flags])
                    return out.getvalue()
                self.assertNotIn("match no never-public file", run("--strict"))
                listed.write_text(cv.withheld.line("doi", doi) + "\nnumber " + "0" * 64 + "\n", encoding="utf-8")
                said = run("--strict")
                self.assertIn("FAIL 1 entry (number 2 in the list) match no never-public file", said)
                self.assertNotIn(number, said)
                self.assertNotIn("match no never-public file", run())  # without --strict it does not run
            finally:
                cv.ROOT, cv.tools, cv.check = saved

    def test_the_key_like_pattern_is_read_from_the_recorder(self):
        self.assertTrue(cv.keylike().search("x" * 20 + "1" * 20))
        self.assertIsNone(cv.keylike().search("short1"))


if __name__ == "__main__":
    unittest.main()

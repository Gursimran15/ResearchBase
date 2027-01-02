"""The narration checker's comparison (tools/tutorials/chatterbox_voice.py, D-256): what counts as the line said
correctly. The recognisers themselves run only with the narration tools (narrate.py selftest checks them on real
lines); these tests need no model."""

import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "tools" / "tutorials"))
import chatterbox_voice as cv  # noqa: E402


def verdict(said: str, heard: str, literal: str = "") -> cv.Check:
    c = cv.compare(said, heard)
    if literal:
        c.literal = literal
        c.literal_run, c.literal_growth = cv.inserted(said, literal)
    return cv.judge(c, said)


class Comparison(unittest.TestCase):
    def test_the_same_line_in_the_recogniser_s_spelling_passes(self):
        for said, heard in [
            ("Research Base keeps your D O I and bib tech keys.", "ResearchBase keeps your DOI and BibTeX keys."),
            ("Open the licence and its colours.", "Open the license and its colors."),
            ("Versions up to 1 point 0 point 0, release candidate 6.", "Versions up to 1.0.0-rc.6."),
            ("At 127 dot 0 dot 0 dot 1.", "At 127.0.0.1."),
            ("Keep 14 days of backups.", "Keep fourteen days of backups."),
        ]:
            with self.subTest(said=said):
                self.assertEqual(verdict(said, heard).problems, [])

    def test_a_word_skipped_added_repeated_or_heard_as_another_fails(self):
        for said, heard, why in [
            ("Open the paper in the reader.", "Open the paper in reader.", "skipped"),
            ("Open the paper in the reader.", "Open the the paper in the reader.", "repeated"),
            ("Open the paper in the reader now.", "Open the paper in the reader right now.", "skipped or added"),
            ("Shared with me holds what members share.", "Shared with me holds what numbers share.", "other words"),
        ]:
            with self.subTest(heard=heard):
                problems = " ".join(verdict(said, heard).problems)
                self.assertIn(why.split()[0], problems)

    def test_letters_the_line_does_not_have_in_the_literal_transcript_fail(self):
        said = "A reading group is optional. You decide which projects to share."
        good = "a reading group is optional you decide which projects to share"
        twice = "a reading group is optional you decide which prodecide which projects to share"
        self.assertEqual(verdict(said, said, good).problems, [])
        self.assertTrue(any("said twice" in p for p in verdict(said, said, twice).problems))
        # A recogniser's usual misspellings are not a repetition.
        self.assertEqual(verdict(said, said, "a reading grup is optional you decide wich projects to share").problems, [])

    def test_a_rushed_or_stalled_line_fails(self):
        c = cv.compare("one two three four five six", "one two three four five six")
        c.seconds, c.words_per_minute = 0.9, 400.0
        self.assertTrue(any("too fast" in p for p in cv.judge(c, "one two three four five six").problems))
        c = cv.compare("one two three four five six", "one two three four five six")
        c.seconds, c.words_per_minute, c.longest_silence = 6.0, 60.0, 1.5
        problems = " ".join(cv.judge(c, "one two three four five six").problems)
        self.assertIn("too slow", problems)
        self.assertIn("silence", problems)


if __name__ == "__main__":
    unittest.main()

"""Tests of tools/check_site.py, the website's check before publication (review R5-6-12)."""

import tempfile
import unittest
from pathlib import Path

from tools import check_site as cs

GOOD = f"""<!DOCTYPE html>
<html><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="{cs.CSP}">
<link rel="stylesheet" href="style.css"></head>
<body><img src="img/a.png" alt="a"><a href="https://github.com/example/example">elsewhere, to follow</a></body></html>
"""


class Site(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.site = Path(self.tmp.name)
        self.page(GOOD)
        (self.site / "style.css").write_text("body { background: url(img/back.png); }\n", encoding="utf-8")

    def tearDown(self):
        self.tmp.cleanup()

    def page(self, text, name="index.html"):
        (self.site / name).write_text(text, encoding="utf-8")

    def problems(self):
        return cs.check(self.site)

    def test_the_site_as_it_is_passes(self):
        self.assertEqual(cs.check(Path(__file__).resolve().parents[2] / "site"), [])

    def test_a_good_page_passes_with_a_link_to_elsewhere(self):
        self.assertEqual(self.problems(), [])

    def test_each_way_of_loading_from_elsewhere_is_refused(self):
        for bad in ['<link rel="stylesheet" href="https://cdn.example.org/a.css">',
                    "<img src='//cdn.example.org/a.png' alt=''>",
                    '<img srcset="img/a.png 1x, https://cdn.example.org/b.png 2x" alt="">',
                    '<video poster="http://example.org/p.png"></video>',
                    '<style>body { background: url("https://example.org/x.png") }</style>',
                    "<style>@import 'https://example.org/x.css';</style>"]:
            with self.subTest(bad=bad):
                self.page(GOOD.replace("</body>", bad + "</body>"))
                self.assertTrue(self.problems(), bad)

    def test_a_style_sheet_loading_from_elsewhere_is_refused(self):
        (self.site / "style.css").write_text('@import url("https://fonts.example.org/f.css");\n', encoding="utf-8")
        self.assertTrue(any("from elsewhere" in p for p in self.problems()))

    def test_scripts_handlers_and_inline_styles_are_refused(self):
        for bad in ["<script>1</script>", '<img src="img/a.png" alt="" onerror="x()">', '<p style="color:red">x</p>']:
            with self.subTest(bad=bad):
                self.page(GOOD.replace("</body>", bad + "</body>"))
                self.assertTrue(self.problems(), bad)

    def test_a_missing_or_wider_policy_is_refused(self):
        self.page(GOOD.replace(cs.CSP, "default-src *"))
        self.assertTrue(any("Content-Security-Policy" in p for p in self.problems()))
        self.page(GOOD.replace(f'<meta http-equiv="Content-Security-Policy" content="{cs.CSP}">', ""))
        self.assertTrue(any("found none" in p for p in self.problems()))


if __name__ == "__main__":
    unittest.main()

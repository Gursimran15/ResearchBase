"""Tests of tools/check_site.py, the website's check before publication (review R5-6-12)."""

import tempfile
import unittest
from pathlib import Path

from tools import check_site as cs

GOOD = f"""<!DOCTYPE html>
<html><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="{cs.CSP}">
<link rel="stylesheet" href="style.css"><script src="site.js" defer></script></head>
<body><img src="img/a.png" alt="a"><video controls preload="none" poster="media/a.jpg"><source src="{cs.RELEASES}v1.0.0-rc.6/tutorial-walkthrough.mp4" type="video/mp4"><track kind="captions" src="media/a.vtt"></video><a href="https://github.com/example/example">elsewhere, to follow</a></body></html>
"""


class Site(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.site = Path(self.tmp.name)
        self.page(GOOD)
        (self.site / "style.css").write_text("body { background: url(img/back.png); }\n", encoding="utf-8")
        (self.site / "site.js").write_text("// fetch( in a comment is not code\ndocument.body.dataset.js = '1';\n", encoding="utf-8")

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
                    '<video><source src="https://example.org/v.mp4"></video>',
                    '<video src="https://github.com/someone/else/releases/download/v1/a.mp4"></video>',
                    '<video><track src="https://example.org/c.vtt"></video>',
                    '<script src="https://cdn.example.org/a.js"></script>',
                    '<img src="https://github.com/Gursimran15/ResearchBase/releases/download/v1/a.png" alt="">',
                    '<style>body { background: url("https://example.org/x.png") }</style>',
                    "<style>@import 'https://example.org/x.css';</style>"]:
            with self.subTest(bad=bad):
                self.page(GOOD.replace("</body>", bad + "</body>"))
                self.assertTrue(self.problems(), bad)

    def test_a_style_sheet_loading_from_elsewhere_is_refused(self):
        (self.site / "style.css").write_text('@import url("https://fonts.example.org/f.css");\n', encoding="utf-8")
        self.assertTrue(any("from elsewhere" in p for p in self.problems()))

    def test_scripts_handlers_and_inline_styles_are_refused(self):
        for bad in ["<script>1</script>", '<script src="a.js">1</script>', '<base href="https://example.org/">',
                    '<img src="img/a.png" alt="" onerror="x()">', '<p style="color:red">x</p>']:
            with self.subTest(bad=bad):
                self.page(GOOD.replace("</body>", bad + "</body>"))
                self.assertTrue(self.problems(), bad)

    def test_a_script_that_connects_or_writes_html_is_refused(self):
        for bad in ["fetch('/x')", "new XMLHttpRequest()", "navigator.sendBeacon('/x')", "el.innerHTML = q",
                    "eval(q)", "new Function('x')", "import('./m.js')", "document.write(q)", "new WebSocket(u)"]:
            with self.subTest(bad=bad):
                (self.site / "site.js").write_text(f"const q = 1;\n{bad};\n", encoding="utf-8")
                self.assertTrue(any("site.js:2" in p for p in self.problems()), bad)

    def test_navigation_and_code_after_a_url_are_refused_comments_are_not(self):
        for bad in ["window.open(u)", "location = u", "location.href = u", "location.assign(u)", "location.replace(u)",
                    "const u = 'https://example.org/'; fetch(u)"]:
            with self.subTest(bad=bad):
                (self.site / "site.js").write_text(f"const q = 1;\n{bad};\n", encoding="utf-8")
                self.assertTrue(any("site.js:2" in p for p in self.problems()), bad)
        (self.site / "site.js").write_text("// fetch() is never used here\nconst q = location.search === u;\n", encoding="utf-8")
        self.assertEqual(self.problems(), [])

    def test_the_search_index_must_be_data(self):
        docs = self.site / "docs"
        docs.mkdir(exist_ok=True)
        (docs / "search-index.js").write_text('// index\nglobalThis.RB_SEARCH = [{"x": "fetch(u); location = v"}];\n', encoding="utf-8")
        self.assertEqual(self.problems(), [])
        for bad in ['// index\nglobalThis.RB_SEARCH = [1];\nfetch(u);\n', '// index\nglobalThis.RB_SEARCH = [1, fetch(u)];\n', "fetch(u);\n"]:
            with self.subTest(bad=bad):
                (docs / "search-index.js").write_text(bad, encoding="utf-8")
                self.assertTrue(any("search-index.js" in p for p in self.problems()), bad)

    def test_a_missing_or_wider_policy_is_refused(self):
        self.page(GOOD.replace(cs.CSP, "default-src *"))
        self.assertTrue(any("Content-Security-Policy" in p for p in self.problems()))
        self.page(GOOD.replace(f'<meta http-equiv="Content-Security-Policy" content="{cs.CSP}">', ""))
        self.assertTrue(any("found none" in p for p in self.problems()))


if __name__ == "__main__":
    unittest.main()

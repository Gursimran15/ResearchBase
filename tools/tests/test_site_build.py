"""The website in site/ is what tools/site/build.mjs makes from the repository's guides (ADR 0066, REQ-UX-14): a guide
changed without the site being built again, or a page of site/ edited by hand, fails here. Needs Node and the
repository's packages (`npm ci`); skipped without them."""

import shutil
import subprocess
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]


@unittest.skipUnless(shutil.which("node") and (ROOT / "node_modules" / "marked").is_dir(), "needs Node and npm ci")
class SiteBuild(unittest.TestCase):
    def test_site_is_what_the_build_makes(self):
        r = subprocess.run(["node", "tools/site/build.mjs", "--check"], cwd=ROOT, capture_output=True, text=True, encoding="utf-8")
        self.assertEqual(r.returncode, 0, r.stdout + r.stderr)

    def test_the_builds_own_tests_pass(self):
        r = subprocess.run(["node", "--test", "tools/site/"], cwd=ROOT, capture_output=True, text=True, encoding="utf-8")
        self.assertEqual(r.returncode, 0, r.stdout[-3000:] + r.stderr[-2000:])


if __name__ == "__main__":
    unittest.main()

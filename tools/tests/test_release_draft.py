"""Tests of tools/release_draft.py, the draft job of the release workflow (review R5-6-06)."""

import hashlib
import io
import tempfile
import unittest
from contextlib import redirect_stderr, redirect_stdout
from pathlib import Path

from tools import release_draft as rd

V = "1.0.0-rc.4"
CHANGELOG = f"""# Changelog

## {V}

The notes of this version.

### Part

- a line

## 1.0.0-rc.40

Not this one.

## 1.0.0-rc.3 (not published)

Nor this.
"""


class Draft(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.root = Path(self.tmp.name)
        self.art = self.root / "artifacts"
        names = sorted(rd.expected(V))
        # As the jobs leave them: Windows (with the server), Linux, two Macs; one sums file each.
        self.jobs = {
            "researchbase-Windows-X64": [n for n in names if "-windows-" in n or n.startswith("server")],
            "researchbase-Linux-X64": [n for n in names if "-linux-" in n],
            "researchbase-macOS-ARM64": [n for n in names if "-mac-arm64" in n],
            "researchbase-macOS-X64": [n for n in names if "-mac-x64" in n],
        }
        for job, files in self.jobs.items():
            self.job(job, files)
        (self.root / "CHANGELOG.md").write_text(CHANGELOG, encoding="utf-8")

    def tearDown(self):
        self.tmp.cleanup()

    def job(self, job, files, star=False):
        folder = self.art / job / "installer"
        folder.mkdir(parents=True, exist_ok=True)
        lines = []
        for n in files:
            (folder / n).write_bytes(f"{job} {n}".encode())
            lines.append(f"{hashlib.sha256((folder / n).read_bytes()).hexdigest()} {'*' if star else ' '}{n}\n")
        (folder / "SHA256SUMS.txt").write_text("".join(lines), encoding="utf-8")

    def run_draft(self, tag=f"v{V}"):
        err, out = io.StringIO(), io.StringIO()
        with redirect_stderr(err), redirect_stdout(out):
            code = rd.main(["--tag", tag, "--artifacts", str(self.art), "--out", str(self.root / "release"),
                            "--notes", str(self.root / "notes.md"), "--changelog", str(self.root / "CHANGELOG.md")])
        return code, err.getvalue()

    def test_all_present_gives_ten_files_their_sums_and_the_notes(self):
        code, err = self.run_draft()
        self.assertEqual(code, 0, err)
        release = self.root / "release"
        self.assertEqual(sorted(p.name for p in release.iterdir()), sorted(rd.expected(V) | {"SHA256SUMS.txt"}))
        sums = rd.read_sums(release / "SHA256SUMS.txt")
        self.assertEqual(len(sums), 10)
        for digest, name in sums:
            self.assertEqual(rd.sha256(release / name), digest)
        notes = (self.root / "notes.md").read_text(encoding="utf-8")
        self.assertIn("The notes of this version.", notes)
        self.assertIn("- a line", notes)
        self.assertNotIn("Not this one.", notes)
        self.assertIn("Nothing here is signed", notes)

    def test_a_missing_file_fails_and_names_it(self):
        self.job("researchbase-Linux-X64", [f"ResearchBase-{V}-linux-amd64.deb"])
        (self.art / "researchbase-Linux-X64" / "installer" / f"ResearchBase-{V}-linux-x86_64.AppImage").unlink()
        code, err = self.run_draft()
        self.assertEqual(code, 1)
        self.assertIn(f"missing: ResearchBase-{V}-linux-x86_64.AppImage", err)

    def test_a_file_of_another_name_fails(self):
        self.job("researchbase-extra", ["notes.txt"])
        code, err = self.run_draft()
        self.assertEqual(code, 1)
        self.assertIn("not expected: notes.txt", err)

    def test_two_jobs_making_one_name_fail(self):
        self.job("researchbase-again", ["server.mjs"])
        code, err = self.run_draft()
        self.assertEqual(code, 1)
        self.assertIn("two systems made a file named server.mjs", err)

    def test_a_changed_byte_fails_before_anything_is_released(self):
        f = self.art / "researchbase-macOS-X64" / "installer" / f"ResearchBase-{V}-mac-x64.dmg"
        f.write_bytes(f.read_bytes() + b"!")
        code, err = self.run_draft()
        self.assertEqual(code, 1)
        self.assertIn("does not have the digest listed", err)

    def test_a_sums_line_with_the_binary_marker_is_read(self):
        self.job("researchbase-Linux-X64", self.jobs["researchbase-Linux-X64"], star=True)
        code, err = self.run_draft()
        self.assertEqual(code, 0, err)

    def test_a_tag_other_than_the_files_version_fails(self):
        code, err = self.run_draft(tag="v1.0.0-rc.5")
        self.assertEqual(code, 1)
        self.assertIn("missing: ResearchBase-1.0.0-rc.5-", err)
        self.assertIn(f"not expected: ResearchBase-{V}-", err)

    def test_not_a_version_tag_fails(self):
        code, err = self.run_draft(tag="release-4")
        self.assertEqual(code, 1)
        self.assertIn("not a version tag", err)

    def test_a_name_with_a_folder_in_the_sums_fails(self):
        folder = self.art / "researchbase-Windows-X64" / "installer"
        with (folder / "SHA256SUMS.txt").open("a", encoding="utf-8") as f:
            f.write(f"{'0' * 64}  ../outside.txt\n")
        code, err = self.run_draft()
        self.assertEqual(code, 1)
        self.assertIn("is not a file of that folder", err)

    def test_notes_with_and_without_a_suffix_and_never_a_longer_version(self):
        log = self.root / "CHANGELOG.md"
        self.assertIn("The notes of this version.", rd.notes(log, V))
        log.write_text(CHANGELOG.replace(f"## {V}\n", f"## {V} (in development)\n"), encoding="utf-8")
        self.assertIn("The notes of this version.", rd.notes(log, V))
        self.assertIn("Not this one.", rd.notes(log, "1.0.0-rc.40"))
        with self.assertRaisesRegex(rd.DraftError, "no section ## 1.0.0-rc.9"):
            rd.notes(log, "1.0.0-rc.9")


if __name__ == "__main__":
    unittest.main()

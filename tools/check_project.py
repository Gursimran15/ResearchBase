"""Deterministic project checks for the native Claude Code workflow (D-45).

Replaces `automation/orchestrator.py context-audit` and `privacy-audit`, which belong to the suspended
orchestrator. It is a plain checker, not an orchestrator: it calls no model, starts no agent and reads only Git
metadata and files inside the repository, and one file outside it if the owner names it: the private term list, by an
absolute path in the environment variable RB_PRIVATE_TERMS_FILE (D-145). It changes nothing, except that `--update-baseline` adds new IDs to the
requirement baseline (never removes or weakens an entry).

    python tools/check_project.py                   all checks
    python tools/check_project.py --base <ref>      bookkeeping and row-change warnings against <ref> (default HEAD)
    python tools/check_project.py --only privacy    one or more named checks
    python tools/check_project.py --update-baseline add new requirement and test IDs to tools/requirement_baseline.tsv

Exit code 0 when every check passes, 1 when one fails, 2 on a usage error. Warnings never fail a run.
Messages name files, lines and IDs. They never contain private text, and never the name of a private file or of a
file whose name contains a private term.
"""
from __future__ import annotations

import argparse
import fnmatch
import hashlib
import os
import re
import subprocess
import sys
from dataclasses import dataclass, field
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent

REQUIRED_DOCS = [
    "README.md", "AGENTS.md", "CLAUDE.md", ".claude/agents/fable-reviewer.md",
    "docs/PROJECT_CONTEXT.md", "docs/PRODUCT.md", "docs/REQUIREMENTS.md", "docs/ARCHITECTURE.md",
    "docs/ROADMAP.md", "docs/DATA_MODEL.md", "docs/READING_MODE.md", "docs/AI_DESIGN.md", "docs/GRAPH_DESIGN.md",
    "docs/ZOTERO.md", "docs/SYNC_PROTOCOL.md", "docs/SECURITY.md", "docs/HOSTING.md", "docs/UX.md",
    "docs/DEVELOPMENT.md", "docs/TEST_PLAN.md", "docs/REVIEW_PROTOCOL.md", "docs/TRACEABILITY.md",
    "docs/DECISIONS.md", "docs/PROGRESS.md", "docs/BACKLOG.md", "docs/KNOWN_ISSUES.md", "docs/HANDOFF.md",
    "docs/CHANGELOG.md", "docs/CONTEXT_COVERAGE.md", "docs/AUTONOMOUS_DEVELOPMENT.md", "docs/RUN2_MASTER_PLAN.md",
]
MIN_DOC_BYTES = 200

# Requirements, tests and register IDs.
REQ = re.compile(r"\b(?:REQ|READ|DEV)-[A-Z]{2,5}-\d{2,3}\b")
TC = re.compile(r"\bTC-[A-Z]{2,5}-\d{2,3}\b")
CLASSES = {"U", "P", "O", "A"}
TRACE_STATUSES = {"planned", "implemented", "verified", "open"}
REGISTERS = {  # prefix -> (document that defines it, pattern of a defining table row)
    "D": ("docs/DECISIONS.md", r"^\|\s*(D-\d{2,3})\s*\|"),
    "Q": ("docs/DECISIONS.md", r"^\|\s*(Q-\d{2,3})\s*\|"),
    "K": ("docs/KNOWN_ISSUES.md", r"^\|\s*(K-\d{2,3})\s*\|"),
    "B": ("docs/BACKLOG.md", r"^\|\s*(B-\d{2,3})\s*\|"),
}
# Historical records keep their own finding IDs and are never rewritten.
HISTORICAL = ("docs/reviews/", "docs/evidence/", "docs/phase-0/", "automation/")
BASELINE = "tools/requirement_baseline.tsv"

# Bookkeeping: what must be updated when anything else changes.
MUST_UPDATE = ["docs/PROGRESS.md", "docs/HANDOFF.md", "docs/TRACEABILITY.md"]
BOOKKEEPING = set(MUST_UPDATE) | {"docs/CHANGELOG.md", "docs/KNOWN_ISSUES.md", "docs/BACKLOG.md"}

# Workflow: instructions retired by D-44 and D-45 must not come back into the active instruction files.
ACTIVE_INSTRUCTIONS = ["AGENTS.md", "CLAUDE.md", "docs/HANDOFF.md", "docs/DEVELOPMENT.md"]
RETIRED = [
    (re.compile(r"orchestrator\.py\s+(?:context-audit|privacy-audit|self-test|dry-run|doctor|status|plan|review"
                r"|auto|resume|smoke|report|pause)\b"), "runs a command of the suspended orchestrator"),
    (re.compile(r"\bAstra\s+reviews\b", re.I), "names Astra as the active reviewer"),
    (re.compile(r"paths allowed for it in `?automation/phases\.json", re.I), "limits work to the phases.json allowlist"),
]
RETIRED_IN_PROTOCOL = [
    (re.compile(r"one provider is rejected|different providers? (?:is|are) required", re.I),
     "requires different providers for implementation and review"),
]
REVIEWER_FILE = ".claude/agents/fable-reviewer.md"
REVIEWER_MODEL = "claude-fable-5-2"
REVIEWER_EFFORT = "high"
REVIEWER_TOOLS = {"Read", "Grep", "Glob"}

# Private material.
PRIVATE_DIR = "references/private/"
TERMS_FILE = "private_terms.txt"
# The owner's term list may live outside the repository, named by its absolute path in this variable (D-145). The
# path is never printed, logged or written to a tracked file: messages say only this label.
TERMS_ENV = "RB_PRIVATE_TERMS_FILE"
EXTERNAL_TERMS = f"the term list named by {TERMS_ENV}"
PUBLIC_PASSAGES = "automation/public_passages.txt"  # reviewed list of public passages; read only, never changed
WINDOW = 12
MAX_SCAN = 50_000_000
FORBIDDEN = ["references/private/**", ".env", ".env.*", "**/.env", "**/.env.*", "*.sqlite", "*.sqlite3", "*.db",
             "*.pem", "*.pfx", "*.p12", "*id_rsa*", "*id_ed25519*", "*auth.json", "*.credentials.json",
             "automation/runtime/**", "automation/logs/**"]
ALLOWED_EXCEPTIONS = ["*.env.example"]
# Synthetic credentials for adapter tests (OIDC, Microsoft Graph) live only in folders with this name. There, the
# credential patterns and the credential file names are allowed; private terms and copies are still checked.
SYNTHETIC_CREDENTIALS = ["*/fixtures/synthetic-credentials/*", "fixtures/synthetic-credentials/*"]
CREDENTIAL_NAMES = ["*.pem", "*.pfx", "*.p12", "*auth.json", "*.credentials.json"]
OPAQUE = (".pdf", ".zip", ".7z", ".rar", ".gz", ".tar", ".docx", ".xlsx", ".pptx", ".odt")
OPAQUE_OK = ["examples/**", "tests/fixtures/**", "*/tests/fixtures/**", "*/fixtures/**"]
SECRET_PATTERNS = [
    re.compile(r"-----BEGIN [A-Z ]*PRIVATE KEY-----"),
    re.compile(r"\bsk-[A-Za-z0-9_-]{16,}"),
    re.compile(r"\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}"),
    re.compile(r"\bgithub_pat_[A-Za-z0-9_]{20,}"),
    re.compile(r"\bAKIA[0-9A-Z]{16}\b"),
    re.compile(r"\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{5,}"),
    re.compile(r"(?i)\bbearer\s+[A-Za-z0-9._~+/-]{16,}=*"),
]
_WORD = re.compile(r"[^\W_]+")
HIDDEN = "[a file whose name is withheld]"


@dataclass
class Result:
    name: str
    problems: list[str] = field(default_factory=list)
    warnings: list[str] = field(default_factory=list)
    detail: str = ""

    @property
    def passed(self) -> bool:
        return not self.problems


# ---------------------------------------------------------------- helpers

def git(root: Path, *args: str) -> str | None:
    """Output of a Git command, or None when Git is missing or the command fails."""
    try:
        res = subprocess.run(["git", *args], cwd=root, capture_output=True)
    except FileNotFoundError:
        return None
    return res.stdout.decode("utf-8", "replace") if res.returncode == 0 else None


def visible_files(root: Path) -> list[str]:
    """Tracked files plus untracked files that are not ignored: everything that could be committed."""
    out = git(root, "-c", "core.quotepath=off", "ls-files", "-z", "--cached", "--others", "--exclude-standard")
    if out is None:
        raise SystemExit("check_project: this directory is not a Git repository or Git is not installed")
    return sorted({p for p in out.split("\0") if p and (root / p).is_file()})


def decode(blob: bytes) -> tuple[str, bool]:
    """Text of a file and whether it was valid UTF-8 (UTF-16 with a byte-order mark is decoded but reported)."""
    if blob.startswith((b"\xff\xfe", b"\xfe\xff")):
        return blob.decode("utf-16", "replace"), False
    try:
        return blob.decode("utf-8-sig"), True
    except UnicodeDecodeError:
        return blob.decode("utf-8", "replace"), False


def read(root: Path, name: str) -> str:
    path = root / name
    return decode(path.read_bytes())[0] if path.is_file() else ""


def table_rows(text: str) -> list[list[str]]:
    rows = []
    for line in text.splitlines():
        if line.startswith("|") and not re.match(r"^\|[\s:|-]+\|$", line):
            rows.append([c.strip() for c in line.strip().strip("|").split("|")])
    return rows


def main_table(text: str) -> str:
    """TRACEABILITY.md's main table precedes its first second-level heading; later tables describe other things."""
    return re.split(r"^## ", text, maxsplit=1, flags=re.M)[0]


def expand(text: str) -> set[str]:
    """IDs in a cell; 'REQ-LIB-01..04' expands to the whole range."""
    found = set(REQ.findall(text))
    for stem, first, last in re.findall(r"\b((?:REQ|READ|DEV)-[A-Z]{2,5}-)(\d{2})\.\.(\d{2})\b", text):
        found |= {f"{stem}{n:02d}" for n in range(int(first), int(last) + 1)}
    return found


def requirements(text: str) -> tuple[dict[str, list[str]], list[str]]:
    reqs: dict[str, list[str]] = {}
    duplicates = []
    for row in table_rows(text):
        if row and REQ.fullmatch(row[0]):
            if row[0] in reqs:
                duplicates.append(row[0])
            reqs[row[0]] = row
    return reqs, duplicates


def test_rows(text: str) -> dict[str, list[str]]:
    return {r[0]: r for r in table_rows(text) if r and TC.fullmatch(r[0])}


def matches(path: str, patterns) -> bool:
    for pattern in patterns:
        if pattern.endswith("/**") and "*" not in pattern[:-3]:
            if path.startswith(pattern[:-2]):
                return True
        elif fnmatch.fnmatchcase(path, pattern):
            return True
    return False


def exists_exactly(base: Path, relative: str) -> bool:
    """Like Path.exists(), but each part must match the name on disk exactly, as on GitHub and Linux."""
    current = base
    for part in Path(relative).parts:
        if part in ("", "."):
            continue
        if part == "..":
            current = current.parent
            continue
        try:
            names = os.listdir(current)
        except OSError:
            return False
        if part not in names:
            return False
        current = current / part
    return current.exists()


# ---------------------------------------------------------------- requirement baseline

Baseline = tuple[dict[str, tuple[str, str, set[str], str]], set[str]]


def text_hash(row: list[str]) -> str:
    """Short hash of a requirement's wording, whitespace-normalised, so a rewording is noticed after a commit."""
    return hashlib.sha256(" ".join(row[1].split()).encode("utf-8")).hexdigest()[:12]


def parse_baseline(text: str) -> Baseline:
    reqs: dict[str, tuple[str, str, set[str], str]] = {}
    tests: set[str] = set()
    for line in text.splitlines():
        if not line.strip() or line.startswith("#"):
            continue
        cells = line.split("\t")
        if cells[0] == "test" and len(cells) >= 2:
            tests.add(cells[1])
        elif cells[0] == "req" and len(cells) >= 5:
            reqs[cells[1]] = (cells[2], cells[3], {t for t in cells[4].split(",") if t}, cells[5] if len(cells) > 5 else "")
    return reqs, tests


def load_baseline(root: Path) -> Baseline | None:
    path = root / BASELINE
    if not path.is_file():
        return None
    return parse_baseline(decode(path.read_bytes())[0])


def update_baseline(root: Path, out=None) -> int:
    """Add new requirement and test IDs, and new planned tests of known requirements. Never remove or weaken."""
    out = out or sys.stdout
    current, _ = requirements(read(root, "docs/REQUIREMENTS.md"))
    tests = set(test_rows(read(root, "docs/TEST_PLAN.md")))
    old = load_baseline(root) or ({}, set())
    reqs, known_tests = dict(old[0]), set(old[1])
    added = []
    for rid, row in current.items():
        if len(row) != 6:
            continue
        planned = set(TC.findall(row[5]))
        if rid not in reqs:
            reqs[rid] = (row[2], row[4], planned, text_hash(row))
            added.append(rid)
        else:
            kind, milestone, before, digest = reqs[rid]
            # A missing hash is filled in; an existing one is never replaced (a rewording stays visible).
            reqs[rid] = (kind, milestone, before | planned, digest or text_hash(row))
            if planned - before:
                added.append(f"{rid} (+{', '.join(sorted(planned - before))})")
    new_tests = sorted(tests - known_tests)
    known_tests |= tests
    lines = ["# Requirement baseline for tools/check_project.py (D-45). One line per requirement or planned test.",
             "# A requirement here may not disappear, lose a listed test, drop from class U, become class O or move",
             "# to milestone '-'. --update-baseline only adds. Weakening needs an owner decision and a hand edit",
             "# of this file, which the next independent review must be told about. The last column is a short hash",
             "# of the requirement's wording; a rewording warns until the hash is updated by hand with a reason.",
             "# req<TAB>ID<TAB>class<TAB>milestone<TAB>tests<TAB>hash    test<TAB>ID"]
    lines += [f"req\t{rid}\t{k}\t{m}\t{','.join(sorted(t))}\t{h}" for rid, (k, m, t, h) in sorted(reqs.items())]
    lines += [f"test\t{t}" for t in sorted(known_tests)]
    (root / BASELINE).parent.mkdir(parents=True, exist_ok=True)
    (root / BASELINE).write_text("\n".join(lines) + "\n", encoding="utf-8", newline="\n")
    print(f"{BASELINE}: {len(reqs)} requirements, {len(known_tests)} tests; added "
          f"{', '.join(added + new_tests) or 'nothing'}", file=out)
    return 0


# ---------------------------------------------------------------- checks

def check_docs(root: Path, base: str) -> Result:
    res = Result("required_docs")
    for name in REQUIRED_DOCS:
        path = root / name
        if not path.is_file():
            res.problems.append(f"{name}: missing")
        elif path.stat().st_size < MIN_DOC_BYTES:
            res.problems.append(f"{name}: only {path.stat().st_size} bytes")
    res.detail = f"{len(REQUIRED_DOCS)} documents present"
    return res


def check_traceability(root: Path, base: str) -> Result:
    """Every requirement is defined once and has a class, specification, milestone, planned test, trace and source."""
    res = Result("traceability")
    docs = {k: read(root, f"docs/{k}.md") for k in ("REQUIREMENTS", "CONTEXT_COVERAGE", "TRACEABILITY", "TEST_PLAN")}
    for key, text in docs.items():
        if not text:
            res.problems.append(f"docs/{key}.md: missing or empty")
    if res.problems:
        return res
    reqs, duplicates = requirements(docs["REQUIREMENTS"])
    res.problems += [f"{rid}: defined twice" for rid in duplicates]
    if not reqs:
        res.problems.append("no requirements found in docs/REQUIREMENTS.md")
        return res
    tests = set(test_rows(docs["TEST_PLAN"]))
    for rid, row in reqs.items():
        if len(row) != 6:
            res.problems.append(f"{rid}: expected 6 columns, found {len(row)}")
            continue
        _, _, kind, spec, phase, checks = row
        if kind not in CLASSES:
            res.problems.append(f"{rid}: unknown class {kind!r}")
        for name in re.split(r",\s*", spec):
            if not (root / "docs" / f"{name}.md").is_file():
                res.problems.append(f"{rid}: specification {name} does not exist")
        if phase != "B" and not (phase.isdigit() and int(phase) <= 10) and (kind, phase) != ("O", "-"):
            res.problems.append(f"{rid}: unknown milestone {phase!r}")
        planned = TC.findall(checks)
        if not planned:
            res.problems.append(f"{rid}: no planned verification")
        res.problems += [f"{rid}: {t} is not in TEST_PLAN.md" for t in planned if t not in tests]
    traced = {r[0] for r in table_rows(main_table(docs["TRACEABILITY"])) if r and REQ.fullmatch(r[0])}
    res.problems += [f"{rid}: missing from TRACEABILITY.md" for rid in sorted(set(reqs) - traced)]
    res.problems += [f"{rid}: traced but not defined" for rid in sorted(traced - set(reqs))]

    mapped: set[str] = set()
    ranges, pages = [], set()
    for row in table_rows(docs["CONTEXT_COVERAGE"]):
        if row and re.fullmatch(r"[CPX]-\d{2}", row[0]) and len(row) >= 4:
            ids = expand(row[3])
            mapped |= ids
            res.problems += [f"{row[0]}: refers to undefined {i}" for i in sorted(ids - set(reqs))]
            if not ids and not row[3].lower().startswith("none:"):
                res.problems.append(f"{row[0]}: maps to nothing and gives no reason")
            span = re.fullmatch(r"(\d+)-(\d+)", row[1])
            if row[0][0] == "C" and span:
                ranges.append((int(span[1]), int(span[2]), row[0]))
            if row[0][0] == "P":
                for a, b in re.findall(r"(\d+)(?:-(\d+))?", row[1]):
                    pages |= set(range(int(a), int(b or a) + 1))
    res.problems += [f"{rid}: has no source in CONTEXT_COVERAGE.md" for rid in sorted(set(reqs) - mapped)]
    expected = 1
    for first, last, key in sorted(ranges):
        if first != expected:
            res.problems.append(f"{key}: conversation lines {expected}-{first - 1} are unmapped or overlap")
        expected = last + 1
    missing_pages = set(range(1, 12)) - pages
    if missing_pages:
        res.problems.append(f"paper pages not mapped: {sorted(missing_pages)}")
    res.detail = (f"{len(reqs)} requirements, {len(tests)} planned tests, {len(ranges)} conversation ranges; "
                  "the length of the private conversation is not compared (its source is not read)")
    return res


def check_acceptance(root: Path, base: str) -> Result:
    """Every planned test serves a requirement, and the traceability status matches the evidence it names."""
    res = Result("acceptance_coverage")
    reqs, _ = requirements(read(root, "docs/REQUIREMENTS.md"))
    tests = set(test_rows(read(root, "docs/TEST_PLAN.md")))
    used = {t for row in reqs.values() for t in TC.findall(row[-1])}
    res.warnings += [f"{t}: planned in TEST_PLAN.md but no requirement names it" for t in sorted(tests - used)]
    rows = [r for r in table_rows(main_table(read(root, "docs/TRACEABILITY.md"))) if r and REQ.fullmatch(r[0])]
    counts: dict[str, int] = {}
    for row in rows:
        rid = row[0]
        if len(row) < 5:
            res.problems.append(f"{rid}: TRACEABILITY.md row has {len(row)} columns, expected 5")
            continue
        milestone, implementation, tested, status = row[1], row[2], row[3], row[4]
        plain = status.strip("* ").lower()
        word = "not scheduled" if plain.startswith("not scheduled") else (plain.split() or [""])[0]
        counts[word] = counts.get(word, 0) + 1
        if word == "not scheduled":
            if milestone != "-":
                res.problems.append(f"{rid}: 'not scheduled' but milestone {milestone!r}")
        elif word not in TRACE_STATUSES:
            res.problems.append(f"{rid}: unknown status {status!r}")
        if rid in reqs and len(reqs[rid]) == 6 and milestone != reqs[rid][4]:
            res.problems.append(f"{rid}: milestone {milestone!r} in TRACEABILITY.md, {reqs[rid][4]!r} in REQUIREMENTS.md")
        bare = implementation.strip() in {"", "-"} or implementation.strip().startswith("- (")
        if word in {"implemented", "verified"} and (bare or tested.strip() in {"", "-"}):
            res.problems.append(f"{rid}: status {word} without named implementation and tests")
        if word == "verified" and not re.search(r"reviews/[\w.-]+\.md", " ".join(row)):
            res.problems.append(f"{rid}: status verified without a link to the approving review in docs/reviews/")
    res.detail = ", ".join(f"{n} {k}" for k, n in sorted(counts.items())) or "no traced requirements"
    return res


def check_preservation(root: Path, base: str) -> Result:
    """Against the tracked baseline: nothing is lost or weakened. Against the base revision: changes are reported."""
    res = Result("requirement_preservation")
    new, _ = requirements(read(root, "docs/REQUIREMENTS.md"))
    new_tests = test_rows(read(root, "docs/TEST_PLAN.md"))
    baseline = load_baseline(root)
    if baseline is None:
        res.problems.append(f"{BASELINE}: missing; create it with --update-baseline")
    else:
        breqs, btests = baseline
        for rid, (kind, milestone, planned, digest) in sorted(breqs.items()):
            row = new.get(rid)
            if row is None:
                res.problems.append(f"{rid}: in the baseline but no longer defined")
                continue
            if len(row) != 6:
                continue
            lost = planned - set(TC.findall(row[5]))
            if lost:
                res.problems.append(f"{rid}: lost planned verification {', '.join(sorted(lost))}")
            if kind == "U" and row[2] != "U":
                res.problems.append(f"{rid}: class U (stated by the user) changed to {row[2]!r}")
            elif kind != "O" and row[2] == "O":
                res.problems.append(f"{rid}: class {kind!r} changed to optional")
            if milestone != "-" and row[4] == "-":
                res.problems.append(f"{rid}: milestone {milestone!r} changed to unscheduled")
            elif milestone != row[4]:
                res.warnings.append(f"{rid}: milestone {milestone!r} in the baseline, {row[4]!r} now")
            if digest and digest != text_hash(row):
                res.warnings.append(f"{rid}: wording differs from the baseline; record the reason in DECISIONS.md")
        res.problems += [f"{t}: planned test in the baseline but not in TEST_PLAN.md" for t in sorted(btests - set(new_tests))]
        unknown = sorted(set(new) - set(breqs)) + sorted(set(new_tests) - btests)
        if unknown:
            res.warnings.append(f"not yet in the baseline: {', '.join(unknown)}; run --update-baseline")
        old_baseline = git(root, "show", f"{base}:{BASELINE}")
        if old_baseline is not None:
            oreqs, otests = parse_baseline(old_baseline)
            lost = sorted(set(oreqs) - set(breqs)) + sorted(otests - btests)
            if lost:
                res.problems.append(f"{BASELINE}: lost entries since {base}: {', '.join(lost)}")
    old_reqs_text = git(root, "show", f"{base}:docs/REQUIREMENTS.md")
    old_tests_text = git(root, "show", f"{base}:docs/TEST_PLAN.md")
    if old_reqs_text is not None:
        old, _ = requirements(old_reqs_text)
        res.warnings += [f"{rid}: requirement row changed since {base}; record the reason in DECISIONS.md"
                         for rid in sorted(old) if rid in new and old[rid] != new[rid]]
    if old_tests_text is not None:
        old_t = test_rows(old_tests_text)
        res.warnings += [f"{t}: planned test row changed since {base}" for t in sorted(old_t)
                         if t in new_tests and old_t[t] != new_tests[t]]
    res.detail = (f"{len(new)} requirements and {len(new_tests)} planned tests; baseline "
                  + (f"{len(baseline[0])} requirements, {len(baseline[1])} tests" if baseline else "missing"))
    return res


LINK = re.compile(r"(?<!!)\[[^\]]*\]\(([^)\s]+)(?:\s+\"[^\"]*\")?\)")


REPLACEMENTS_DIR = "tools/public/replacements/"


def check_consistency(root: Path, base: str) -> Result:
    """Relative links resolve with exact case, every cited D, Q, K and B ID is defined, Markdown is UTF-8."""
    res = Result("documentation_consistency")
    files = [f for f in visible_files(root) if f.endswith(".md") and "/node_modules/" not in f]
    defined: dict[str, set[str]] = {}
    for prefix, (doc, pattern) in REGISTERS.items():
        defined[prefix] = set(re.findall(pattern, read(root, doc), re.M))
    links = 0
    for name in files:
        text, utf8 = decode((root / name).read_bytes())
        if not utf8:
            res.problems.append(f"{name}: not valid UTF-8; save it as UTF-8")
        in_code = False
        for number, line in enumerate(text.splitlines(), 1):
            if line.lstrip().startswith("```"):
                in_code = not in_code
            if in_code:
                continue
            for target in LINK.findall(line):
                if re.match(r"^[a-z][a-z0-9+.-]*:", target, re.I) or target.startswith("#"):
                    continue
                path = target.split("#", 1)[0]
                links += 1
                # A public replacement's links are read from where it is published (tools/public/make_snapshot.py).
                where = name[len(REPLACEMENTS_DIR):] if name.startswith(REPLACEMENTS_DIR) else name
                if not exists_exactly((root / where).parent, path):
                    res.problems.append(f"{name}:{number}: link target {path} does not exist (names are case-sensitive)")
            if name.startswith(HISTORICAL):
                continue
            for prefix, ids in defined.items():
                for ref in re.findall(rf"(?<![\w-])({prefix}-\d{{2,3}})(?![\w-])", line):
                    if ref not in ids:
                        res.problems.append(f"{name}:{number}: {ref} is not defined in {REGISTERS[prefix][0]}")
    res.detail = f"{len(files)} Markdown files, {links} relative links; anchors are not checked"
    return res


def check_handoff(root: Path, base: str) -> Result:
    """HANDOFF is at least as recent as the latest PROGRESS entry, and changes come with updated bookkeeping."""
    res = Result("progress_and_handoff")
    handoff, progress = read(root, "docs/HANDOFF.md"), read(root, "docs/PROGRESS.md")
    stated = re.search(r"^## Current state \((\d{4}-\d{2}-\d{2})\)", handoff, re.M)
    logged = re.findall(r"^### (\d{4}-\d{2}-\d{2})", progress, re.M)
    if not stated:
        res.problems.append("docs/HANDOFF.md: no '## Current state (YYYY-MM-DD)' heading")
    if not logged:
        res.problems.append("docs/PROGRESS.md: no '### YYYY-MM-DD' log entry")
    if stated and logged and stated[1] < max(logged):
        res.problems.append(f"docs/HANDOFF.md states {stated[1]}, older than the latest PROGRESS entry {max(logged)}")
    changed = git(root, "-c", "core.quotepath=off", "diff", "--name-only", "-z", base, "--", ".")
    if changed is None:
        res.warnings.append(f"cannot compare with {base}; bookkeeping not checked")
        changed_set: set[str] = set()
    else:
        untracked = git(root, "-c", "core.quotepath=off", "ls-files", "-z", "--others", "--exclude-standard") or ""
        changed_set = {p for p in (changed + "\0" + untracked).split("\0") if p}
    substantive = sorted(p for p in changed_set if p not in BOOKKEEPING)
    if substantive:
        missing = [d for d in MUST_UPDATE if d not in changed_set]
        res.problems += [f"{d}: not updated although {len(substantive)} other file(s) changed since {base}"
                         for d in missing]
    res.detail = (f"handoff {stated[1] if stated else '?'}, latest progress {max(logged) if logged else '?'}; "
                  f"{len(changed_set)} file(s) changed since {base}")
    return res


def check_workflow(root: Path, base: str) -> Result:
    """The native Opus and Fable workflow is configured, and retired instructions have not returned."""
    res = Result("review_workflow")
    agent = read(root, REVIEWER_FILE)
    head = re.match(r"^---\s*\n(.*?)\n---", agent, re.S)
    if not head:
        res.problems.append(f"{REVIEWER_FILE}: missing or without front matter")
    else:
        meta = dict(re.findall(r"^([A-Za-z_]+):\s*(.*?)\s*$", head[1], re.M))
        if meta.get("name") != "fable-reviewer":
            res.problems.append(f"{REVIEWER_FILE}: name is {meta.get('name')!r}, expected 'fable-reviewer'")
        if meta.get("model") != REVIEWER_MODEL:
            res.problems.append(f"{REVIEWER_FILE}: model is {meta.get('model')!r}, expected {REVIEWER_MODEL!r}")
        if meta.get("effort") != REVIEWER_EFFORT:
            res.problems.append(f"{REVIEWER_FILE}: effort is {meta.get('effort')!r}, expected {REVIEWER_EFFORT!r}")
        tools = {t.strip() for t in meta.get("tools", "").split(",") if t.strip()}
        if not tools:
            res.problems.append(f"{REVIEWER_FILE}: no tool list, so the reviewer would inherit write access")
        elif tools - REVIEWER_TOOLS:
            res.problems.append(f"{REVIEWER_FILE}: tools beyond read-only: {', '.join(sorted(tools - REVIEWER_TOOLS))}")
    for name in ACTIVE_INSTRUCTIONS:
        for number, line in enumerate(read(root, name).splitlines(), 1):
            for pattern, why in RETIRED:
                if pattern.search(line):
                    res.problems.append(f"{name}:{number}: {why}")
    protocol = read(root, "docs/REVIEW_PROTOCOL.md")
    active = re.split(r"^#+ .*\bLegacy\b", protocol, maxsplit=1, flags=re.M)[0]
    for number, line in enumerate(active.splitlines(), 1):
        for pattern, why in RETIRED_IN_PROTOCOL:
            if pattern.search(line):
                res.problems.append(f"docs/REVIEW_PROTOCOL.md:{number}: {why}")
    for name in ("AGENTS.md", "docs/REVIEW_PROTOCOL.md"):
        if "fable-reviewer" not in read(root, name):
            res.problems.append(f"{name}: does not name the fable-reviewer agent")
    res.detail = f"{REVIEWER_FILE} and {len(ACTIVE_INSTRUCTIONS) + 1} instruction files checked"
    return res


class Private:
    """Listed terms, exact copies and runs of WINDOW words of the private files, if any are present locally.

    The checker reads these files only to recognise their content elsewhere; it never prints their names or text.
    The term list is `references/private/private_terms.txt`, and also, when the environment variable
    RB_PRIVATE_TERMS_FILE is set, the file it names by an absolute path (D-145). That file is read for its terms only,
    never listed, hashed or used for runs of words, and nothing else in its folder is read. Once the variable is set,
    the list it names must be usable: empty in value, relative, missing, not a file, inside the repository outside
    `references/private/`, unreadable, not UTF-8 (UTF-16 included), holding a term that cannot be read, or holding no
    term, it is a problem, never silently skipped (fail closed). Naming the repository's own list reads it once.
    """

    def __init__(self, root: Path, environ: dict[str, str] | None = None):
        folder = root / PRIVATE_DIR
        self.files = sorted(p for p in folder.rglob("*") if p.is_file()) if folder.is_dir() else []
        self.hashes = {hashlib.sha256(p.read_bytes()).hexdigest() for p in self.files if p.stat().st_size}
        self.terms: list[re.Pattern] = []
        self.has_term_list = False
        # Why the term list cannot be trusted, if it cannot: a term read wrongly is never found (review R5-6g-04).
        # Only the kind of problem is said, never a term; `term_list_source` says which list, never its path.
        self.term_list_problem: str | None = None
        self.term_list_source = PRIVATE_DIR + TERMS_FILE
        # The lists that were read, by label (never by an outside path).
        self.term_sources: list[str] = []
        # How many terms the repository's own list gave, if it was read (review R5-6j-05).
        self.repository_terms: int | None = None
        self.windows: set[str] = set()
        for path in self.files:
            blob = path.read_bytes()
            if path.name == TERMS_FILE:
                terms = self._read_terms(blob, PRIVATE_DIR + TERMS_FILE)
                # Only the list the variable can name counts here, not one deeper of the same name (review R5-6k-05).
                if path.resolve() == (root / PRIVATE_DIR / TERMS_FILE).resolve():
                    self.repository_terms = terms
            elif b"\0" not in blob[:8192]:
                self.windows |= self.runs(decode(blob)[0])
        self._read_external(root, os.environ if environ is None else environ)
        public = root / PUBLIC_PASSAGES
        if self.windows and public.is_file():
            for passage in re.split(r"\n\s*\n", read(root, PUBLIC_PASSAGES)):
                self.windows -= self.runs(passage)

    def _problem(self, source: str, problem: str) -> None:
        if not self.term_list_problem:
            self.term_list_problem, self.term_list_source = problem, source

    def _read_terms(self, blob: bytes, source: str) -> int:
        self.has_term_list = True
        self.term_sources.append(source)
        text, utf8 = decode(blob)
        if not utf8 and not blob.startswith((b"\xff\xfe", b"\xfe\xff")):
            self._problem(source, "is not UTF-8 (save it as UTF-8)")
        found = 0
        for line in text.splitlines():
            term = line.strip()
            if term and not term.startswith("#"):
                if "\ufffd" in term or "\0" in term:
                    self._problem(source, "has a term that cannot be read (save it as UTF-8)")
                self.terms.append(re.compile(r"(?<![^\W_])" + re.escape(term) + r"(?![^\W_])", re.I))
                found += 1
        return found

    def _read_external(self, root: Path, environ) -> None:
        if TERMS_ENV not in environ:
            return
        self.has_term_list = True
        try:
            problem = self._external(root, environ[TERMS_ENV].strip())
        except Exception:  # noqa: BLE001 - whatever went wrong, never a traceback that could show the path (R5-6i-04)
            problem = "cannot be read"
        if problem:
            self._problem(EXTERNAL_TERMS, problem)

    def _external(self, root: Path, value: str) -> str | None:
        """Reads the outside list; returns the kind of problem, or None. Nothing here prints or keeps the path."""
        if not value:
            return "is set but names no file"
        path = Path(value)
        if not path.is_absolute():
            return "is not an absolute path"
        try:
            resolved = path.resolve(strict=True)
        except OSError:
            return "does not exist or cannot be reached"
        inside = root.resolve()
        private = (inside / PRIVATE_DIR).resolve()
        if (resolved == inside or inside in resolved.parents) and private not in resolved.parents:
            # A list kept in the repository outside the ignored private folder could be committed.
            return f"is inside the repository but not under {PRIVATE_DIR}"
        if not resolved.is_file():
            return "is not a file"
        if resolved == (private / TERMS_FILE).resolve() and PRIVATE_DIR + TERMS_FILE in self.term_sources:
            # The repository's own list, already read: its terms are not counted twice (review R5-6i-08).
            self.term_sources.append(EXTERNAL_TERMS)
            # Named, it must hold a term like any list the variable names (review R5-6j-05).
            return None if self.repository_terms else "holds no term"
        blob = resolved.read_bytes()
        if blob.startswith((b"\xff\xfe", b"\xfe\xff")):
            # The owner asked for UTF-8 (D-145); UTF-16 is read only in the repository's own list, as before (R5-6i-07).
            return "is not UTF-8 (save it as UTF-8)"
        if not self._read_terms(blob, EXTERNAL_TERMS):
            return "holds no term"
        return None

    @staticmethod
    def runs(text: str) -> set[str]:
        words = [m[0].lower() for m in _WORD.finditer(text)]
        return {" ".join(words[i:i + WINDOW]) for i in range(len(words) - WINDOW + 1)}


def check_privacy(root: Path, base: str) -> Result:
    """Nothing private, secret or confidential is tracked or about to be tracked."""
    res = Result("private_material")
    private = Private(root)
    probes = [PRIVATE_DIR + "probe.txt"] + [p.relative_to(root).as_posix() for p in private.files]
    proc = subprocess.run(["git", "-c", "core.quotepath=off", "check-ignore", "--no-index", "-z", "--stdin"],
                          cwd=root, input="\0".join(probes).encode("utf-8"), capture_output=True)
    covered = set(proc.stdout.decode("utf-8", "replace").split("\0"))
    if probes[0] not in covered:
        res.problems.append(f"{PRIVATE_DIR}: not covered by .gitignore")
    uncovered = sum(1 for p in probes[1:] if p not in covered)
    if uncovered:
        res.problems.append(f"{uncovered} private file(s) not covered by .gitignore (names withheld)")
    if not private.has_term_list:
        res.warnings.append(f"no {PRIVATE_DIR}{TERMS_FILE} on this machine and {TERMS_ENV} not set: names and text "
                            "are not checked against private terms, only against exact copies and runs of words of "
                            "private files")
    elif private.term_list_problem:
        res.problems.append(f"{private.term_list_source} {private.term_list_problem}")
    files = visible_files(root)
    private_hits = 0
    for name in files:
        low = name.lower()
        label = HIDDEN if any(t.search(name) for t in private.terms) else name
        if label == HIDDEN:
            res.problems.append("a committable file's name contains a term from the private term list")
        if low.startswith(PRIVATE_DIR):
            private_hits += 1
            continue
        synthetic = matches(low, SYNTHETIC_CREDENTIALS)
        if (matches(low, FORBIDDEN) and not matches(low, ALLOWED_EXCEPTIONS)
                and not (synthetic and matches(low, CREDENTIAL_NAMES))):
            res.problems.append(f"{label}: forbidden path")
            continue
        if low.endswith(OPAQUE) and not matches(low, OPAQUE_OK):
            res.problems.append(f"{label}: documents and archives cannot be scanned; keep them in examples/ or tests/fixtures/")
            continue
        path = root / name
        if path.stat().st_size > MAX_SCAN:
            res.warnings.append(f"{label}: too large to scan")
            continue
        blob = path.read_bytes()
        if private.hashes and hashlib.sha256(blob).hexdigest() in private.hashes:
            res.problems.append(f"{label}: identical to a private reference file")
        if b"\0" in blob[:8192] and not blob.startswith((b"\xff\xfe", b"\xfe\xff")):
            continue
        text = decode(blob)[0]
        for number, line in enumerate(text.splitlines(), 1):
            if not synthetic and any(p.search(line) for p in SECRET_PATTERNS):
                res.problems.append(f"{label}:{number}: looks like a credential")
            if private.terms and any(t.search(line) for t in private.terms):
                res.problems.append(f"{label}:{number}: contains a term from the private term list")
        if private.windows:
            words = list(_WORD.finditer(text))
            lowered = [m[0].lower() for m in words]
            hits = {text.count("\n", 0, words[i].start()) + 1 for i in range(len(lowered) - WINDOW + 1)
                    if " ".join(lowered[i:i + WINDOW]) in private.windows}
            res.problems += [f"{label}:{n}: repeats {WINDOW} or more consecutive words of a private file"
                             for n in sorted(hits)]
    if private_hits:
        res.problems.append(f"{private_hits} file(s) under {PRIVATE_DIR} are tracked or committable (names withheld)")
    res.detail = (f"{len(files)} committable files scanned; {len(private.files)} private file(s) present locally, "
                  f"{len(private.terms)} term(s) from {len(private.term_sources)} list(s). Paraphrases, short excerpts, text inside PDFs and Git history "
                  "are not checked")
    return res


CHECKS = {
    "docs": check_docs,
    "traceability": check_traceability,
    "acceptance": check_acceptance,
    "preservation": check_preservation,
    "consistency": check_consistency,
    "handoff": check_handoff,
    "workflow": check_workflow,
    "privacy": check_privacy,
}


def scrubber(root: Path):
    """Replaces, in any output line, the names of files that contain a private term, and the terms themselves."""
    terms = Private(root).terms
    if not terms:
        return lambda s: s
    names = sorted({n for n in visible_files(root) if any(t.search(n) for t in terms)}, key=len, reverse=True)

    def scrub(line: str) -> str:
        for name in names:
            line = line.replace(name, HIDDEN)
        for term in terms:
            line = term.sub("[withheld]", line)
        return line
    return scrub


def run(root: Path, base: str = "HEAD", only: list[str] | None = None, out=None) -> int:
    out = out or sys.stdout
    failed = False
    scrub = scrubber(root)
    for key in only or list(CHECKS):
        result = CHECKS[key](root, base)
        result.problems = [scrub(p) for p in result.problems]
        result.warnings = [scrub(w) for w in result.warnings]
        failed |= not result.passed
        print(f"[{'PASS' if result.passed else 'FAIL'}] {key}: {result.detail}", file=out)
        for line in result.problems[:60]:
            print(f"    FAIL {line}", file=out)
        if len(result.problems) > 60:
            print(f"    ... and {len(result.problems) - 60} more", file=out)
        for line in result.warnings[:20]:
            print(f"    warn {line}", file=out)
        if len(result.warnings) > 20:
            print(f"    ... and {len(result.warnings) - 20} more warnings", file=out)
    print("All checks passed." if not failed else "Some checks failed.", file=out)
    return 1 if failed else 0


def main(argv: list[str] | None = None) -> int:
    if hasattr(sys.stdout, "reconfigure"):
        sys.stdout.reconfigure(encoding="utf-8", errors="replace")
    parser = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    parser.add_argument("--base", default="HEAD", help="Git revision for bookkeeping and change warnings (default HEAD)")
    parser.add_argument("--only", nargs="+", choices=sorted(CHECKS), help="run only these checks")
    parser.add_argument("--update-baseline", action="store_true", help=f"add new IDs to {BASELINE} and exit")
    parser.add_argument("--root", type=Path, default=ROOT, help=argparse.SUPPRESS)
    args = parser.parse_args(argv)
    root = args.root.resolve()
    if args.update_baseline:
        return update_baseline(root)
    return run(root, args.base, args.only)


if __name__ == "__main__":
    sys.exit(main())

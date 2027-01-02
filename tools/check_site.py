"""Checks the website in site/ before GitHub Pages publishes it (pages.yml; review R5-6-12, acceptance J-2).

    python tools/check_site.py [site]

Every page must (ADR 0066, D-255):
- carry exactly the Content-Security-Policy below: `default-src 'none'`; pictures, styles and scripts from the site
  itself only; captions from the site and video only from this repository's releases on GitHub and the host GitHub sends their downloads to; no
  connection anywhere, no `<base>`, no form sent. The browser enforces it; this check makes sure it is there;
- hold no inline script, no event handler attribute and no inline style attribute; a script is a file of the site;
- load nothing from elsewhere: no `src`, `srcset`, `poster`, `<link href>`, `url()` or `@import` pointing outside the
  site, except a `<video>` or `<source>` whose `src` is a file of this repository's releases. Links a person follows
  (`<a href>`) may go elsewhere.
Every style sheet must load nothing from elsewhere either, and every script must not connect, evaluate text as code or
write HTML as text (`fetch`, `XMLHttpRequest`, `WebSocket`, `EventSource`, `sendBeacon`, `import(`, `eval`,
`Function(`, `innerHTML`, `outerHTML`, `insertAdjacentHTML`, `document.write`). Exits 1 with each problem. Standard library only.
"""

from __future__ import annotations

import json
import re
import sys
from html.parser import HTMLParser
from pathlib import Path

RELEASES = "https://github.com/Gursimran15/ResearchBase/releases/download/"
CSP = ("default-src 'none'; img-src 'self'; style-src 'self'; script-src 'self'; "
       f"media-src 'self' {RELEASES} https://release-assets.githubusercontent.com https://objects.githubusercontent.com; "
       "base-uri 'none'; form-action 'none'")
UNSAFE_JS = re.compile(r"\b(fetch|XMLHttpRequest|WebSocket|EventSource|sendBeacon|eval|Function|import)\s*\(|\bnew\s+(XMLHttpRequest|WebSocket|EventSource|Function)\b|\.(innerHTML|outerHTML)\b|insertAdjacentHTML|document\.write"
                       # and navigation, which no policy stops: the site's script never sends the visitor anywhere
                       r"|\bwindow\.open\s*\(|\blocation\s*\.\s*(assign|replace)\s*\(|\blocation(\.href)?\s*=(?!=)")
ELSEWHERE = re.compile(r"^\s*(?:[a-z][a-z0-9+.-]*:|//)", re.I)
CSS_URL = re.compile(r"""url\(\s*['"]?([^'")]*)|@import\s+(?:url\(\s*)?['"]?([^'");\s]*)""", re.I)


def css_problems(text: str, where: str) -> list[str]:
    out = []
    for m in CSS_URL.finditer(text):
        target = m.group(1) if m.group(1) is not None else m.group(2)
        if target and ELSEWHERE.match(target) and not target.lower().startswith("data:"):
            out.append(f"{where}: loads {target} from elsewhere")
        if m.group(0).lower().startswith("@import"):
            out.append(f"{where}: @import {target}")
    return out


class Page(HTMLParser):
    def __init__(self, where: str):
        super().__init__(convert_charrefs=True)
        self.where, self.problems, self.csp = where, [], []
        self.in_style = self.in_script = False

    def handle_starttag(self, tag, attrs):
        a = {k.lower(): (v or "") for k, v in attrs}
        line = f"{self.where}:{self.getpos()[0]}"
        if tag == "script":
            self.in_script = True
            if not a.get("src"):
                self.problems.append(f"{line}: an inline script")
        if tag == "base":
            self.problems.append(f"{line}: a <base>")
        if tag == "meta" and a.get("http-equiv", "").lower() == "content-security-policy":
            self.csp.append(a.get("content", ""))
        for k, v in a.items():
            if k.startswith("on"):
                self.problems.append(f"{line}: the event handler {k}")
            if k == "style":
                self.problems.append(f"{line}: an inline style")
        loads = [a[k] for k in ("src", "poster", "data") if k in a]
        if tag in ("video", "source") and a.get("src", "").startswith(RELEASES):
            loads.remove(a["src"])
        if tag == "link" and "href" in a:
            loads.append(a["href"])
        for k in ("srcset", "imagesrcset"):
            if k in a:
                loads += [part.strip().split(" ")[0] for part in a[k].split(",") if part.strip()]
        for target in loads:
            if ELSEWHERE.match(target):
                self.problems.append(f"{line}: <{tag}> loads {target} from elsewhere")
        if tag == "style":
            self.in_style = True

    def handle_endtag(self, tag):
        if tag == "style":
            self.in_style = False
        if tag == "script":
            self.in_script = False

    def handle_data(self, data):
        if self.in_script and data.strip():
            self.problems.append(f"{self.where}:{self.getpos()[0]}: an inline script")
        if self.in_style:
            self.problems += css_problems(data, f"{self.where}:{self.getpos()[0]}")


def check(site: Path) -> list[str]:
    problems: list[str] = []
    pages = sorted(site.rglob("*.html"))
    if not pages:
        return [f"{site}: no page"]
    for page in pages:
        where = page.relative_to(site).as_posix()
        p = Page(where)
        p.feed(page.read_text(encoding="utf-8"))
        p.close()
        problems += p.problems
        if p.csp != [CSP]:
            problems.append(f"{where}: the Content-Security-Policy must be exactly \"{CSP}\", once (found {p.csp or 'none'})")
    for sheet in sorted(site.rglob("*.css")):
        problems += css_problems(sheet.read_text(encoding="utf-8"), sheet.relative_to(site).as_posix())
    for script in sorted(site.rglob("*.js")):
        if script.name == "search-index.js":
            # Data, not code: one comment line, then one assignment of a JSON value, and nothing else.
            problems += data_problems(script.read_text(encoding="utf-8"), script.relative_to(site).as_posix())
            continue
        for n, line in enumerate(script.read_text(encoding="utf-8").splitlines(), 1):
            # A line that is a comment is not code; a "//" inside a line (a URL in a string) is, and is read whole.
            if not re.match(r"\s*(//|\*|/\*)", line) and UNSAFE_JS.search(line):
                problems.append(f"{script.relative_to(site).as_posix()}:{n}: connects, evaluates text or writes HTML as text")
    return problems


def data_problems(text: str, where: str) -> list[str]:
    m = re.fullmatch(r"// [^\n]*\nglobalThis\.RB_SEARCH = (.*);\n", text.replace("\r\n", "\n"), re.S)
    if not m:
        return [f"{where}: must be one comment line and `globalThis.RB_SEARCH = <JSON>;`, nothing else"]
    try:
        json.loads(m.group(1))
    except ValueError as e:
        return [f"{where}: its value is not JSON ({e})"]
    return []


def main(argv: list[str] | None = None) -> int:
    site = Path((argv if argv is not None else sys.argv[1:] or ["site"])[0])
    problems = check(site)
    for p in problems:
        print(p, file=sys.stderr)
    if not problems:
        print(f"{site}: {len(list(site.rglob('*.html')))} pages, {len(list(site.rglob('*.css')))} style sheets and {len(list(site.rglob('*.js')))} scripts load nothing from elsewhere but the release's videos")
    return 1 if problems else 0


if __name__ == "__main__":
    sys.exit(main())

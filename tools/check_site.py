"""Checks the website in site/ before GitHub Pages publishes it (pages.yml; review R5-6-12, acceptance J-2).

    python tools/check_site.py [site]

Every page must:
- carry the Content-Security-Policy that allows nothing from elsewhere: `default-src 'none'`, pictures and styles from
  the site itself only; the browser enforces it, this check makes sure it is there;
- hold no script, no event handler attribute and no inline style attribute;
- load nothing from elsewhere: no `src`, `srcset`, `poster`, `<link href>`, `url()` or `@import` pointing outside the site.
  Links a person follows (`<a href>`) may go elsewhere.
Every style sheet must load nothing from elsewhere either. Exits 1 with each problem. Standard library only.
"""

from __future__ import annotations

import re
import sys
from html.parser import HTMLParser
from pathlib import Path

CSP = "default-src 'none'; img-src 'self'; style-src 'self'"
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
        self.in_style = False

    def handle_starttag(self, tag, attrs):
        a = {k.lower(): (v or "") for k, v in attrs}
        line = f"{self.where}:{self.getpos()[0]}"
        if tag == "script":
            self.problems.append(f"{line}: a script")
        if tag == "meta" and a.get("http-equiv", "").lower() == "content-security-policy":
            self.csp.append(a.get("content", ""))
        for k, v in a.items():
            if k.startswith("on"):
                self.problems.append(f"{line}: the event handler {k}")
            if k == "style":
                self.problems.append(f"{line}: an inline style")
        loads = [a[k] for k in ("src", "poster", "data") if k in a]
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

    def handle_data(self, data):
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
    return problems


def main(argv: list[str] | None = None) -> int:
    site = Path((argv if argv is not None else sys.argv[1:] or ["site"])[0])
    problems = check(site)
    for p in problems:
        print(p, file=sys.stderr)
    if not problems:
        print(f"{site}: {len(list(site.rglob('*.html')))} pages and {len(list(site.rglob('*.css')))} style sheets load nothing from elsewhere and run no script")
    return 1 if problems else 0


if __name__ == "__main__":
    sys.exit(main())

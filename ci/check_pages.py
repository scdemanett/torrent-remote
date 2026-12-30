#!/usr/bin/env python3
"""Checks the HTML pages of a webpack build.

Usage: check_pages.py <dist>

Each page must load at least one script, and every local file it refers to
must exist in the build.
"""

import sys
from html.parser import HTMLParser
from pathlib import Path
from urllib.parse import unquote

PAGES = ("index.html", "createtorrent.html")


class References(HTMLParser):
    def __init__(self) -> None:
        super().__init__()
        self.scripts: list[str] = []
        self.links: list[str] = []

    def handle_starttag(self, tag, attrs):
        attrs = dict(attrs)
        if tag == "script" and attrs.get("src"):
            self.scripts.append(attrs["src"])
        elif tag == "link" and attrs.get("href"):
            self.links.append(attrs["href"])


def main() -> int:
    if len(sys.argv) != 2:
        print(__doc__, file=sys.stderr)
        return 2
    dist = Path(sys.argv[1])
    errors = []
    for page in PAGES:
        if not (dist / page).is_file():
            errors.append(f"{page} is missing")
            continue
        refs = References()
        refs.feed((dist / page).read_text(encoding="utf-8"))
        if not refs.scripts:
            errors.append(f"{page} loads no scripts")
        for url in refs.scripts + refs.links:
            if not (dist / unquote(url)).is_file():
                errors.append(f"{page} refers to {url}, which is not in the build")
        print(f"{page}: {len(refs.scripts)} scripts, {len(refs.links)} links")
    for error in errors:
        print(f"error: {error}", file=sys.stderr)
    return 1 if errors else 0


if __name__ == "__main__":
    sys.exit(main())

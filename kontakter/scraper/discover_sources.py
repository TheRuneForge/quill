#!/usr/bin/env python3
"""Leta upp kommunernas och regionernas register över förtroendevalda.

Områdena kommer från Valmyndigheten, med samma namn som partisynken använder.
Resultatet skrivs till regioner.json i den angivna katalogen (utanför repot),
och områden utan hittat register listas i saknas.txt.

    python3 discover_sources.py ~/quill-sources
"""
from __future__ import annotations

import json
import re
import sys
import unicodedata
from concurrent.futures import ThreadPoolExecutor
from html import unescape
from pathlib import Path
from urllib.parse import urljoin, urlsplit

import requests
from public_proxy import proxy_in_background
from sync_party_from_val import fetch_val_rows
from urllib3.exceptions import HTTPError

LINK_RE = re.compile(r"<a\b[^>]*?href\s*=\s*[\"']([^\"'#]+)[^>]*>(.*?)</a>", re.IGNORECASE | re.DOTALL)
TOPIC_RE = re.compile(r"politik|demokrati|fortroend|förtroend|politiker|fullm[aä]ktige|ledam[oö]t|p[aå]verka|organisation|namnder|nämnder|om-kommunen", re.IGNORECASE)
HEADERS = {"User-Agent": "quill-contact-refresh/1.0"}
MAX_PAGES = 80
# Vanliga värdnamn för ett register på kommunens egen domän.
REGISTER_HOSTS = ("fortroendevalda", "troman", "politiker", "fmr", "fortroende")
# Regioner vars webbadress inte följer namnet.
REGION_HOSTS = {
    "Region Skåne": "skane", "Västra Götalandsregionen": "vgregion", "Region Jönköpings län": "rjl",
    "Region Kalmar län": "regionkalmar", "Region Örebro län": "regionorebrolan",
    "Region Jämtland Härjedalen": "regionjh", "Region Östergötland": "regionostergotland",
}


def slug(name: str) -> str:
    plain = unicodedata.normalize("NFKD", name.lower())
    return "".join(c for c in plain if c.isascii() and (c.isalnum() or c == "-"))


def areas(rows) -> list[tuple[str, str, list[str]]]:
    """-> [(områdesnamn, organet, värdnamn att prova)]."""
    result = []
    for kommun in sorted({r[5] for r in rows if r[0] == "KF"}):
        names = [slug(kommun.replace(" ", "")), slug(kommun.replace(" ", "-"))]
        result.append((f"{kommun} kommun", "kommunfullmäktige", list(dict.fromkeys(names))))
    for region in sorted({r[1].split(" i ", 1)[1] for r in rows if r[0] == "RF" and " i " in r[1]}):
        host = REGION_HOSTS.get(region) or slug(region.replace(" ", "").removesuffix(" län"))
        result.append((region, "regionfullmäktige", [host]))
    return result


class Web:
    def __init__(self, proxy: str):
        self.session = requests.Session()
        self.session.headers.update(HEADERS)
        self.session.proxies = {"https": proxy, "http": proxy}
        self.session.trust_env = False

    def get(self, url: str) -> tuple[str, str] | None:
        """-> (slutlig adress, HTML) för en HTTPS-sida, annars None."""
        if urlsplit(url).scheme != "https":
            return None
        try:
            with self.session.get(url, timeout=20, stream=True) as response:
                if response.status_code != 200 or "html" not in response.headers.get("content-type", ""):
                    return None
                body = response.raw.read(3_000_000, decode_content=True)
                return response.url, body.decode(response.encoding or "utf-8", "replace")
        except (requests.RequestException, HTTPError, OSError, ValueError, LookupError):
            return None


def links(base: str, page: str) -> list[tuple[str, str]]:
    found = []
    for href, label in LINK_RE.findall(page):
        text = re.sub(r"\s+", " ", unescape(re.sub(r"<[^>]+>", " ", label))).strip()
        try:
            found.append((urljoin(base, unescape(href.strip())), text))
        except ValueError:
            continue
    return found


def belongs_to(area: str, page: str) -> bool:
    """Sidan nämner området vid dess rätta namn, så att Habo inte får Håbos register."""
    name = re.escape(area.removesuffix(" kommun").removeprefix("Region ").removesuffix(" län"))
    text = unescape(page)
    title = re.search(r"<title[^>]*>(.*?)</title>", text, re.IGNORECASE | re.DOTALL)
    return bool(
        title and re.search(rf"(?<!\w){name}s?(?!\w)", title[1])
        or re.search(rf"(?<!\w)(region )?{name}s? (kommun|stad|län)", text, re.IGNORECASE)
        or area.startswith("Region") and re.search(rf"region {name}", text, re.IGNORECASE)
    )


def troman_board(web: Web, url: str, organ: str, area: str) -> str | None:
    """Adressen till fullmäktiges sida i ett Troman-register."""
    parts = urlsplit(url)
    page = web.get(f"https://{parts.netloc}/")
    if not page or not belongs_to(area, page[1]):
        return None
    for link, text in links(*page):
        name = text.casefold()
        if "/organisation/" in link and (name == "fullmäktige" or name.startswith(organ)) \
                and not re.search(r"beredning|presidium|valberedning|utskott|ersättar", name):
            return link
    return None


def netpublicator_board(web: Web, url: str, organ: str) -> tuple[str, str] | None:
    match = re.search(r"netpublicator\.com/elected/registry/([0-9a-f]+)", url)
    if not match:
        return None
    registry = match[1]
    page = web.get(f"https://www.netpublicator.com/elected/registry/{registry}")
    if not page:
        return None
    for link, text in links(*page):
        board = re.search(r"/board/([0-9a-f-]+)", link)
        if board and text.casefold().startswith(organ):
            return registry, board[1]
    return None


def classify(web: Web, area: str, organ: str, link: str) -> dict | None:
    host = urlsplit(link).netloc.lower()
    if "troman" in host or "/organisation/" in link and "fortroend" in host:
        board = troman_board(web, link, organ, area)
        if board:
            return {"namn": area, "typ": "troman", "url": board}
    netpub = netpublicator_board(web, link, organ)
    if netpub:
        return {"namn": area, "typ": "netpublicator", "netpub_registry": netpub[0], "netpub_board": netpub[1]}
    return None


def mailto_page(area: str, url: str, page: str) -> dict | None:
    """En egen sida om fullmäktige med många personliga adresser."""
    if not re.search(r"fullm[aä]ktige|ledam", url, re.IGNORECASE):
        return None
    found = {a.lower() for a in re.findall(r"mailto:([^\"'?]+)", page) if "." in a.split("@")[0]}
    return {"namn": area, "typ": "mailto", "url": url} if len(found) >= 15 else None


def discover(web: Web, area: str, organ: str, hosts: list[str]) -> dict | None:
    for name in hosts:
        for host in (name, f"{name}kommun"):
            board = troman_board(web, f"https://{host}.tromanpublik.se/", organ, area)
            if board:
                return {"namn": area, "typ": "troman", "url": board}
    for name in hosts:
        for prefix in REGISTER_HOSTS:
            board = troman_board(web, f"https://{prefix}.{name}.se/", organ, area)
            if board:
                return {"namn": area, "typ": "troman", "url": board}
    home = None
    candidates = [f"https://{www}{host}.se/" for name in hosts for host in (name, f"{name}kommun") for www in ("www.", "")]
    for url in candidates:
        page = web.get(url)
        if page and belongs_to(area, page[1]):
            home = page
            break
    if not home:
        return None
    own = urlsplit(home[0]).netloc.removeprefix("www.")
    queue, seen, fallback, tried = [home], {home[0]}, None, set()
    visited = 0
    while queue and visited < MAX_PAGES:
        url, page = queue.pop(0)
        visited += 1
        fallback = fallback or mailto_page(area, url, page)
        wanted = []
        for link, text in links(url, page):
            host = urlsplit(link).netloc.lower()
            external = "troman" in host or "netpublicator" in host or host.startswith("fortroend")
            if external and link not in tried and len(tried) < 8:
                tried.add(link)
                found = classify(web, area, organ, link)
                if found:
                    return found
            elif (host == own or host.endswith(f".{own}")) and link not in seen and TOPIC_RE.search(f"{link} {text}"):
                seen.add(link)
                wanted.append(link)
        # Sidor om fullmäktige och förtroendevalda först.
        wanted.sort(key=lambda x: not re.search(r"fortroend|politiker|fullmaktige", x, re.IGNORECASE))
        for link in wanted[:20]:
            next_page = web.get(link)
            if next_page:
                queue.append(next_page)
    return fallback


def main() -> None:
    if len(sys.argv) != 2:
        sys.exit("Användning: discover_sources.py <katalog för källfilerna>")
    target = Path(sys.argv[1]).expanduser()
    target.mkdir(parents=True, exist_ok=True)
    web = Web(proxy_in_background())
    wanted = areas(fetch_val_rows())
    # Redan hittade källor behålls, så att en tillfällig störning inte tappar dem
    # och handgjorda rader ligger kvar.
    path = target / "regioner.json"
    known = json.loads(path.read_text(encoding="utf-8")) if path.is_file() else []
    have = {source["namn"] for source in known}
    with ThreadPoolExecutor(max_workers=12) as pool:
        results = list(pool.map(lambda a: (a[0], discover(web, *a)), [a for a in wanted if a[0] not in have]))
    sources = known + [source for _area, source in results if source]
    missing = [area for area, source in results if not source]
    path.write_text(json.dumps(sources, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    (target / "saknas.txt").write_text("".join(f"{area}\n" for area in missing), encoding="utf-8")
    kinds = {kind: sum(s["typ"] == kind for s in sources) for kind in sorted({s["typ"] for s in sources})}
    print(f"{len(sources)} av {len(wanted)} områden hittade: {kinds}. Saknas: {len(missing)}")


if __name__ == "__main__":
    main()

#!/usr/bin/env python3
"""Leta upp kommunernas och regionernas register över förtroendevalda.

Områdena kommer från Valmyndigheten, med samma namn som partisynken använder.
Resultatet skrivs till regioner.json i den angivna katalogen (utanför repot),
och områden utan hittat register listas i saknas.txt.

    CONTACT_SOURCES_DIR=~/quill-sources python3 discover_sources.py
"""
from __future__ import annotations

import json
import re
import unicodedata
from collections import Counter
from concurrent.futures import ThreadPoolExecutor
from html import unescape
from html.parser import HTMLParser
from urllib.parse import urljoin, urlsplit

import requests
import sources
from public_proxy import proxy_in_background
from sync_party_from_val import fetch_val_rows
from urllib3.exceptions import HTTPError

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
        except (HTTPError, OSError, ValueError, LookupError):
            return None


class _Links(HTMLParser):
    """Samlar (href, länktext). Ett reguljärt uttryck blir långsamt på stora sidor."""

    def __init__(self):
        super().__init__()
        self.found: list[list[str]] = []
        self._open = False

    def handle_starttag(self, tag, attrs):
        href = dict(attrs).get("href")
        if tag == "a" and href:
            self.found.append([href, ""])
            self._open = True

    def handle_endtag(self, tag):
        if tag == "a":
            self._open = False

    def handle_data(self, data):
        if self._open:
            self.found[-1][1] += f" {data}"


def links(base: str, page: str) -> list[tuple[str, str]]:
    parser = _Links()
    parser.feed(page)
    found = []
    for href, label in parser.found:
        try:
            found.append((urljoin(base, href.strip().split("#")[0]), " ".join(label.split())))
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


def troman_board(web: Web, url: str, organ: str, area: str, strict: bool) -> str | None:
    """Adressen till fullmäktiges sida i ett Troman-register."""
    parts = urlsplit(url)
    page = web.get(f"https://{parts.netloc}/")
    if not page or strict and not belongs_to(area, page[1]):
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


def classify(web: Web, area: str, organ: str, link: str, strict: bool) -> dict | None:
    host = urlsplit(link).netloc.lower()
    if "troman" in host or "/organisation/" in link and "fortroend" in host:
        board = troman_board(web, link, organ, area, strict)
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


def direct_register(web: Web, area: str, organ: str, hosts: list[str], strict: bool) -> dict | None:
    """Ett Troman-register på ett av de vanliga värdnamnen."""
    urls = [f"https://{host}.tromanpublik.se/" for name in hosts for host in (name, f"{name}kommun")]
    urls += [f"https://{prefix}.{name}.se/" for name in hosts for prefix in REGISTER_HOSTS]
    for url in urls:
        board = troman_board(web, url, organ, area, strict)
        if board:
            return {"namn": area, "typ": "troman", "url": board}
    return None


def home_page(web: Web, area: str, hosts: list[str], strict: bool) -> tuple[str, str] | None:
    candidates = [f"https://{www}{host}.se/" for name in hosts for host in (name, f"{name}kommun") for www in ("www.", "")]
    for url in candidates:
        page = web.get(url)
        # Utan krockande namn räcker det att det alls är en kommuns sida.
        if page and (belongs_to(area, page[1]) or not strict and "kommun" in page[1].casefold()):
            return page
    return None


def is_register_host(host: str) -> bool:
    return "troman" in host or "netpublicator" in host or host.startswith("fortroend")


def is_own_topic(link: str, text: str, own: str) -> bool:
    host = urlsplit(link).netloc.lower()
    return (host == own or host.endswith(f".{own}")) and bool(TOPIC_RE.search(f"{link} {text}"))


def sift_links(url: str, page: str, own: str, seen: set, tried: set) -> tuple[list[str], list[str]]:
    """-> (nya registerlänkar att pröva, nya egna sidor om politik att läsa)."""
    registers, wanted = [], []
    for link, text in links(url, page):
        if is_register_host(urlsplit(link).netloc.lower()):
            if link not in tried and len(tried) < 8:
                tried.add(link)
                registers.append(link)
        elif link not in seen and is_own_topic(link, text, own):
            seen.add(link)
            wanted.append(link)
    # Sidor om fullmäktige och förtroendevalda först.
    wanted.sort(key=lambda x: not re.search(r"fortroend|politiker|fullmaktige", x, re.IGNORECASE))
    return registers, wanted


def crawl(web: Web, area: str, organ: str, home: tuple[str, str], strict: bool) -> dict | None:
    """Följ länkar om politik på områdets egen webbplats."""
    own = urlsplit(home[0]).netloc.removeprefix("www.")
    queue, seen, fallback, tried = [home], {home[0]}, None, set()
    visited = 0
    while queue and visited < MAX_PAGES:
        url, page = queue.pop(0)
        visited += 1
        fallback = fallback or mailto_page(area, url, page)
        registers, wanted = sift_links(url, page, own, seen, tried)
        for link in registers:
            found = classify(web, area, organ, link, strict)
            if found:
                return found
        queue.extend(filter(None, (web.get(link) for link in wanted[:20])))
    return fallback


def discover(web: Web, area: str, organ: str, hosts: list[str], strict: bool = False) -> dict | None:
    """``strict`` när flera områden delar värdnamn: då måste sidan nämna rätt namn."""
    register = direct_register(web, area, organ, hosts, strict)
    if register:
        return register
    home = home_page(web, area, hosts, strict)
    return crawl(web, area, organ, home, strict) if home else None


def main() -> None:
    # Katalogen kontrolleras av sources_dir: den måste finnas och ligga utanför repot.
    target = sources.sources_dir()
    web = Web(proxy_in_background())
    wanted = areas(fetch_val_rows())
    shared = Counter(host for _area, _organ, hosts in wanted for host in hosts)
    # Redan hittade källor behålls, så att en tillfällig störning inte tappar dem
    # och handgjorda rader ligger kvar.
    path = target / "regioner.json"
    known = json.loads(path.read_text(encoding="utf-8")) if path.is_file() else []
    have = {source["namn"] for source in known}

    def one(entry):
        area, organ, hosts = entry
        return area, discover(web, area, organ, hosts, any(shared[h] > 1 for h in hosts))

    with ThreadPoolExecutor(max_workers=12) as pool:
        results = list(pool.map(one, [a for a in wanted if a[0] not in have]))
    sources_found = known + [source for _area, source in results if source]
    missing = [area for area, source in results if not source]
    path.write_text(json.dumps(sources_found, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    (target / "saknas.txt").write_text("".join(f"{area}\n" for area in missing), encoding="utf-8")
    kinds = {kind: sum(s["typ"] == kind for s in sources_found) for kind in sorted({s["typ"] for s in sources_found})}
    print(f"{len(sources_found)} av {len(wanted)} områden hittade: {kinds}. Saknas: {len(missing)}")


if __name__ == "__main__":
    main()

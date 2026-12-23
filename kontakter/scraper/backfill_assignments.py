#!/usr/bin/env python3
"""Bakåtfyll relevanta politiska huvudnämnder/organ från Troman-profiler till D1.

Endast organ som faktiskt är användbara som mottagarfilter sparas: kommun-/
regionstyrelse och riktiga nämnder. Fullmäktige, utskott, beredningar, råd,
rollistor och andra administrativa sidouppdrag ignoreras redan vid skrapningen.
Detaljerade befattningar som ledamot, ersättare, ordförande eller sekreterare
samlas inte in.

D1 läses och skrivs via Wrangler. Därmed återanvänds den Cloudflare-inloggning
som redan används av resten av repot och skriptet kräver inga separata
CLOUDFLARE_* eller D1_* miljövariabler. HTTP-hämtning använder endast Pythons
standardbibliotek, så inga pip-paket behövs heller.

Skrapresultatet cachelagras i /tmp innan D1-skrivningen. Om en D1-batch skulle
misslyckas kan skriptet köras igen utan att skrapa om alla 150 källor. Cachen
tas först bort efter att en separat D1-SELECT verifierat både antal kopplingar
och antal politiker för den aktuella körningen.
"""
from __future__ import annotations

import html
import json
import os
import re
import subprocess
import sys
import tempfile
import time
from pathlib import Path
from urllib.parse import urljoin, urlsplit

import d1
import requests
import sources
from public_proxy import public_session

REPO_ROOT = Path(__file__).resolve().parents[2]
D1_NAME = os.environ.get("D1_DATABASE_NAME", "quill")
CACHE_PATH = REPO_ROOT / "kontakter" / "resultat" / "assignments-backfill.json"
BATCH_PEOPLE = 200
CACHE_MAX_AGE_MS = 24 * 60 * 60 * 1000

# Dessa namn beskriver inte en avgränsad huvudnämnd som är rimlig att rikta ett
# massutskick mot. Filtreringen görs här, vid källan, så bruset aldrig lagras.
EXCLUDED_BODY_TERMS = (
    "fullmäktige",
    "utskott",
    "beredning",
    "nämndemän",
    "nämndeman",
    "vigselförrätt",
    "gruppledare",
    "kommunalråd",
    "regionråd",
    "partiföreträdare",
    "politisk sekreter",
    "politiska sekreter",
    "kommunalförbund",
)


def load_regioner() -> list[dict]:
    return sources.load("regioner")


def fetch(url: str, timeout: int = 30) -> str | None:
    parsed = urlsplit(url)
    if parsed.scheme not in {"http", "https"} or not parsed.hostname or parsed.username or parsed.password:
        print("  FEL: ogiltig käll-URL", file=sys.stderr, flush=True)
        return None
    try:
        response = public_session().get(
            url,
            headers={"User-Agent": "Quill scraper/1.0"},
            timeout=timeout,
        )
        response.raise_for_status()
        return response.text
    except requests.RequestException as exc:
        print(f"  FEL vid hämtning av {parsed.hostname}: {exc}", file=sys.stderr, flush=True)
        return None


def clean_text(fragment: str) -> str:
    text = html.unescape(re.sub(r"<[^>]+>", "", fragment))
    return re.sub(r"\s+", " ", text).strip()


def email_from_page(page_html: str) -> set[str]:
    emails = set()
    for href in re.findall(r'href="(mailto:[^"]+)"', page_html, re.IGNORECASE):
        email = href[7:].split("?", 1)[0].strip().lower()
        if "@" in email:
            emails.add(email)
    return emails


def normalize_body(raw_body: str) -> str | None:
    """Returnera kanoniskt namn för ett relevant huvudorgan, annars None."""
    body = re.sub(r"\s+", " ", raw_body).strip()
    if not body:
        return None
    folded = body.casefold()

    if any(term in folded for term in EXCLUDED_BODY_TERMS):
        return None

    if folded in {"kommunstyrelse", "kommunstyrelsen"}:
        return "Kommunstyrelsen"
    if folded in {"regionstyrelse", "regionstyrelsen"}:
        return "Regionstyrelsen"

    # Riktiga nämnder kan heta både "Socialnämnden" och exempelvis
    # "Nämnden för arbete och välfärd". Därför kräver vi nämnd i namnet, men
    # exkluderar ovan alla underutskott och andra irrelevanta konstruktioner.
    if "nämnd" not in folded:
        return None

    # Nämnd -> Nämnden ger en enkel gemensam form för vanliga singularvarianter.
    if folded.endswith("nämnd"):
        body += "en"

    # Troman innehåller ibland versala listnamn. Normalisera dem utan att röra
    # normal svensk versalisering i övriga namn.
    if body.isupper():
        body = body.capitalize()
    return body


def bodies(page_html: str) -> list[str]:
    match = re.search(r'id="engagementTable:tbody_element"(.*?)</table>', page_html, re.DOTALL | re.IGNORECASE)
    if not match:
        match = re.search(r'<table[^>]*id="engagementTable"[^>]*>(.*?)</table>', page_html, re.DOTALL | re.IGNORECASE)
    if not match:
        return []
    found: list[str] = []
    seen: set[str] = set()
    for row in re.finditer(r"<tr[^>]*>(.*?)</tr>", match.group(1), re.DOTALL | re.IGNORECASE):
        cells = re.findall(r"<td[^>]*>(.*?)</td>", row.group(1), re.DOTALL | re.IGNORECASE)
        if not cells:
            continue
        body = normalize_body(clean_text(cells[0]))
        if not body:
            continue
        key = body.casefold()
        if key not in seen:
            seen.add(key)
            found.append(body)
    return found


def wrangler_args() -> list[str]:
    try:
        config = d1.wrangler_config(D1_NAME)
    except ValueError as exc:
        sys.exit(str(exc))
    return [
        "npx", "--no-install", "wrangler", "d1", "execute", D1_NAME,
        "--remote", "--config", str(config),
    ]


def wrangler_json(sql: str) -> object:
    proc = subprocess.run(
        wrangler_args() + ["--command", sql, "--json"],
        cwd=REPO_ROOT / "app",  # the pinned wrangler lives in app/node_modules
        text=True,
        capture_output=True,
        check=False,
    )
    if proc.returncode != 0:
        if proc.stdout:
            print(proc.stdout, file=sys.stderr)
        if proc.stderr:
            print(proc.stderr, file=sys.stderr)
        sys.exit("FEL: kunde inte läsa D1 via Wrangler.")
    try:
        return json.loads(proc.stdout)
    except json.JSONDecodeError:
        print(proc.stdout, file=sys.stderr)
        sys.exit("FEL: Wrangler returnerade inte giltig JSON.")


def find_result_rows(value: object) -> list[dict]:
    """Hitta Wranglers SELECT-rader utan att låsa oss till en viss CLI-version."""
    if isinstance(value, dict):
        results = value.get("results")
        if isinstance(results, list) and (not results or isinstance(results[0], dict)):
            return results
        for child in value.values():
            rows = find_result_rows(child)
            if rows:
                return rows
    elif isinstance(value, list):
        for child in value:
            rows = find_result_rows(child)
            if rows:
                return rows
    return []


def load_politician_index() -> dict[tuple[str, str], str]:
    print("Läser befintliga politiker från D1 via Wrangler...", flush=True)
    payload = wrangler_json(
        "SELECT id, lower(trim(email)) AS email, area_name FROM public_contacts "
        "WHERE email IS NOT NULL AND trim(email) <> '';"
    )
    rows = find_result_rows(payload)
    if not rows:
        sys.exit("FEL: kunde inte läsa några politiker från D1.")
    index: dict[tuple[str, str], str] = {}
    for row in rows:
        pid = str(row.get("id") or "").strip()
        email = str(row.get("email") or "").strip().lower()
        area = str(row.get("area_name") or "").strip()
        if pid and email and area:
            index[(area, email)] = pid
    print(f"  {len(index)} D1-rader indexerade.", flush=True)
    return index


def sql_quote(value: str) -> str:
    return "'" + value.replace("'", "''") + "'"


def save_cache(changes: dict[str, tuple[str, set[str]]], now_ms: int, complete: list[str]) -> None:
    payload = {
        "created_at_ms": now_ms,
        "complete_areas": complete,
        "changes": {
            pid: {"area_name": area, "bodies": sorted(person_bodies, key=str.casefold)}
            for pid, (area, person_bodies) in changes.items()
        },
    }
    CACHE_PATH.parent.mkdir(parents=True, exist_ok=True)
    CACHE_PATH.write_text(json.dumps(payload, ensure_ascii=False), encoding="utf-8")
    print(f"Skrapresultatet cachelagrat i {CACHE_PATH}.", flush=True)


def load_cache() -> tuple[dict[str, tuple[str, set[str]]], int, list[str]] | None:
    if not CACHE_PATH.exists():
        return None
    try:
        payload = json.loads(CACHE_PATH.read_text(encoding="utf-8"))
        raw_changes = payload.get("changes", {})
        changes = {
            str(pid): (str(item["area_name"]), set(map(str, item.get("bodies", []))))
            for pid, item in raw_changes.items()
            if item.get("area_name") and item.get("bodies")
        }
        now_ms = int(payload.get("created_at_ms") or int(time.time() * 1000))
        complete = [str(a) for a in payload.get("complete_areas", [])]
    except (OSError, ValueError, TypeError, KeyError, json.JSONDecodeError):
        return None
    if not changes or time.time() * 1000 - now_ms > CACHE_MAX_AGE_MS:
        return None
    return changes, now_ms, complete


def write_batch(batch: list[tuple[str, tuple[str, set[str]]]], now_ms: int, number: int, total: int) -> None:
    # D1:s remote execute tillåter inte BEGIN TRANSACTION/SAVEPOINT i SQL-filer.
    # Varje politiker är ändå idempotent: DELETE följt av INSERT OR IGNORE. Om en
    # batch avbryts kan cachen köras om säkert; samma politiker byggs då om igen.
    statements: list[str] = []
    body_count = 0
    for contact_id, (area_name, person_bodies) in batch:
        statements.append(
            "DELETE FROM public_contact_assignments "
            f"WHERE contact_id = {sql_quote(contact_id)} AND source = 'troman';"
        )
        for body in sorted(person_bodies, key=str.casefold):
            # Schema 002 har role TEXT NOT NULL DEFAULT ''. Vi sparar ingen
            # detaljroll, men måste därför skriva tom sträng (inte NULL).
            statements.append(
                "INSERT OR IGNORE INTO public_contact_assignments "
                "(contact_id, area_name, body, role, source, last_scraped_at) VALUES ("
                f"{sql_quote(contact_id)}, {sql_quote(area_name)}, {sql_quote(body)}, "
                f"'', 'troman', {now_ms});"
            )
            body_count += 1

    tmp_path: Path | None = None
    try:
        with tempfile.NamedTemporaryFile(
            mode="w", encoding="utf-8", suffix=".sql", prefix="quill-assignments-", delete=False
        ) as tmp:
            tmp.write("\n".join(statements) + "\n")
            tmp_path = Path(tmp.name)
        print(
            f"Batch {number}/{total}: {len(batch)} politiker, {body_count} nämnd/organ-kopplingar...",
            flush=True,
        )
        proc = subprocess.run(
            wrangler_args() + ["--file", str(tmp_path), "--yes"],
            cwd=REPO_ROOT / "app",  # the pinned wrangler lives in app/node_modules
            check=False,
        )
        if proc.returncode != 0:
            sys.exit(
                f"FEL: D1-skrivning misslyckades i batch {number}/{total}. "
                f"Cachen finns kvar i {CACHE_PATH}; kör skriptet igen för att försöka igen."
            )
    finally:
        if tmp_path is not None:
            tmp_path.unlink(missing_ok=True)


def verify_assignments(expected_people: int, expected_bodies: int, now_ms: int) -> None:
    payload = wrangler_json(
        "SELECT COUNT(*) AS assignments, COUNT(DISTINCT contact_id) AS public_contacts "
        "FROM public_contact_assignments "
        f"WHERE source = 'troman' AND last_scraped_at = {now_ms};"
    )
    rows = find_result_rows(payload)
    if not rows:
        sys.exit(
            f"FEL: kunde inte verifiera D1 efter skrivningen. Cachen finns kvar i {CACHE_PATH}."
        )
    actual_bodies = int(rows[0].get("assignments") or 0)
    actual_people = int(rows[0].get("public_contacts") or 0)
    print(
        f"Efterkontroll D1: {actual_people} politiker, {actual_bodies} nämnd/organ-kopplingar.",
        flush=True,
    )
    if actual_people != expected_people or actual_bodies != expected_bodies:
        sys.exit(
            "FEL: D1-efterkontrollen matchar inte skrapresultatet: "
            f"förväntade {expected_people} politiker/{expected_bodies} kopplingar, "
            f"fick {actual_people}/{actual_bodies}. Cachen lämnas kvar i {CACHE_PATH}."
        )


def write_assignments(changes: dict[str, tuple[str, set[str]]], now_ms: int) -> None:
    if not changes:
        print("Inga nämnd/organ-kopplingar att skriva.", flush=True)
        return
    items = sorted(changes.items(), key=lambda item: (item[1][0].casefold(), item[0]))
    batches = [items[i:i + BATCH_PEOPLE] for i in range(0, len(items), BATCH_PEOPLE)]
    total_bodies = sum(len(v[1]) for v in changes.values())
    print(
        f"Skriver {total_bodies} nämnd/organ-kopplingar för {len(items)} politiker "
        f"i {len(batches)} mindre D1-batchar...",
        flush=True,
    )
    for number, batch in enumerate(batches, 1):
        write_batch(batch, now_ms, number, len(batches))
    verify_assignments(len(items), total_bodies, now_ms)
    CACHE_PATH.unlink(missing_ok=True)
    print("Alla D1-batchar verifierade; backfill-cachen borttagen.", flush=True)


def remove_left_assignments(complete: list[str], now_ms: int) -> None:
    """Uppdrag som inte sågs vid en fullständig läsning av området har upphört."""
    for area_name in complete:
        counts = find_result_rows(wrangler_json(
            "SELECT COUNT(*) AS total, SUM(last_scraped_at >= "
            f"{now_ms}) AS seen FROM public_contact_assignments "
            f"WHERE source = 'troman' AND area_name = {sql_quote(area_name)};"
        ))
        total, seen = (int(counts[0].get(k) or 0) for k in ("total", "seen")) if counts else (0, 0)
        if seen < total * 0.5:
            print(f"VARNING: {area_name}: över hälften av uppdragen saknas. Inget raderas.", file=sys.stderr)
            continue
        wrangler_json(
            "DELETE FROM public_contact_assignments WHERE source = 'troman' "
            f"AND area_name = {sql_quote(area_name)} AND last_scraped_at < {now_ms};"
        )


def match_profile(page: str, area_name: str, politician_index) -> tuple[str | None, set[str]]:
    """-> (kontaktens id eller None om profilen saknas i D1, profilens nämnder)."""
    person_bodies = set(bodies(page))
    emails = email_from_page(page)
    if not person_bodies or not emails:
        return "", set()
    ids = (politician_index.get((area_name, email)) for email in emails)
    return next((i for i in ids if i), None), person_bodies


def scrape_area(region: dict, politician_index, changes) -> tuple[int, int, int, bool]:
    """Läs ett områdes profiler in i ``changes``.

    -> (personer, kopplingar, profiler utan D1-match, om allt gick att läsa).
    """
    area_name = region["namn"]
    listing = fetch(region["url"])
    base = re.match(r"(https?://[^/]+)", region["url"])
    if not listing or not base:
        return 0, 0, 0, False
    people = linked = missing = unread = 0
    for person_path in sorted(set(re.findall(r'href="(/person/[a-f0-9-]+)"', listing, re.IGNORECASE))):
        page = fetch(urljoin(base.group(1), person_path), timeout=20)
        if not page or "engagementTable" not in page:
            unread += 1
        if not page:
            continue
        contact_id, person_bodies = match_profile(page, area_name, politician_index)
        if contact_id is None:
            missing += 1
        elif contact_id:
            previous = changes.get(contact_id)
            changes[contact_id] = (area_name, person_bodies | (previous[1] if previous else set()))
            linked += len(person_bodies)
            people += 1
            time.sleep(0.05)
    return people, linked, missing, bool(linked) and not unread


def scrape_changes() -> tuple[dict[str, tuple[str, set[str]]], int, int, int, int, list[str]]:
    politician_index = load_politician_index()
    targets = [row for row in load_regioner() if row.get("typ") == "troman"]
    now_ms = int(time.time() * 1000)
    total_people = total_bodies = total_missing = 0
    changes: dict[str, tuple[str, set[str]]] = {}
    complete: list[str] = []

    print(f"{len(targets)} Troman-kommuner/regioner att läsa.", flush=True)
    for index, region in enumerate(targets, 1):
        print(f"[{index}/{len(targets)}] {region['namn']}...", flush=True)
        people, linked, missing, whole = scrape_area(region, politician_index, changes)
        if whole:
            complete.append(region["namn"])
        total_people += people
        total_bodies += linked
        total_missing += missing
        print(f"  {linked} relevanta nämnd/organ-kopplingar hittade, {missing} profiler utan D1-match", flush=True)

    save_cache(changes, now_ms, complete)
    return changes, now_ms, total_people, total_bodies, total_missing, complete


def main() -> None:
    cached = load_cache()
    if cached:
        changes, now_ms, complete = cached
        total_people = len(changes)
        total_bodies = sum(len(v[1]) for v in changes.values())
        total_missing = 0
        print(
            f"Återanvänder cache från {CACHE_PATH}: {total_people} politiker, "
            f"{total_bodies} nämnd/organ-kopplingar. Ingen omskrapning behövs.",
            flush=True,
        )
    if cached:
        # Den som tagits bort sedan cachen skrevs finns inte längre att koppla till.
        existing = set(load_politician_index().values())
        changes = {pid: change for pid, change in changes.items() if pid in existing}
    else:
        changes, now_ms, total_people, total_bodies, total_missing, complete = scrape_changes()

    write_assignments(changes, now_ms)
    remove_left_assignments(complete, now_ms)
    print(
        f"\nKlart: {total_people} personer, {total_bodies} relevanta nämnd/organ-kopplingar, "
        f"{total_missing} profiler utan D1-match.",
        flush=True,
    )


if __name__ == "__main__":
    main()

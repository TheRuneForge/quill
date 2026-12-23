#!/usr/bin/env python3
"""Synka skrapad mottagardata till D1.

Applikationsdata innehåller bara det som behövs för mottagarurvalet:
namn, e-post, politisk nivå/område och parti. Detaljerade befattningar
sparas inte i public_contacts; nämnd/organ hanteras separat.
"""

import csv
import re
import sys
import time
from concurrent.futures import ThreadPoolExecutor, as_completed
from pathlib import Path

import requests
from d1 import D1Client
from mirror import current_emails, remove_departed
from quill_common import normalize_party

RESULTAT_DIR = Path(__file__).resolve().parent.parent / "resultat"
RESULTAT_CSV = RESULTAT_DIR / "Alla_kommuner_och_regioner.csv"
MAX_WORKERS = 10

# Uppdrag som inte är politiska mottagare. De sorteras bort här, eftersom rollen
# inte sparas och därför inte kan användas för att rensa i efterhand.
IRRELEVANT_ROLE = re.compile(r"revisor|nämndem[aä]n|vigselförrätt|partnerskapsförrätt|^god man$|^gode män", re.IGNORECASE)

UPSERT_SQL = (
    "INSERT INTO public_contacts (id, name, email, area_name, area_type, party, role, last_scraped_at) "
    "VALUES (lower(hex(randomblob(11))), ?, ?, ?, ?, ?, NULL, ?) "
    "ON CONFLICT(email, area_name) DO UPDATE SET "
    "name = excluded.name, party = excluded.party, role = NULL, last_scraped_at = excluded.last_scraped_at"
)

REGION_NAMES = frozenset({
    "Region Blekinge", "Region Dalarna", "Region Gotland", "Region Gävleborg",
    "Region Halland", "Region Jämtland Härjedalen", "Region Jönköpings län",
    "Region Kalmar län", "Region Kronoberg", "Region Norrbotten", "Region Skåne",
    "Region Stockholm", "Region Sörmland", "Region Uppsala", "Region Värmland",
    "Region Västerbotten", "Region Västernorrland", "Region Västmanland",
    "Region Örebro län", "Region Östergötland", "Västra Götalandsregionen",
})


KNOWN_PARTIES = frozenset({"S", "M", "SD", "V", "C", "L", "KD", "MP", "FI", "MED", "AFS", "ÖP", "PP"})


def known_party(raw: str | None) -> str | None:
    party = normalize_party(raw)
    return party if party in KNOWN_PARTIES else None


def area_type_for(area_name: str) -> str:
    if area_name in REGION_NAMES or area_name.startswith("Region "):
        return "region"
    if area_name in ("Sveriges riksdag", "Riksdagen"):
        return "riksdag"
    if "departementet" in area_name.lower() or "regeringskansliet" in area_name.lower() or area_name == "Regeringen":
        return "regering"
    return "kommun"


def parse_csv(path: str):
    rows = []
    with open(path, newline="", encoding="utf-8") as f:
        for r in csv.DictReader(f):
            email = (r.get("email") or "").strip()
            if not email or IRRELEVANT_ROLE.search((r.get("role") or "").strip()):
                continue
            area = (r.get("area_name") or "").strip()
            rows.append(((r.get("name") or "").strip(), email.lower(), area, area_type_for(area), known_party(r.get("party"))))
    return rows


def load_rows():
    try:
        path = Path(RESULTAT_CSV).resolve(strict=True)
    except OSError:
        sys.exit(f"FEL: resultatfilen saknas. Lägg Alla_kommuner_och_regioner.csv från scrapern i {RESULTAT_DIR}.")
    root = RESULTAT_DIR.resolve()
    if path.parent != root:
        sys.exit("FEL: resultatfilen måste ligga direkt i resultatkatalogen.")
    if not path.is_file():
        sys.exit("FEL: resultatfilen är inte en vanlig fil.")
    print("Läser resultatfilen")
    return parse_csv(path)


def upsert_row(client: D1Client, row) -> tuple[bool, str]:
    name, email, area_name, area_type, party = row
    try:
        client.run(UPSERT_SQL, [name, email, area_name, area_type, party, int(time.time() * 1000)])
        return True, email
    except (requests.RequestException, RuntimeError) as err:
        return False, f"{email}: {err}"


def sync(rows) -> tuple[int, int]:
    client = D1Client()
    ok_count = fail_count = 0
    with ThreadPoolExecutor(max_workers=MAX_WORKERS) as pool:
        futures = {pool.submit(upsert_row, client, row): row for row in rows}
        for i, future in enumerate(as_completed(futures), 1):
            success, info = future.result()
            if success:
                ok_count += 1
            else:
                fail_count += 1
                print(f"FEL: {info}", file=sys.stderr)
            if i % 200 == 0:
                print(f"{i}/{len(rows)} klara ({ok_count} ok, {fail_count} fel)...")
    return ok_count, fail_count


def incomplete_areas() -> set[str] | None:
    """Områden som inte lästes helt, eller None när körningen inte har sagt något."""
    path = RESULTAT_DIR / "ofullstandiga.txt"
    return set(path.read_text(encoding="utf-8").splitlines()) if path.is_file() else None


def mirror(client: D1Client, rows, before, incomplete: set[str] | None) -> int:
    """Ta bort dem som lämnat de områden som finns i resultatfilen. Returnerar antal stoppade."""
    if incomplete is None:
        print("ofullstandiga.txt saknas, så inget raderas.", file=sys.stderr)
        return 0
    areas: dict[tuple[str, str], set[str]] = {}
    for _name, email, area_name, area_type, _party in rows:
        areas.setdefault((area_type, area_name), set()).add(email)
    return sum(
        not remove_departed(client, kind, name, emails, before[(kind, name)])
        for (kind, name), emails in areas.items()
        if name not in incomplete
    )


def main():
    rows = load_rows()
    if not rows:
        sys.exit("Inga rader hittades att synka")
    print(f"Hittade {len(rows)} mottagarrader. Synkar till D1...")
    client = D1Client()
    before = {
        (kind, name): current_emails(client, kind, name)
        for kind, name in {(row[3], row[2]) for row in rows}
    }
    ok_count, fail_count = sync(rows)
    print(f"Klart. {ok_count} synkade, {fail_count} misslyckades.")
    if not fail_count:
        fail_count = mirror(client, rows, before, incomplete_areas())
    if fail_count:
        sys.exit(1)


if __name__ == "__main__":
    main()

#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
Hämtar Sveriges riksdags 349 nuvarande ledamöter via riksdagens öppna API
(data.riksdagen.se) och synkar till D1-tabellen `public_contacts`
(area_type='riksdag', area_name='Sveriges riksdag', party ifylld).

VIKTIGT om rdlstatus-parametern: tomt/utelämnat värde ger BARA nuvarande
ledamöter (349 st). rdlstatus=tjanst ger alla ledamöter/ersättare sedan
2018 (651+ st) — märkbart tyngre svar (varje persons fulla uppdragshistorik
inkluderas) som dessutom riskerar att serverns anslutning bryts mitt i
svaret. Använd ALDRIG rdlstatus=tjanst för den här synkens syfte.

E-postadresser anges i formatet "namn[på]riksdagen.se" — byt bara ut
"[på]" mot "@".

Miljövariabler som krävs (läses ur processmiljön, se d1.py):
  CLOUDFLARE_ACCOUNT_ID
  CLOUDFLARE_API_TOKEN
  D1_DATABASE_UUID
"""

import json
import sys
import time

import requests

from d1 import D1Client

RIKSDAGEN_API = "https://data.riksdagen.se/personlista/?utformat=json"
AREA_NAME = "Sveriges riksdag"

UPSERT_SQL = (
    "INSERT INTO public_contacts (id, name, email, area_name, area_type, party, last_scraped_at) "
    "VALUES (lower(hex(randomblob(11))), ?, ?, ?, 'riksdag', ?, ?) "
    "ON CONFLICT(email, area_name) DO UPDATE SET name = excluded.name, party = excluded.party, last_scraped_at = excluded.last_scraped_at"
)


def fetch_current_members() -> list[dict]:
    # data.riksdagen.se nollställer ibland anslutningen mitt i svaret även
    # för denna lilla, korrekta fråga (oberoende av vår sida — servern
    # verkar helt enkelt instabil under belastning). Försök några gånger
    # innan vi ger upp.
    last_err = None
    for attempt in range(5):
        try:
            resp = requests.get(RIKSDAGEN_API, timeout=120)
            resp.raise_for_status()
            return resp.json()["personlista"]["person"]
        except requests.exceptions.RequestException as err:
            last_err = err
            print(f"Försök {attempt + 1}/5 misslyckades ({err}), försöker igen...", file=sys.stderr, flush=True)
            time.sleep(5)
    # last_err är satt i praktiken (loopen körs alltid fem varv), men typen är
    # Optional — och `raise None` ger ett TypeError som döljer det verkliga
    # felet just när något gått snett.
    if last_err is None:
        raise RuntimeError(f"Kunde inte hämta {RIKSDAGEN_API} efter 5 försök")
    raise last_err


def extract_email(person: dict) -> str | None:
    for u in person.get("personuppgift", {}).get("uppgift", []):
        if u.get("kod") == "Officiell e-postadress":
            raw = u["uppgift"][0] if u.get("uppgift") else None
            if raw:
                return raw.replace("[på]", "@")
    return None


def main():
    client = D1Client()

    people = fetch_current_members()
    print(f"Hittade {len(people)} nuvarande riksdagsledamöter.", flush=True)

    now_ms = int(time.time() * 1000)
    ok = fail = skipped = 0
    fetched_emails: list[str] = []
    for i, p in enumerate(people, 1):
        name = f"{p['tilltalsnamn']} {p['efternamn']}"
        party = p.get("parti") or None
        email = extract_email(p)
        if not email:
            print(f"VARNING: ingen email hittad för {name}", file=sys.stderr, flush=True)
            skipped += 1
            continue
        fetched_emails.append(email)

        try:
            client.run(UPSERT_SQL, [name, email, AREA_NAME, party, now_ms])
            ok += 1
        except (requests.RequestException, RuntimeError) as err:
            fail += 1
            print(f"FEL: {name} <{email}>: {err}", file=sys.stderr, flush=True)

        if i % 50 == 0:
            print(f"{i}/{len(people)} klara ({ok} ok, {fail} fel, {skipped} utan email)...", flush=True)

    print(f"Klart. {ok} synkade, {fail} misslyckades, {skipped} utan email.", flush=True)

    # Städa bort ledamöter som inte längre är aktuella (avgångna, ersatta)
    # — men bara om körningen i övrigt gick helt felfritt, annars riskerar
    # vi att radera giltiga rader på grund av ett tillfälligt fetch-/synkfel.
    if fail == 0 and skipped == 0 and fetched_emails:
        # One JSON parameter: D1 allows only 100 bound parameters per statement.
        cleanup_sql = "DELETE FROM public_contacts WHERE area_type = 'riksdag' AND area_name = ? AND email NOT IN (SELECT value FROM json_each(?))"
        try:
            result = client.run(cleanup_sql, [AREA_NAME, json.dumps(fetched_emails)])
            print(f"Städade bort {result['meta']['changes']} ej längre aktuella ledamöter.", flush=True)
        except (requests.RequestException, RuntimeError) as err:
            print(f"VARNING: städning misslyckades: {err}", file=sys.stderr, flush=True)

    if fail > 0 or skipped > 0:
        sys.exit(1)


if __name__ == "__main__":
    main()

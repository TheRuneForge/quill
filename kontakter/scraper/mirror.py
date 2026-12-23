"""Spegla en källa i D1: ta bort de kontakter som inte längre finns i den."""
from __future__ import annotations

import json
import sys

# Krymper en källa mer än så här beror det troligare på ett trasigt hämtningsförsök
# än på att så många har slutat, och då raderas ingenting.
MIN_KEEP_RATIO = 0.5


def current_emails(client, area_type: str, area_name: str) -> set[str]:
    """Adresserna som finns i området. Läs dem före körningens egna skrivningar."""
    rows = client.query(
        "SELECT email FROM public_contacts WHERE area_type = ? AND area_name = ?", [area_type, area_name]
    )
    return {row["email"] for row in rows}


def remove_departed(client, area_type: str, area_name: str, emails, before: set[str]) -> bool:
    """Radera dem i ``before`` vars adress inte längre finns i ``emails``.

    Anropa bara efter en fullständig hämtning. Returnerar False när skyddet
    stoppar raderingen, så att körningen kan sluta med fel.
    """
    keep = {e for e in emails if e}
    stale = sorted(before - keep)
    if not stale:
        return True
    # Nytillkomna räknas inte: en trasig hämtning kan ge många felaktiga adresser.
    if len(before) - len(stale) < len(before) * MIN_KEEP_RATIO:
        print(
            f"VARNING: {area_name}: {len(stale)} av {len(before)} skulle raderas. Inget raderas; kontrollera källan.",
            file=sys.stderr,
        )
        return False
    # One JSON parameter: D1 allows only 100 bound parameters per statement.
    client.run(
        "DELETE FROM public_contacts WHERE area_type = ? AND area_name = ? "
        "AND email IN (SELECT value FROM json_each(?))",
        [area_type, area_name, json.dumps(stale)],
    )
    print(f"{area_name}: {len(stale)} som inte längre finns i källan togs bort.")
    return True

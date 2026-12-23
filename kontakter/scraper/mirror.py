"""Spegla en källa i D1: ta bort de kontakter som inte längre finns i den."""
from __future__ import annotations

import json
import sys

# Krymper en källa mer än så här beror det troligare på ett trasigt hämtningsförsök
# än på att så många har slutat, och då raderas ingenting.
MIN_KEEP_RATIO = 0.5


def remove_departed(client, area_type: str, area_name: str, emails) -> bool:
    """Radera områdets kontakter vars adress inte finns i ``emails``.

    Anropa bara efter en fullständig hämtning. Returnerar False när skyddet
    stoppar raderingen, så att körningen kan sluta med fel.
    """
    keep = sorted({e for e in emails if e})
    params = [area_type, area_name]
    existing = client.query(
        "SELECT COUNT(*) AS n FROM public_contacts WHERE area_type = ? AND area_name = ?", params
    )[0]["n"]
    # One JSON parameter: D1 allows only 100 bound parameters per statement.
    listed = json.dumps(keep)
    stale = client.query(
        "SELECT COUNT(*) AS n FROM public_contacts WHERE area_type = ? AND area_name = ? "
        "AND email NOT IN (SELECT value FROM json_each(?))",
        [*params, listed],
    )[0]["n"]
    if not stale:
        return True
    if not keep or existing - stale < existing * MIN_KEEP_RATIO:
        print(
            f"VARNING: {area_name}: {stale} av {existing} skulle raderas. Inget raderas; kontrollera källan.",
            file=sys.stderr,
        )
        return False
    client.run(
        "DELETE FROM public_contacts WHERE area_type = ? AND area_name = ? "
        "AND email NOT IN (SELECT value FROM json_each(?))",
        [*params, listed],
    )
    print(f"{area_name}: {stale} som inte längre finns i källan togs bort.")
    return True

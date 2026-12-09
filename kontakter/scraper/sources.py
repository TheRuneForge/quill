"""Var kontaktkällorna finns.

Koden innehåller inga kontaktlistor eller källkataloger. De ligger i JSON-filer i
en egen katalog utanför repot, som pekas ut med miljövariabeln
CONTACT_SOURCES_DIR. Exempel på varje fil finns i kontakter/sources.example/.
"""
from __future__ import annotations

import json
import os
import re
import tempfile
from pathlib import Path

EXAMPLES = Path(__file__).resolve().parent.parent / "sources.example"
REPO_ROOT = Path(__file__).resolve().parents[2]


def _allowed_roots() -> tuple[str, ...]:
    return tuple(
        os.path.realpath(root)
        for root in (os.getcwd(), os.path.expanduser("~"), tempfile.gettempdir(), "/srv", "/mnt", "/media")
    )


def sources_dir() -> Path:
    value = os.environ.get("CONTACT_SOURCES_DIR", "").strip()
    if not value:
        raise SystemExit(
            "CONTACT_SOURCES_DIR är inte satt. Kopiera kontakter/sources.example/ till en "
            "egen katalog utanför repot, fyll i den och peka ut den med CONTACT_SOURCES_DIR."
        )
    if any(ord(char) < 32 or ord(char) == 127 for char in value):
        raise SystemExit("CONTACT_SOURCES_DIR innehåller kontrolltecken")
    resolved = os.path.realpath(os.path.join(os.getcwd(), os.path.expanduser(value)))
    repo = os.path.realpath(REPO_ROOT)
    examples = os.path.realpath(EXAMPLES)
    if resolved != examples and (resolved == repo or resolved.startswith(repo + os.sep)):
        raise SystemExit("CONTACT_SOURCES_DIR måste ligga utanför repot")
    for root in _allowed_roots():
        if resolved == root:
            directory = root
            break
        if resolved.startswith(root + os.sep):
            directory = resolved
            break
    else:
        raise SystemExit(
            "CONTACT_SOURCES_DIR måste ligga under arbetskatalogen, hemkatalogen, tempkatalogen, /srv, /mnt eller /media"
        )
    if not os.path.isdir(directory):
        raise SystemExit("CONTACT_SOURCES_DIR är inte en katalog")
    return Path(directory)


def load(name: str):
    if not re.fullmatch(r"[a-z][a-z0-9_-]*", name):
        raise ValueError("Ogiltigt källnamn")
    path = sources_dir() / f"{name}.json"
    if not path.is_file():
        raise SystemExit(f"Källfilen saknas: {path} (se {EXAMPLES / (name + '.json')})")
    return json.loads(path.read_text(encoding="utf-8"))

#!/bin/bash
# Kvartalsvis uppdatering av hela kontaktlistan: politiker, kyrkovalda,
# redaktionella mediekontakter och akademiska yrkeskontakter. Synkar till D1
# och uppdaterar parti där relevant.
#
# Första körningen efter riksdagsvalet 2026 bör göras tidigast 2026-10-01,
# när offentliga register hunnit börja spegla den nya mandatperioden. Därefter
# körs jobbet var 3:e månad enligt serverns scheduler/crontab.
set -e
caller_dir=$PWD
cd "$(dirname "$0")"

# Sync-/importskripten som använder D1 HTTP-API behöver sina Cloudflare-
# variabler i processmiljön. Ingen lokal sökväg antas här. Om servern använder
# en env-fil kan schedulern sätta QUILL_ENV_FILE till just den filen.
if [[ -n "${QUILL_ENV_FILE:-}" ]]; then
  # A relative path means relative to where the script was started.
  case "$QUILL_ENV_FILE" in /*) ;; *) QUILL_ENV_FILE="$caller_dir/$QUILL_ENV_FILE" ;; esac
  set -a
  source "$QUILL_ENV_FILE"
  set +a
fi

# Kontaktlistor och källkataloger ligger utanför repot (se ../sources.example/).
: "${CONTACT_SOURCES_DIR:?Sätt CONTACT_SOURCES_DIR till katalogen med dina källfiler.}"
# A relative path means relative to where the script was started, in every step.
case "$CONTACT_SOURCES_DIR" in
  "~") CONTACT_SOURCES_DIR="$HOME" ;;
  "~/"*) CONTACT_SOURCES_DIR="$HOME/${CONTACT_SOURCES_DIR#\~/}" ;;
  /*) ;;
  *) CONTACT_SOURCES_DIR="$caller_dir/$CONTACT_SOURCES_DIR" ;;
esac
export CONTACT_SOURCES_DIR

echo "=== $(date -Iseconds) Startar kvartalsvis uppdatering ==="

echo "--- Skrapar kommun/region (Playwright) ---"
# The same steps as entrypoint.sh, run directly on this machine. The result lands in ../resultat,
# where sync_to_d1.py reads it.
# One-time setup on the server (as root): pip install -r requirements.txt, then
# playwright install chromium --with-deps. Fail early if that has not been done.
command -v playwright >/dev/null || { echo "playwright is not installed; see the comment above." >&2; exit 1; }
playwright install chromium
(cd .. && OUTPUT_DIR=resultat LOG_DIR=resultat/logs python3 scraper/scraper.py)

echo "--- Synkar kommun/region till D1 ---"
python3 sync_to_d1.py

echo "--- Hämtar nämnder/styrelser från Troman ---"
if [[ ! -x ../../app/node_modules/.bin/wrangler ]]; then
  echo "Installerar låsta app-beroenden för D1-backfill..."
  npm --prefix ../../app ci --ignore-scripts --no-audit --no-fund
fi
python3 backfill_assignments.py

echo "--- Hämtar Sveriges EU-parlamentariker ---"
python3 fetch_eu_meps.py

echo "--- Hämtar riksdagens nuvarande ledamöter ---"
# Members without an address make this exit non-zero; that must not cancel the rest either.
python3 fetch_riksdagen_members.py || riksdagen_failed=1

echo "--- Synkar regeringens departement ---"
# A failed government address must not cancel the rest of the refresh; it fails the run at the end.
python3 sync_regeringen.py || regeringen_failed=1

echo "--- Hämtar Svenska kyrkans förtroendevalda (sidorna i kyrka.json) ---"
python3 fetch_kyrka.py

echo "--- Synkar nyhetsredaktionernas kontakter ---"
python3 fetch_media.py

echo "--- Synkar akademiska yrkeskontakter ---"
python3 fetch_academics.py

echo "--- Fyller i parti för kommun/region via Valmyndigheten ---"
python3 sync_party_from_val.py

echo "--- Saniterar och normaliserar D1 efter alla importer ---"
python3 sanitize_d1.py --apply

[[ -z "${regeringen_failed:-}${riksdagen_failed:-}" ]] || {
  echo "A step reported failures (sync_regeringen: ${regeringen_failed:-0}, fetch_riksdagen_members: ${riksdagen_failed:-0}); the rest of the refresh was done." >&2
  exit 1
}
echo "=== $(date -Iseconds) Klart ==="

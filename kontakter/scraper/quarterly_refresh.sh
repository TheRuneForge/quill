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
failed=()
# Ett misslyckat steg får inte stoppa de övriga; körningen slutar ändå med fel.
step() {
  local name=$1
  shift
  "$@" || failed+=("$name")
}

scrape() { (cd .. && OUTPUT_DIR=resultat LOG_DIR=resultat/logs python3 scraper/scraper.py); }
# Förra resultatet flyttas undan, så att det inte synkas om skrapningen kraschar.
if [[ -f ../resultat/Alla_kommuner_och_regioner.csv ]]; then
  mv -f ../resultat/Alla_kommuner_och_regioner.csv ../resultat/forra.csv
fi
step scraper scrape

echo "--- Synkar kommun/region till D1 ---"
step sync_to_d1 python3 sync_to_d1.py

echo "--- Hämtar nämnder/styrelser från Troman ---"
if [[ ! -x ../../app/node_modules/.bin/wrangler ]]; then
  echo "Installerar låsta app-beroenden för D1-backfill..."
  npm --prefix ../../app ci --ignore-scripts --no-audit --no-fund
fi
step backfill_assignments python3 backfill_assignments.py

echo "--- Hämtar Sveriges EU-parlamentariker ---"
step fetch_eu_meps python3 fetch_eu_meps.py

echo "--- Hämtar riksdagens nuvarande ledamöter ---"
step fetch_riksdagen_members python3 fetch_riksdagen_members.py

echo "--- Synkar regeringens departement ---"
step sync_regeringen python3 sync_regeringen.py

echo "--- Hämtar Svenska kyrkans förtroendevalda (sidorna i kyrka.json) ---"
step fetch_kyrka python3 fetch_kyrka.py

echo "--- Synkar nyhetsredaktionernas kontakter ---"
step fetch_media python3 fetch_media.py

echo "--- Synkar akademiska yrkeskontakter ---"
step fetch_academics python3 fetch_academics.py

echo "--- Fyller i parti för kommun/region via Valmyndigheten ---"
step sync_party_from_val python3 sync_party_from_val.py

echo "--- Saniterar och normaliserar D1 efter alla importer ---"
step sanitize_d1 python3 sanitize_d1.py --apply

if ((${#failed[@]})); then
  echo "Dessa steg misslyckades: ${failed[*]}. Övriga steg kördes." >&2
  exit 1
fi
echo "=== $(date -Iseconds) Klart ==="

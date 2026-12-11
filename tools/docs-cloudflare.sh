#!/bin/sh
# Builds the documentation site into <assets-dir>/docs, so the app's own Worker
# serves it under /docs. tools/deploy.sh runs it in the rendered copy.
# If <assets-dir>/_headers exists, a /docs/* rule replaces the app's CSP there
# with one that allows the site's inline scripts by hash and the inline styles
# its scripts set. The GitHub widget gets no repo stats, since connect-src
# stays at 'self'.
set -eu
dir=${1:?usage: sh tools/docs-cloudflare.sh <assets-dir>}
if ! command -v mkdocs >/dev/null 2>&1; then
  if command -v sudo >/dev/null 2>&1; then
    sudo apt-get -o Acquire::Retries=3 update
    sudo apt-get -o Acquire::Retries=3 install --yes --no-install-recommends mkdocs mkdocs-material
  else
    apt-get -o Acquire::Retries=3 update
    apt-get -o Acquire::Retries=3 install --yes --no-install-recommends mkdocs mkdocs-material
  fi
fi
node tools/docs-site.mjs
mkdocs build --clean
rm -rf "$dir/docs"
cp -r site "$dir/docs"
if [ -f "$dir/_headers" ]; then
  hashes=$(node tools/csp-hashes.mjs site)
  cat >>"$dir/_headers" <<RULE

/docs/*
  ! Content-Security-Policy
  Content-Security-Policy: default-src 'self'; script-src 'self' $hashes; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self' data:; connect-src 'self'; object-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors 'none'; upgrade-insecure-requests
RULE
fi

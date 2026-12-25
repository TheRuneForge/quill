# REPO.md

Fakta, struktur och lokala kommandon för repositoryt. Agentregler finns i `AGENTS.md`.

## Om repositoryt

Politiker Kontakt är ett webbverktyg för att skriva och skicka brev från användarens eget e-postkonto. Applikationen är en Cloudflare Worker med D1, KV, R2, köer och Durable Objects. `kontakter/` innehåller Python-verktyg för kontaktregistret.

- App: TypeScript/JavaScript, Node.js ESM och Cloudflare Workers.
- Kontaktverktyg: Python.
- Standardbranch: `main`.
- Appens paket och låsfil finns i `app/`; rotens `package.json` är en Workers Builds-installationshjälp.

## Struktur

| Sökväg | Innehåll |
|---|---|
| `app/` | Worker-applikation, tester, statiska filer och `package-lock.json`. |
| `kontakter/` | Python-baserade kontaktregisterverktyg och tester. |
| `shared/` | Delad kod och resurser. |
| `docker/`, `Dockerfile`, `compose.yaml` | Containerbygge och körning. |
| `tools/`, `scripts/` | Deploy, rendering, adresskontroll, produktionsverifiering och dokumentationsbygge, med tester. |
| `infra/` | Infrastrukturdefinitioner (migrationer). |
| `wrangler.jsonc`, `cloudflare.example.env`, `version.txt` | Worker-konfiguration, miljömall och version. |
| `docs/`, `zensical.toml`, `overrides/` | Dokumentationskällor, konfiguration och temaöverskrivningar. |
| `site-docs/` | Genereras av `node tools/docs-site.mjs`. Inte incheckad. |
| `requirements-docs.txt` | Låsta dokumentationsberoenden. |
| `.github/` | CI, dokumentation, release-please och Actions Lock. |

## Lokala kontroller

Kör från repositoryts rot om inget annat anges.

App:

```sh
npm ci --ignore-scripts --prefix app
npm run validate --prefix app
sh tools/deploy.sh cloudflare.example.env --dry-run
node --test tools/*.test.mjs
node tools/check-addresses.mjs
npm run test:coverage --prefix app
```

Kontaktverktyg (från `kontakter/`):

```sh
python3 -m venv .venv
.venv/bin/pip install -r requirements-dev.txt requests pypdf dnspython playwright
.venv/bin/python -m pytest -q --cov --cov-report=xml
```

Dokumentation:

```sh
node tools/docs-site.mjs
python3 -m venv .venv-docs
.venv-docs/bin/pip install --require-hashes -r requirements-docs.txt
.venv-docs/bin/zensical build --clean --strict
```

### Nya tystningsdirektiv

CI stoppar nya direktiv som tystar skannrar eller lintare i en PR (`.github/workflows/no-suppressions.yml`). Samma kontroll lokalt mot `origin/main` (ingen träff betyder godkänt):

```sh
P=$(sed -n "s/.*grep -Ei '\(.*\)' <<<.*/\1/p" .github/workflows/no-suppressions.yml)
git fetch origin
git diff -U0 origin/main...HEAD -- . ':!.github/workflows/no-suppressions.yml' | grep -Ei "$P" && echo "Fel: nya tystningsdirektiv" || echo "OK"
```

### Skannrar

Repositoryts filer definierar inga säkerhets-, beroende- eller hemlighetsskannrar utöver kontrollerna ovan. Skanning som körs på GitHub är inställningar utanför repositoryt och beskrivs inte här.

## Verktygskedja

Dokumentationsjobbet i CI installerar Node.js 22.22.* och Python 3.14.* från Ubuntu APT. App- och kontaktjobben installerar nodejs, npm respektive python3 utan versionslås från APT.

## Dokumentation

- Byggs med Zensical. Konfiguration och navigation ligger i `zensical.toml`.
- Hela den låsta beroendeuppsättningen ligger i `requirements-docs.txt` med exakt version och hashar för alla paket och installeras med `--require-hashes` i `.venv-docs/`. Blanda den inte med applikationens beroenden.
- Python och stödet för virtuella miljöer kommer från Ubuntu APT. Zensical är det enda PyPI-undantaget.
- Dokumentationen publiceras till GitHub Pages från `main`.
- Dokumentationskällorna sammanställs först av `node tools/docs-site.mjs` till `site-docs/`.

## Konfiguration och beroenden

- Appens beroenden hanteras i `app/package.json` och `app/package-lock.json`.
- Kontaktverktygens Python-beroenden hanteras i `kontakter/requirements-dev.txt`.
- Cloudflare-resurser och miljöplatshållare dokumenteras i `cloudflare.example.env`; lägg aldrig hemligheter i repositoryt.

## Versioner, releaser och beroenden

- release-please (`release-type: simple`, paket `quill`) uppdaterar `version.txt`, manifestet och `CHANGELOG.md`. Redigera inte `CHANGELOG.md` för hand.
- `feat:` ger minor, `fix:` ger patch och `!` eller en `BREAKING CHANGE:`-fotnot ger major. Andra typer är `docs`, `test`, `refactor`, `ci` och `chore`.
- Dependabot kontrollerar `github-actions`, `npm`, `docker`, `docker-compose` och `pip`.
- `.github/workflows/fynd-till-issues.yml` skapar och uppdaterar dagligen issues av fynd från code scanning, Dependabot och code quality. Issuen har alla detaljer om fyndet, även kodutdrag och rådata, så att det kan åtgärdas utan behörighet till säkerhetsfliken. Repot är publikt, så issuen är det också.
- `.github/workflows/actions.lock` skapas av `gh actions-lock` och redigeras inte för hand.

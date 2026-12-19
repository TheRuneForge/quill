# REPO.md

Fakta, struktur och lokala kommandon för repositoryt. Agentregler finns i `AGENTS.md`.

## Om repositoryt

Quill är ett webbverktyg för att skriva och skicka brev från användarens eget e-postkonto. Applikationen är en Cloudflare Worker med D1, KV, R2, köer och Durable Objects. `kontakter/` innehåller Python-verktyg för kontaktregistret.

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
| `tools/`, `scripts/` | Deploy, produktionsverifiering och dokumentationskällor. |
| `docs/`, `site-docs/`, `mkdocs.yml`, `zensical.toml` | Dokumentationskällor och konfiguration. |
| `requirements-docs.txt` | Låsta dokumentationsberoenden. |
| `.github/` | CI, dokumentation, release-please och Actions Lock. |

## Lokala kontroller

Kör från repositoryts rot om inget annat anges.

App:

```sh
npm ci --ignore-scripts --prefix app
npm run validate --prefix app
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

## Konfiguration och beroenden

- Appens beroenden hanteras i `app/package.json` och `app/package-lock.json`.
- Kontaktverktygens Python-beroenden hanteras i `kontakter/requirements-dev.txt`.
- Cloudflare-resurser och miljöplatshållare dokumenteras i `cloudflare.example.env`; lägg aldrig hemligheter i repositoryt.
- `CHANGELOG.md` hanteras av release-please och redigeras inte manuellt.

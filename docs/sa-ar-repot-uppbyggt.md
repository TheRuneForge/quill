# Så är repot uppbyggt

- `app/` är Workern: `app/src` (TypeScript: inloggning, brevflöde, utskickskö, bilagor, kontakter, kryptering och administration), `app/public` (gränssnittet), och `app/tests`. `wrangler.jsonc` överst är Workerns konfiguration: D1, KV, R2, kön `quill-send-jobs`, Durable Objects, en cron-trigger varje minut, loggar och spårning samt Preview-inställningarna.
- `shared/` har kod som delas av Workern och containern: kryptering, SMTP, Microsoft Graph, Resend, TOTP och indatakontroller.
- `infra/migrations/` innehåller D1-migreringarna.
- `kontakter/` är Python-verktygen som underhåller kontaktregistret (`scraper`, `verify`, `tests`).
- `tools/` har `deploy.sh`, `render.mjs`, `check-addresses.mjs` och dokumentationsverktygen; `scripts/verify-production.mjs` kontrollerar en driftsatt instans.
- `docker/` och `Dockerfile` kör appen i en container med `docker/scheduler.mjs` som ersättning för cron-triggern. `overrides/` och `zensical.toml` styr dokumentationssajten.

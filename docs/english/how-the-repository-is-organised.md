# How the repository is organised

- `app/` is the Worker: `app/src` (TypeScript: sign-in, letter flow, send queue, attachments, contacts, encryption and administration), `app/public` (the interface), and `app/tests`. `wrangler.jsonc` at the top is the configuration of the Worker: D1, KV, R2, the `quill-send-jobs` queue, Durable Objects, a cron trigger every minute, logs and traces, and the Preview settings.
- `shared/` holds code shared by the Worker and the container: encryption, SMTP, Microsoft Graph, Resend, TOTP and input checks.
- `infra/migrations/` holds the D1 migrations.
- `kontakter/` holds the Python tools that maintain the contact register (`scraper`, `verify`, `tests`).
- `tools/` has `deploy.sh`, `render.mjs`, `check-addresses.mjs` and the documentation tools; `scripts/verify-production.mjs` checks a deployed instance.
- `docker/` and `Dockerfile` run the app in a container, with `docker/scheduler.mjs` running the scheduled work there. `overrides/` and `zensical.toml` configure the documentation site.

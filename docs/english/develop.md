# Develop

Run the app checks from the repository root:

```sh
cd app
npm ci
npm test
npm run validate    # the full check before deploying
cd ..
```

A fresh checkout does not contain `.cloudflare.env`. Create your local values file and fill in the values needed by your Cloudflare configuration:

```sh
cp cloudflare.example.env .cloudflare.env
```

The file is ignored by Git. Keep secrets such as `MAIL_CRED_KEY`, `TURNSTILE_SECRET`, SMTP passwords and API keys out of it; use Worker secrets for deployed Workers and Wrangler's local secrets mechanism for local development.

Render from the repository root (not from `app/`):

```sh
node tools/render.mjs .cloudflare.env build
```

Start the local Worker and apply its local D1 migrations:

```sh
(cd build/app && npx wrangler d1 migrations apply DB --local --config ../wrangler.jsonc && npx wrangler dev --config ../wrangler.jsonc)
```

The database schema is created and updated by the files in `infra/migrations`.

`docker/entrypoint.sh` renders and starts the app from environment variables in a container, with data in `/data`. The one-time first-admin bootstrap requires `ADMIN_EMAIL` and `ADMIN_PASSWORD` (at least 12 characters), supplied as container secrets. It creates an account only when that email does not already exist; an existing account is never promoted automatically.

The contact tools:

```sh
cd kontakter
pip install -r requirements-dev.txt requests pypdf dnspython
python -m pytest -q
```

# Develop

Run the app checks from the repository root:

```fish
cd app
and npm ci
and npm test
and npm run validate    # the full check before deploying
and cd ..
```

A fresh checkout does not contain `.cloudflare.env`. Create your local values file and fill in the values needed by your Cloudflare configuration:

```fish
cp cloudflare.example.env .cloudflare.env
```

The file is ignored by Git. Keep secrets such as `MAIL_CRED_KEY`, `TURNSTILE_SECRET`, SMTP passwords and API keys out of it; use Worker secrets for deployed Workers and Wrangler's local secrets mechanism for local development.

Render from the repository root (not from `app/`):

```fish
node tools/render.mjs .cloudflare.env build
```

For local development, Wrangler reads `.dev.vars` from the directory containing the rendered `wrangler.jsonc`, which is `build/`. Keep a stable local key outside the generated directory and copy it in after rendering:

```fish
set local_vars "$HOME/.config/quill/dev.vars"
install -d -m 700 "$HOME/.config/quill"
or exit 1
if not test -f "$local_vars"
    umask 077
    printf 'MAIL_CRED_KEY=%s\n' (openssl rand -base64 32) > "$local_vars"
end
chmod 600 "$local_vars"
and install -m 600 "$local_vars" build/.dev.vars
```

Keep the same `MAIL_CRED_KEY` between local runs. Rendering replaces `build/` and removes `build/.dev.vars`, so repeat the final `install` command after every render.

The renderer deliberately excludes `node_modules`, so install the generated app dependencies after every render before running Wrangler:

```fish
cd build/app
and npm ci --ignore-scripts
and cd ../..
```

Start the local Worker and apply its local D1 migrations:

```fish
cd build/app
and npx wrangler d1 migrations apply DB --local --persist-to ../../.wrangler --config ../wrangler.jsonc
and npx wrangler dev --persist-to ../../.wrangler --config ../wrangler.jsonc
```

Stop the local server with Ctrl+C, then run `cd ../..` to return to the repository root.

Both Wrangler commands use the same ignored `.wrangler/` directory at the repository root, outside `build/`. Local D1 and KV data therefore survives when you render the directory again.

The database schema is created and updated by the files in `infra/migrations`.

`docker/entrypoint.sh` renders and starts the app from environment variables in a container, with data in `/data`. The one-time first-admin bootstrap requires `ADMIN_EMAIL` and `ADMIN_PASSWORD` (at least 12 characters), supplied as container secrets. It creates an account only when that email does not already exist; an existing account is never promoted automatically.

The contact tools:

```fish
cd kontakter
and python3 -m venv .venv
and .venv/bin/python -m pip install -r requirements-dev.txt requests pypdf dnspython playwright
and .venv/bin/python -m pytest -q
```

# Politiker Kontakt

A web tool for writing letters to politicians, agencies and newsrooms from your own e-mail account. Letters go out through SMTP, Microsoft Graph or Resend, and recipient data and credentials are encrypted.

The app is a Cloudflare Worker (in `app/`) with D1, KV, R2, queues and Durable Objects. All settings are `__NAME__` placeholders, so nothing specific to an environment is committed: your own values stay in a file git ignores or in Cloudflare build variables. `kontakter/` holds Python tools that maintain the contact registry.

## Run your own copy

There are three ways, and they all end in the same app. Pick one.

| Way | You need | Runs on |
|---|---|---|
| [Docker](#docker) | Docker | Your own machine or server |
| [From your computer](#from-your-computer) | Node.js 24, a Cloudflare account | Cloudflare |
| [Cloudflare Workers Builds](#cloudflare-workers-builds) | A GitHub or GitLab account, a Cloudflare account | Cloudflare, on every push to `main` |

A GitHub or GitLab account is only needed for the last one. For the first two, download the source as a ZIP file or clone it.

### Docker

```sh
docker compose up -d
```

```sh
docker compose logs
```

Open <http://localhost:8787>. The page leads to the [setup wizard](#the-setup-wizard), which asks for the setup code. The code is in the log from the second command and works only until the first administrator exists. Nothing has to be configured before the first start.

All data, including generated keys, is kept in the `data` volume, so back that volume up. Without mail settings new accounts are verified directly.

If you would rather control values from `compose.yaml`, put them in a file named `.env` next to it (git ignores it). A value set that way wins over the wizard and cannot be changed there. These are read: `PUBLIC_HOST`, `SETUP_CODE`, `SYSTEM_FROM_ADDRESS`, `SYSTEM_SMTP_HOST`, `SYSTEM_SMTP_PORT`, `SYSTEM_SMTP_USER`, `SYSTEM_SMTP_PASSWORD`, `RESEND_API_KEY`, `TURNSTILE_SITE_KEY` and `TURNSTILE_SECRET`. With `ADMIN_EMAIL` and `ADMIN_PASSWORD` (at least 12 characters, no single quote, `$` or backslash) the administrator is created on the first visit instead of in the wizard.

The port is published on this machine only. To reach the app from other machines, put a reverse proxy with HTTPS in front of it. The proxy must pass the original `Host` header on. `BIND_ADDRESS=0.0.0.0` publishes the port on every network interface without encryption, so use that on a trusted network only. Use Docker Engine 28.3.3 or later; older versions let other hosts on the same network reach ports published on 127.0.0.1.

### Your values on Cloudflare

The two Cloudflare ways use the same values. They are listed in `cloudflare.example.env`. None of them is needed to get started, and the address, mail, spam protection and Google or Microsoft sign-in can be set in the [setup wizard](#the-setup-wizard):

| Name | Value |
|---|---|
| `PUBLIC_HOST` | Optional. A custom domain for the app, for example `letters.example.com`; the domain must be in your Cloudflare account. Left empty, the app is reached on its `workers.dev` address. |
| `D1_DATABASE_NAME`, `D1_DATABASE_ID` | Name and ID of your D1 database. With Workers Builds only the name is used (default `quill`) and the ID is found by `tools/setup.mjs`. |
| `KV_SESSIONS_ID` | ID of the KV namespace that holds the sessions. With Workers Builds it is found by the title `quill-SESSIONS`. |
| `TURNSTILE_SITE_KEY` | Site key of a Turnstile widget. |
| `TURNSTILE_HOSTNAMES` | The host names the widget is allowed on, comma separated; normally the same as `PUBLIC_HOST`. |
| `SYSTEM_FROM_ADDRESS` | The sender of verification and password mails. |
| `SYSTEM_SMTP_HOST`, `SYSTEM_SMTP_PORT`, `SYSTEM_SMTP_USER` | Optional. The SMTP server those mails go through; leave empty when you use Resend. |
| `FEEDBACK_NOTIFY_EMAIL` | Optional. Where feedback from users is sent. |
| `OAUTH_GOOGLE_CLIENT_ID`, `OAUTH_MICROSOFT_CLIENT_ID` | Optional. Client IDs that let users connect a Google or Microsoft mail account. |
| `THEME_KEY_PREFIX` | Name used for the theme setting in the browser, for example `quill`. |
| `THEME_COOKIE_DOMAIN` | Optional. A parent domain to share the theme setting with your other sites. |
| `SITE_FAMILY` | Name shown for the default theme. |
| `DONATION_HTML` | Optional. HTML shown where the app asks for support. |
| `ADMIN_EMAIL` | Optional. If you also want to sign in to `/admin` through Cloudflare Access: the address let in (comma separated for several). Workers Builds then creates the Access application. When deploying from your computer you create it yourself for `/admin` with an allow policy for the address and put its team domain and audience tag in `ACCESS_TEAM_DOMAIN` and `ACCESS_AUD`. |
| `ACCESS_TEAM_DOMAIN`, `ACCESS_AUD` | Written by `tools/setup.mjs` when it creates the Access application. Leave them empty; without them the Access sign-in is off. |

The commands below are only for deploying from your computer; Workers Builds creates what is missing by itself (see [below](#cloudflare-workers-builds)). They need Node.js, and each step can also be done in the Cloudflare dashboard.

Do this once, before the first deploy. The first two commands print the IDs for the table above:

```sh
npx wrangler d1 create quill
```

```sh
npx wrangler kv namespace create SESSIONS
```

```sh
npx wrangler r2 bucket create quill-attachments
```

```sh
npx wrangler queues create quill-send-jobs
```

Also create a Turnstile widget for `PUBLIC_HOST` in the Cloudflare dashboard and note its site key and secret key, turn on Email Routing for the domain (the Worker has a `send_email` binding), and, to deploy from your computer, create an API token from the "Edit Cloudflare Workers" template with the permissions Account: D1: Edit and Account: Queues: Edit added. The token is the value of `CLOUDFLARE_API_TOKEN` in `.cloudflare.env`.

And this once, after the first deploy. Each command asks for the value; the secrets stay in place across later deploys:

```sh
npx wrangler secret put MAIL_CRED_KEY --name quill
```

```sh
npx wrangler secret put TURNSTILE_SECRET --name quill
```

```sh
npx wrangler secret put RESEND_API_KEY --name quill
```

`MAIL_CRED_KEY` encrypts the stored mail credentials; create it with `openssl rand -base64 32`, keep a copy and never change it. `TURNSTILE_SECRET` is the secret key of the widget. For mail, set either `RESEND_API_KEY` or `SYSTEM_SMTP_PASSWORD`. `OAUTH_GOOGLE_CLIENT_SECRET` and `OAUTH_MICROSOFT_CLIENT_SECRET` are set the same way if you use them.

Then add the setup code as a secret and open the app. The code must be long and random (at least 16 characters); create it with `openssl rand -base64 32`:

```sh
npx wrangler secret put SETUP_CODE --name quill
```

The tables are created and updated by the files in `infra/migrations` on every deploy.

### From your computer

```sh
cp cloudflare.example.env .cloudflare.env
```

Fill in `.cloudflare.env` (git ignores every `*.env` file except the example), sign in once and deploy:

```sh
npx wrangler login
```

```sh
sh tools/deploy.sh .cloudflare.env
```

Run the last command again whenever you want to deploy a newer version. `tools/deploy.sh` fills the values into a temporary copy, builds the documentation into `/docs` if python3 is installed, applies new database migrations, deploys the copy and removes it. Extra arguments go to `wrangler deploy`; `sh tools/deploy.sh .cloudflare.env --dry-run` builds without touching the database or uploading. If `.cloudflare.env` also has the lines `CLOUDFLARE_API_TOKEN=...` and `CLOUDFLARE_ACCOUNT_ID=...`, they are used and `wrangler login` is not needed; if either of the two is already exported in your shell, that value wins over the file.

### Cloudflare Workers Builds

Cloudflare builds and publishes the app by itself every time something lands on `main`; there is no deploy workflow in GitHub Actions. You do not need to know how. Follow these steps once and the rest happens on its own.

**What you do once**

1. In the Cloudflare dashboard choose Workers & Pages → Create → Import a repository, pick your copy of this repository and name the Worker `quill`. Leave the root directory as `/`.
2. Under Settings → Builds, type these two commands (copy them exactly):
   - Build command: `npm ci --ignore-scripts --prefix app && npm test --prefix app`
   - Deploy command: `node tools/setup.mjs`
3. Under Settings → Builds → Variables add `NODE_VERSION` = `26` so the tests run on the same Node version as CI. If you want a custom domain, add `PUBLIC_HOST` too. The other names in the table above are optional. None of these values is secret.
4. Under Settings → Builds → API token pick your own **user** token (My Profile → API Tokens; account-owned tokens do not work with Workers Builds) with Workers Scripts: Edit, Workers KV Storage: Edit, Workers R2 Storage: Edit, Queues: Edit, D1: Edit, Access: Apps and Policies: Edit, Access: Organizations, Identity Providers, and Groups: Read, Workers Builds Configuration: Edit and, for the custom domain, Workers Routes: Edit (zone). The token Cloudflare creates by itself lacks D1 and Queues, so the build would stop at the first resource.
5. Under Settings → Builds → Branch control turn on Enable Preview Builds, so every pull request gets a test build. Give previews a separate build token with read permissions only, because the code of a preview comes from the pushed branch.
6. Switch on R2 once in the dashboard (R2). That cannot be done through the API.
7. After the first build: under the Worker's Settings → Variables and Secrets add the secret `SETUP_CODE` (at least 16 random characters) and open the app. The page leads to the setup wizard.

**What happens by itself**

- The settings of the Worker itself, such as the database, queue, schedule, logs, traces and error reports (Observability), the Preview settings and the custom domain, are written in `wrangler.jsonc` at the top of the repository. Every deploy and every Preview applies that file, so you never click them together in the dashboard, and a copy of the repository behaves exactly like the original. Each setting in the file has a short comment and a link to Cloudflare's manual. To change one, edit the file and let it land on `main`; a change made by hand in the dashboard is overwritten by the next deploy.
- `package.json` and `package-lock.json` at the top hold nothing but a start-up step: on a branch other than `main`, Workers Builds runs it to install the app's packages, so a Preview can be built without any command typed in the dashboard.
- The `previews` block applies to Worker Previews (test copies of the Worker for a branch). A Preview has no database, bucket or queue and cannot touch production data. It still builds and starts, which is what the status check "Workers Builds: quill" on a pull request verifies. It has its own logs and traces under its Observability tab.
- On any branch other than `main` (pull requests) the script only does a dry run: it reads, builds with `wrangler deploy --dry-run` and creates, migrates and deploys nothing. The build fails if the dry run fails, so Cloudflare can be a required status check.
- On every build the script makes the build command and the deploy command (`node tools/setup.mjs`) the same for production and for previews, through the Builds API (see below). So steps 2 and 5 are only needed the first time; after that the script keeps the commands in line.

What the Deploy command does (`tools/setup.mjs`; Workers Builds supplies the token as `CLOUDFLARE_API_TOKEN`):

1. Finds the account through the API (set `CLOUDFLARE_ACCOUNT_ID` if the token sees several accounts and none holds the Worker yet).
2. Looks up each resource by name and reuses it: D1 database `D1_DATABASE_NAME` (default `quill`), KV namespace titled `quill-SESSIONS` (the title `wrangler kv namespace create SESSIONS` gives), R2 bucket `quill-attachments` and queue `quill-send-jobs`. The last two names are fixed on purpose: they are conventions of the app, written in `wrangler.jsonc`, not values tied to an account, and a test checks that the script and the config agree. Only what does not exist is created. Nothing is ever deleted, renamed, emptied or recreated.
3. If both `PUBLIC_HOST` and `ADMIN_EMAIL` are set and Zero Trust exists: finds or creates the Cloudflare Access application `quill-setup`, which lets only `ADMIN_EMAIL` reach `/admin`, `/setup` and `/api/setup/*`, and writes its team domain and audience tag into the Worker's variables (`ACCESS_TEAM_DOMAIN`, `ACCESS_AUD`). An existing `quill-setup` is used only when its policy is an allowlist of `ADMIN_EMAIL`; missing paths are then added. Without the prerequisites, the permission or the policy the step is skipped with a message, the Access sign-in to `/admin` is off and the deploy goes on. The setup wizard is not affected; `SETUP_CODE` protects it.
4. Hands the IDs it found to `tools/deploy.sh`, which fills every `__NAME__` placeholder (through `tools/render.mjs`) into a temporary copy, builds `/docs`, applies pending D1 migrations with `wrangler d1 migrations apply DB --remote` against that copy's database, deploys it and removes it. If python3 with venv is missing in the build image the site is deployed without `/docs`.
5. After the deploy, makes the Workers Builds commands match this page (build command and `node tools/setup.mjs` as deploy command, for production and for previews), changing only what differs. A missing permission only prints a message. Whether previews are on stays your choice; the script says when they are off.
6. Creates the Worker secret `MAIL_CRED_KEY` (32 random bytes) if it does not exist. An existing key is never replaced or printed.

First administrator: open `https://PUBLIC_HOST/admin`. Access asks you to sign in with your Cloudflare account. The Worker itself verifies the Access assertion's signature, issuer, audience and expiry, and signs in only an address listed in `ADMIN_EMAIL`; the administrator account is created on the first visit, without a password. The session lasts 24 hours, like the Access session. If an ordinary account with that address already exists and there is no administrator yet, it is removed with all its data, because whoever registered it may never have owned the address and may have linked their own sign-in, API keys or mail credentials to it; the administrator account is then created. If an administrator already exists the account is left alone for you to review. An existing administrator account keeps its password. Changing a password deletes the account's API keys.

If the Worker is already deployed, the script compares the database and namespace it found with the ones the Worker is bound to and stops, creating nothing, if they differ. An installation whose resources have other names sets the build variables `D1_DATABASE_ID` and `KV_SESSIONS_ID` once; they are then looked up by ID and must exist.

Check what would happen without changing anything, from your computer:

```sh
CLOUDFLARE_API_TOKEN=... PUBLIC_HOST=letters.example.com node tools/setup.mjs --check
```

Choices worth knowing:

- No settings are saved in KV. The build variables stay in Workers Builds across builds, and the discovered values (the IDs and the Access application) are looked up again each time; an existing Access application is reused (only missing wizard and admin paths are added to it, and only when its policy is an allowlist of `ADMIN_EMAIL`), so a build never depends on stored state.
- The cron trigger `* * * * *` stays in `wrangler.jsonc` and is applied by `wrangler deploy`. The Worker's `scheduled` handler runs every minute to queue pending sends, resume account deletions, prune visits and enforce letter retention; without it letters would not be sent. The Durable Object migration (`v1`, `CredentialRateLimiter`) also stays in that file.
- The script handles one secret, `MAIL_CRED_KEY`, as described. Set `TURNSTILE_SECRET` and the OAuth client secrets with `wrangler secret put`, as above, or under the Worker's Settings → Variables and Secrets; mail settings can be saved in the setup wizard instead of `RESEND_API_KEY` or `SYSTEM_SMTP_PASSWORD`. Deploys keep all of them. No token, secret or value is printed by the script or written to a tracked file.

### The setup wizard

The wizard is at `/setup`, in Docker and on Cloudflare. Until the first administrator exists the front page leads there and no account can be created any other way.

1. **Administrator.** You enter the setup code (`SETUP_CODE`), your e-mail address and a password of at least 12 characters. It does not work without the right code, so nobody can get there before you. An existing account is never promoted. The address you reached the app on is saved, so that links in mails work.
2. **Address, spam protection and sign-in.** Your own host name, the Turnstile keys, and client ID and secret for Google and Microsoft. On Cloudflare no new accounts can be created until Turnstile is set.
3. **Mail.** SMTP (tested before it is saved) or a Resend key, and an optional address for feedback.

Everything is stored encrypted in the database and applies within a minute. Values set as an environment variable or secret win. To change settings, open `/setup` again while signed in as an administrator; empty fields keep what is saved.

If you have also set up Cloudflare Access (see `ADMIN_EMAIL` above), `https://your-address/admin` signs in an address listed there. The administrator account is created on the first visit, without a password, and an ordinary account with the same address is then removed with all its data if there is no administrator yet. An account with 2FA is asked for the code.

The old Deploy workflow used these repository secrets, which are now unused and can be deleted when you are ready: `CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_ACCOUNT_ID`, `PUBLIC_HOST`, `SYSTEM_FROM_ADDRESS`, `TURNSTILE_SITE_KEY`, `TURNSTILE_HOSTNAMES`, `D1_DATABASE_NAME`, `D1_DATABASE_ID`, `KV_SESSIONS_ID`, `SYSTEM_SMTP_HOST`, `SYSTEM_SMTP_PORT`, `SYSTEM_SMTP_USER`, `FEEDBACK_NOTIFY_EMAIL`, `OAUTH_GOOGLE_CLIENT_ID`, `OAUTH_MICROSOFT_CLIENT_ID`, `THEME_KEY_PREFIX`, `THEME_COOKIE_DOMAIN`, `SITE_FAMILY` and `DONATION_HTML`. Copy the non-secret ones to the build variables first.

## The contact register

The scripts in `kontakter/` fetch public contact details and mirror them in D1: whoever is no longer in a source is removed. If a source shrinks to less than half, nothing is deleted, because that usually means the fetch is broken. Run them once a quarter.

The source lists live outside the repository (see `kontakter/sources.example/`). The registers of municipalities and regions can be found automatically; areas without a match are listed in `saknas.txt` and filled in by hand:

```sh
mkdir -p ~/quill-sources
CONTACT_SOURCES_DIR=~/quill-sources python3 kontakter/scraper/discover_sources.py
```

The whole refresh is run with `kontakter/scraper/quarterly_refresh.sh`. It needs `CONTACT_SOURCES_DIR` and, to write to D1, the variables `CLOUDFLARE_ACCOUNT_ID`, `CLOUDFLARE_API_TOKEN` and `D1_DATABASE_ID`. Put them in a file outside the repository and point to it with `QUILL_ENV_FILE`. Give the token the D1: Edit permission only.

## Develop

```sh
cd app
npm ci
npm test
npm run validate    # the full check before deploying
```

To try it locally without Docker, render a copy with your values and start it:

```sh
node tools/render.mjs .cloudflare.env build
```

Secrets such as `MAIL_CRED_KEY` do not belong in the values file; set them with `wrangler secret put` or as container environment variables. The database is created by the files in `infra/migrations`.

`docker/entrypoint.sh` renders and starts the app in a container, with data in `/data`.

```sh
(cd build/app && npx wrangler d1 migrations apply DB --local --config ../wrangler.jsonc && npx wrangler dev --config ../wrangler.jsonc)
```

The contact tools:

```sh
cd kontakter
pip install -r requirements-dev.txt requests pypdf dnspython
python -m pytest -q
```

## How the repository is organised

- `app/` is the Worker: `app/src` (TypeScript: sign-in, letter flow, send queue, attachments, contacts, encryption and administration), `app/public` (the interface), and `app/tests`. `wrangler.jsonc` at the top is the configuration of the Worker: D1, KV, R2, the `quill-send-jobs` queue, Durable Objects, a cron trigger every minute, logs and traces, and the Preview settings.
- `shared/` holds code shared by the Worker and the container: encryption, SMTP, Microsoft Graph, Resend, TOTP and input checks.
- `infra/migrations/` holds the D1 migrations.
- `kontakter/` holds the Python tools that maintain the contact register (`scraper`, `verify`, `tests`).
- `tools/` has `deploy.sh`, `render.mjs`, `check-addresses.mjs` and the documentation tools; `scripts/verify-production.mjs` checks a deployed instance.
- `docker/` and `Dockerfile` run the app in a container, with `docker/scheduler.mjs` running the scheduled work there. `overrides/` and `zensical.toml` configure the documentation site.

## Continuous integration

| Workflow | Runs on | What it does |
|---|---|---|
| `ci.yml` | pull requests targeting `main` | Runs app validation and tests, tool and Python tests, and coverage reporting |
| `docs.yml` | `main`, manual run | Builds the documentation with Zensical in an isolated Python environment and publishes it to GitHub Pages from `main` |

Workflow action references use their selected release tags; resolved commit SHAs are recorded in `.github/workflows/actions.lock`. Merging uses GitHub squash auto-merge; no merge queue is used.

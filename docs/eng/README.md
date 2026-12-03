# Quill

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
ADMIN_EMAIL='you@example.com' docker compose up -d
```

Open <http://localhost:8787> and register with that address; within a minute the account becomes the administrator. All data, including a generated encryption key, is kept in the `data` volume, so back that volume up. Without mail settings new accounts are verified directly. To have the app send verification and password mails, also set `SYSTEM_FROM_ADDRESS` together with either `RESEND_API_KEY` or `SYSTEM_SMTP_HOST`, `SYSTEM_SMTP_PORT`, `SYSTEM_SMTP_USER` and `SYSTEM_SMTP_PASSWORD`. Set `PUBLIC_HOST` to the host name the app is reached on; the links in those mails use it. Instead of typing the values on the command line you can put them in a file named `.env` next to `compose.yaml`; git ignores it.

The port is published on this machine only. To reach the app from other machines, put a reverse proxy with HTTPS in front of it; `BIND_ADDRESS=0.0.0.0` publishes the port on every network interface without encryption, so use that on a trusted network only. Use Docker Engine 28.3.3 or later; older versions let other hosts on the same network reach ports published on 127.0.0.1.

### Your values on Cloudflare

The two Cloudflare ways use the same values. They are listed in `cloudflare.example.env`:

| Name | Value |
|---|---|
| `PUBLIC_HOST` | The host name the app is served on, for example `letters.example.com`. The domain must be in your Cloudflare account. |
| `D1_DATABASE_NAME`, `D1_DATABASE_ID` | Name and ID of your D1 database. With Workers Builds only the name is used (default `quill`) and the ID is found by `tools/setup.mjs`. |
| `KV_SESSIONS_ID` | ID of the KV namespace that holds the sessions. With Workers Builds it is found by the title `quill-SESSIONS`. |
| `ADMIN_EMAIL`, `CF_ACCESS_TEAM_DOMAIN`, `CF_ACCESS_AUD` | Optional. Found and set by `tools/setup.mjs` when empty: the address allowed to claim the first administrator account (the account's Super Administrator; several addresses separated by commas), the Zero Trust team domain and the Access application's AUD. A value you set yourself is kept. |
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
| `ADMIN_EMAIL` | Workers Builds only. The address allowed through Cloudflare Access to the setup wizard (comma separated for several). Not rendered into the app. |
| `ACCESS_TEAM_DOMAIN`, `ACCESS_AUD` | Written by `tools/setup.mjs` when it creates the Access application. Leave them empty; without them the setup wizard is off. |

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

Deploying from your computer does not create an Access application, so the setup wizard is off. Register in the app and make your account the administrator:

```sh
npx wrangler d1 execute quill --remote --command "UPDATE accounts SET is_admin = 1 WHERE email = 'you@example.com'"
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

Deployment is done by Cloudflare itself on every push to `main`; there is no deploy workflow in GitHub Actions. In the Cloudflare dashboard, create a Worker named `quill` from your repository (Workers & Pages → Create → Import a repository), root directory `/`. Then set, under Settings → Builds:

- Build command: `npm ci --prefix app && npm test --prefix app`
- Deploy command: `node tools/setup.mjs`
- Build variables: `PUBLIC_HOST` and `ADMIN_EMAIL` (both required for the setup wizard) and the other names from the table above that you use: `SYSTEM_FROM_ADDRESS`, `TURNSTILE_SITE_KEY`, `TURNSTILE_HOSTNAMES`, `SYSTEM_SMTP_*`, `FEEDBACK_NOTIFY_EMAIL`, `OAUTH_*_CLIENT_ID`, `THEME_*`, `SITE_FAMILY`, `DONATION_HTML`. Add `NODE_VERSION` = `26` so the tests run on the Node version CI uses. None of these values is secret.
- API token: pick your own **user** token (My Profile → API Tokens; account-owned tokens do not work with Workers Builds) under Settings → Builds → API token, with Workers Scripts: Edit, Workers KV Storage: Edit, Workers R2 Storage: Edit, Queues: Edit, D1: Edit, Access: Apps and Policies: Edit, Access: Organizations, Identity Providers, and Groups: Read, Workers Builds Configuration: Edit and, for the custom domain, Workers Routes: Edit (zone). The token Cloudflare creates by itself lacks D1 and Queues, so the build would stop at the first resource.
- Settings → Build → Branch control: turn on Enable Preview Builds and give previews a separate build token with read permissions only (the code of a preview build comes from the pushed branch). That is the only setting you make by hand besides the first Build and Deploy commands: on every build the script sets the build and deploy commands for production and for previews through the Builds API (see below). On any branch other than `main` (pull requests and the merge queue) the script only does a dry run: it reads, builds with `wrangler deploy --dry-run` and creates, migrates and deploys nothing. The build fails if the dry run fails, so Cloudflare can be a required status check (see `docs/agents/repository-automation.md`).
- R2 must have been enabled once in the dashboard (R2); that cannot be done through the API.

What the Deploy command does (`tools/setup.mjs`; Workers Builds supplies the token as `CLOUDFLARE_API_TOKEN`):

1. Finds the account through the API (set `CLOUDFLARE_ACCOUNT_ID` if the token sees several accounts and none holds the Worker yet).
2. Looks up each resource by name and reuses it: D1 database `D1_DATABASE_NAME` (default `quill`), KV namespace titled `quill-SESSIONS` (the title `wrangler kv namespace create SESSIONS` gives), R2 bucket `quill-attachments` and queue `quill-send-jobs`. The last two names are fixed on purpose: they are conventions of the app, written in `app/wrangler.jsonc`, not values tied to an account, and a test checks that the script and the config agree. Only what does not exist is created. Nothing is ever deleted, renamed, emptied or recreated.
3. Finds or creates the Cloudflare Access application `quill-setup`, which lets only `ADMIN_EMAIL` reach `/setup` and `/api/setup/*`, and writes its team domain and audience tag into the Worker's variables (`ACCESS_TEAM_DOMAIN`, `ACCESS_AUD`). If Zero Trust is not set up, `ADMIN_EMAIL` is missing, an existing `quill-setup` has a policy that is not an allowlist of `ADMIN_EMAIL` or does not cover `PUBLIC_HOST`, the step is skipped with a message and the setup wizard stays off. If the token lacks the Access permissions or the Access API cannot be reached, the step is skipped with a message and the Worker keeps its existing `ACCESS_TEAM_DOMAIN` and `ACCESS_AUD`; the wizard stays off only if it has none. The deploy goes on in every case.
4. Hands the IDs it found to `tools/deploy.sh`, which fills every `__NAME__` placeholder (through `tools/render.mjs`) into a temporary copy, builds `/docs`, applies pending D1 migrations with `wrangler d1 migrations apply DB --remote` against that copy's database, deploys it and removes it. If python3 with venv is missing in the build image the site is deployed without `/docs`.
5. After the deploy, makes the Workers Builds commands match this page (build command, and `node tools/setup.mjs` as deploy command for production and for previews), changing only what differs. A missing permission only prints a message. Whether previews are on stays your choice; the script says when they are off.
6. Creates the Worker secret `MAIL_CRED_KEY` (32 random bytes) if it does not exist. An existing key is never replaced or printed.

4. Prepares the first administrator before anything is deployed: takes the address from the account's Super Administrator (not from invited members with limited roles), fetches the Zero Trust team domain and reuses the Access application "Quill admin" for `PUBLIC_HOST/admin`, `/admin/*` and `/api/admin/*`, or creates it if it is missing. The values go to step 3 as `ADMIN_EMAIL`, `CF_ACCESS_TEAM_DOMAIN` and `CF_ACCESS_AUD`. If the token lacks the permission (Account Settings: Read, Access: Apps and Policies: Edit) or there is no Super Administrator, the step is skipped with a message and the deploy continues.

First administrator: open `https://PUBLIC_HOST/admin`. Access asks you to sign in with your Cloudflare account. The Worker itself verifies the Access assertion's signature, issuer, audience and expiry, and signs in only an address listed in `ADMIN_EMAIL`; the administrator account is created on the first visit, without a password. The session lasts 24 hours, like the Access session. If an ordinary account with that address already exists and there is no administrator yet, it is removed with all its data, because whoever registered it may never have owned the address and may have linked their own sign-in, API keys or mail credentials to it; the administrator account is then created. If an administrator already exists the account is left alone for you to review. An existing administrator account keeps its password.

4. Prepares the first administrator before anything is deployed: takes the address from the account's Super Administrator (not from invited members with limited roles), fetches the Zero Trust team domain and reuses the Access application "Quill admin" for `PUBLIC_HOST/admin`, `/admin/*` and `/api/admin/*`, or creates it if it is missing. The values go to step 3 as `ADMIN_EMAIL`, `CF_ACCESS_TEAM_DOMAIN` and `CF_ACCESS_AUD`. If the token lacks the permission (Account Settings: Read, Access: Apps and Policies: Edit) or there is no Super Administrator, the step is skipped with a message and the deploy continues.

First administrator without Access: open `https://PUBLIC_HOST/setup`. The page shows the address from `ADMIN_EMAIL` and a password made in the browser, shown only then; the browser or password manager offers to save it when you press the button. The button creates the administrator account (no e-mail confirmation) and signs you in. The page works only while no administrator exists and then closes for good. If an account already uses the address the page leaves it alone and refuses; use the Access route below then. Until the administrator exists the front page and `/admin` lead here, and nobody can register the owner's address. Whoever opens the page first gets the account, so open it right after the deploy.

With Access: open `https://PUBLIC_HOST/admin`. Access asks you to sign in with your Cloudflare account. The Worker itself verifies the Access assertion's signature, issuer, audience and expiry, and signs in only an address listed in `ADMIN_EMAIL`; the administrator account is created on the first visit, without a password. The session lasts 24 hours, like the Access session. If an ordinary account with that address already exists and there is no administrator yet, it is removed with all its data, because whoever registered it may never have owned the address and may have linked their own sign-in, API keys or mail credentials to it; the administrator account is then created. If an administrator already exists the account is left alone for you to review. An existing administrator account keeps its password.

If the Worker is already deployed, the script compares the database and namespace it found with the ones the Worker is bound to and stops, creating nothing, if they differ. An installation whose resources have other names sets the build variables `D1_DATABASE_ID` and `KV_SESSIONS_ID` once; they are then looked up by ID and must exist.

Check what would happen without changing anything, from your computer:

```sh
CLOUDFLARE_API_TOKEN=... PUBLIC_HOST=letters.example.com node tools/setup.mjs --check
```

Choices worth knowing:

- No settings are saved in KV. The build variables stay in Workers Builds across builds, and the discovered values (the IDs, the administrator address and the Access application) are looked up again each time; an existing Access application is reused and never changed, so a build never depends on stored state.
- The cron trigger `* * * * *` stays in `app/wrangler.jsonc` and is applied by `wrangler deploy`. The Worker's `scheduled` handler runs every minute to queue pending sends, resume account deletions, prune visits and enforce letter retention; without it letters would not be sent. The Durable Object migration (`v1`, `CredentialRateLimiter`) also stays in that file.
- The script handles one secret, `MAIL_CRED_KEY`, as described. Set `TURNSTILE_SECRET` and the OAuth client secrets with `wrangler secret put`, as above, or under the Worker's Settings → Variables and Secrets; mail settings can be saved in the setup wizard instead of `RESEND_API_KEY` or `SYSTEM_SMTP_PASSWORD`. Deploys keep all of them. No token, secret or value is printed by the script or written to a tracked file.

### The setup wizard

With Workers Builds the front page leads to `/setup` until an administrator exists, on every build, so a fresh install needs no command line. The wizard sits behind Cloudflare Access and checks the Access token itself, so it also stays closed if the Access application is missing. It:

1. Creates the first administrator and signs them in. The address must be the one that signed in through Access, and an account that already exists is never promoted. Mail settings can be saved only by a signed-in administrator.
2. Shows the address the app was built for (`PUBLIC_HOST`) next to the one you reached it on, and warns when they differ. The host is fixed at build time and is changed in the build variables.
3. Saves the mail settings for verification and password mails (SMTP, which is tested before it is saved, or a Resend key) and an optional feedback address. They are stored encrypted in the database, apply within a minute and never override a value set in the build.

After the first administrator exists the wizard answers only a signed-in administrator who also passes Access. Run it again at `/setup` to change the mail settings. Docker and a deploy from your computer have no Access application, so the wizard is off there; use `ADMIN_EMAIL` in Docker as described above.

The old Deploy workflow used these repository secrets, which are now unused and can be deleted when you are ready: `CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_ACCOUNT_ID`, `PUBLIC_HOST`, `SYSTEM_FROM_ADDRESS`, `TURNSTILE_SITE_KEY`, `TURNSTILE_HOSTNAMES`, `D1_DATABASE_NAME`, `D1_DATABASE_ID`, `KV_SESSIONS_ID`, `SYSTEM_SMTP_HOST`, `SYSTEM_SMTP_PORT`, `SYSTEM_SMTP_USER`, `FEEDBACK_NOTIFY_EMAIL`, `OAUTH_GOOGLE_CLIENT_ID`, `OAUTH_MICROSOFT_CLIENT_ID`, `THEME_KEY_PREFIX`, `THEME_COOKIE_DOMAIN`, `SITE_FAMILY` and `DONATION_HTML`. Copy the non-secret ones to the build variables first.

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

`docker/entrypoint.sh` renders and starts the app from environment variables in a container, with data in `/data`. The one-time first-admin bootstrap requires `ADMIN_EMAIL` and `ADMIN_PASSWORD` (at least 12 characters), supplied as container secrets. It creates an account only when that email does not already exist; an existing account is never promoted automatically.

```sh
(cd build/app && npx wrangler d1 migrations apply DB --local && npx wrangler dev)
```

The contact tools:

```sh
cd kontakter
pip install -r requirements-dev.txt requests pypdf dnspython
python -m pytest -q
```

## How the repository is organised

- `app/` is the Worker: `app/src` (TypeScript: sign-in, letter flow, send queue, attachments, contacts, encryption and administration), `app/public` (the interface), `app/tests` and `app/wrangler.jsonc` with D1, KV, R2, the `quill-send-jobs` queue, Durable Objects and a cron trigger every minute.
- `shared/` holds code shared by the Worker and the container: encryption, SMTP, Microsoft Graph, Resend, TOTP and input checks.
- `infra/migrations/` holds the D1 migrations.
- `kontakter/` holds the Python tools that maintain the contact register (`scraper`, `verify`, `tests`).
- `tools/` has `deploy.sh`, `render.mjs`, `check-addresses.mjs` and the documentation tools; `scripts/verify-production.mjs` checks a deployed instance.
- `docker/` and `Dockerfile` run the app in a container, with `docker/scheduler.mjs` running the scheduled work there. `overrides/` and `zensical.toml` configure the documentation site.

## Continuous integration

| Workflow | Runs on | What it does |
|---|---|---|
| `ci.yml` | the merge queue | `npm ci` and `npm run validate` in `app/`, a dry run of `tools/deploy.sh`, the tool tests and `tools/check-addresses.mjs`, and the Python tests in `kontakter/`; the coverage (c8 and pytest-cov) is uploaded as Cobertura to GitHub Code Quality |
| `pages.yml` | pull requests, `main` | builds the documentation and publishes it to GitHub Pages from `main` |
| `security.yml` | the merge queue, weekly | Semgrep and Trivy (filesystem scan) with SARIF upload to code scanning; pull requests from forks upload no SARIF and get a text summary in the job log instead |
| `claude.yml` | comments, reviews and new issues | Claude Code answers requests in issues and pull requests |

Actions are pinned by commit SHA. Merging goes through GitHub's native merge queue. Labels, assignees, security alerts and the dependency tools are described in `docs/agents/repository-automation.md`.

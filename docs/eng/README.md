# Quill

A web tool for writing letters to politicians, agencies and newsrooms from your own e-mail account. Letters go out through SMTP or Microsoft Graph. Resend can be used for verification and password emails. Mail-account credentials are encrypted; recipient names and addresses are stored as ordinary D1 values and are not application-encrypted.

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
ADMIN_EMAIL='you@example.com' ADMIN_PASSWORD='a-long-password-of-your-own' docker compose up -d
```

Open <http://localhost:8787> and sign in with that address and password (at least 12 characters); the administrator account is created once, on the first start. The password must not contain a single quote, `$` or a backslash. All data, including a generated encryption key, is kept in the `data` volume, so back that volume up. Without mail settings new accounts are verified directly. To have the app send verification and password mails, also set `SYSTEM_FROM_ADDRESS` together with either `RESEND_API_KEY` or `SYSTEM_SMTP_HOST`, `SYSTEM_SMTP_PORT`, `SYSTEM_SMTP_USER` and `SYSTEM_SMTP_PASSWORD`. Set `PUBLIC_HOST` to the host name the app is reached on; the links in those mails use it. Instead of typing the values on the command line you can put them in a file named `.env` next to `compose.yaml`; git ignores it.

The port is published on this machine only. To reach the app from other machines, put a reverse proxy with HTTPS in front of it; `BIND_ADDRESS=0.0.0.0` publishes the port on every network interface without encryption, so use that on a trusted network only. Use Docker Engine 28.3.3 or later; older versions let other hosts on the same network reach ports published on 127.0.0.1.

### Your values on Cloudflare

The two Cloudflare ways use the same non-secret values. They are listed in `cloudflare.example.env`; secrets are set separately:

| Name | Value |
|---|---|
| `PUBLIC_HOST` | The host name the app is served on, for example `letters.example.com`. The domain must be in your Cloudflare account. |
| `D1_DATABASE_NAME`, `D1_DATABASE_ID` | Name and ID of your D1 database. With Workers Builds only the name is used (default `quill`) and the ID is found by `tools/setup.mjs`. |
| `KV_SESSIONS_ID` | ID of the KV namespace that holds the sessions. With Workers Builds it is found by the title `quill-SESSIONS`. |
| `TURNSTILE_SITE_KEY` | Site key of a Turnstile widget. |
| `TURNSTILE_HOSTNAMES` | The host names the widget is allowed on, comma separated; normally the same as `PUBLIC_HOST`. |
| `SYSTEM_FROM_ADDRESS` | The sender of verification and password mails. |
| `SYSTEM_SMTP_HOST`, `SYSTEM_SMTP_PORT`, `SYSTEM_SMTP_USER` | Optional runtime/build variables for SMTP. Leave them unset when you use Resend or the setup wizard to configure mail. |
| `SYSTEM_SMTP_PASSWORD` | Worker secret, not a build variable or a value-file entry. Set it with `wrangler secret put SYSTEM_SMTP_PASSWORD --name quill`. |
| `FEEDBACK_NOTIFY_EMAIL` | Optional. Where feedback from users is sent. |
| `OAUTH_GOOGLE_CLIENT_ID`, `OAUTH_MICROSOFT_CLIENT_ID` | Optional. Client IDs that let users connect a Google or Microsoft mail account. |
| `THEME_KEY_PREFIX` | Name used for the theme setting in the browser, for example `quill`. |
| `THEME_COOKIE_DOMAIN` | Optional. A parent domain to share the theme setting with your other sites. |
| `SITE_FAMILY` | Name shown for the default theme. |
| `DONATION_HTML` | Optional. HTML shown where the app asks for support. |
| `ADMIN_EMAIL` | The address allowed through Cloudflare Access to `/admin` and the setup wizard, and the only one that can become the first administrator (comma separated for several). A deploy from your computer creates no Access application: create one yourself with an allow policy for that address covering `/admin`, `/admin/*`, `/setup`, `/setup.html`, `/setup.js` and `/api/setup/*`, then put its team domain and audience tag in `ACCESS_TEAM_DOMAIN` and `ACCESS_AUD` in the values file. |
| `ACCESS_TEAM_DOMAIN`, `ACCESS_AUD` | For Workers Builds, `tools/setup.mjs` writes these when it creates the Access application. For a deploy from your computer, set both to the values from the Access application you created. Leave them empty only when Workers Builds creates the application; without them the setup wizard and Access sign-in are off. |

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

If you use SMTP instead of Resend:

```sh
npx wrangler secret put SYSTEM_SMTP_PASSWORD --name quill
```

`MAIL_CRED_KEY` encrypts the stored mail credentials; create it with `openssl rand -base64 32`, keep a copy and never change it. `TURNSTILE_SECRET` is the secret key of the widget. For mail, set either `RESEND_API_KEY` or `SYSTEM_SMTP_PASSWORD`. `OAUTH_GOOGLE_CLIENT_SECRET` and `OAUTH_MICROSOFT_CLIENT_SECRET` are set the same way if you use them.

If you do not create a Cloudflare Access application, the setup wizard is disabled. Register in the app and then make your account an administrator with this command:

```sh
npx wrangler d1 execute quill --remote --command "UPDATE accounts SET is_admin = 1 WHERE email = 'you@example.com'"
```

If you created the Access application as described above and set `ACCESS_TEAM_DOMAIN` and `ACCESS_AUD`, open `https://PUBLIC_HOST/setup` and follow the wizard to create the first administrator and configure mail.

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
3. Under Settings → Builds → Variables add `PUBLIC_HOST` (the address people will visit, for example `letters.example.com`) and `ADMIN_EMAIL` (your own address; it is the only one let in to `/admin` and the setup wizard). Add `NODE_VERSION` = `26` so the tests run on the same Node major version as CI. Add the other non-secret names from the table above only if you use them: `SYSTEM_FROM_ADDRESS`, `SYSTEM_SMTP_HOST`, `SYSTEM_SMTP_PORT`, `SYSTEM_SMTP_USER`, `FEEDBACK_NOTIFY_EMAIL`, `OAUTH_*_CLIENT_ID`, `THEME_*`, `SITE_FAMILY` and `DONATION_HTML`. Do not add `SYSTEM_SMTP_PASSWORD` as a build variable; set it as a Worker secret. Leave the SMTP variables unset if you want to configure mail through the setup wizard.
4. Create a Cloudflare Turnstile widget for `PUBLIC_HOST`. Add `TURNSTILE_SITE_KEY` and `TURNSTILE_HOSTNAMES` as build variables. After the first deployment, set `TURNSTILE_SECRET` as a Worker secret under Settings → Variables and Secrets. Signup and password-reset requests are rejected until the secret is configured.
5. Under Settings → Builds → API token pick your own **user** token (My Profile → API Tokens; account-owned tokens do not work with Workers Builds) with Workers Scripts: Edit, Workers KV Storage: Edit, Workers R2 Storage: Edit, Queues: Edit, D1: Edit, Access: Apps and Policies: Edit, Access: Organizations, Identity Providers, and Groups: Read, Workers Builds Configuration: Edit and, for the custom domain, Workers Routes: Edit (zone). The token Cloudflare creates by itself lacks D1 and Queues, so the build would stop at the first resource.
6. Under Settings → Builds → Branch control turn on Enable Preview Builds, so every pull request gets a test build. Give previews a separate build token with read permissions only, because the code of a preview comes from the pushed branch.
7. Switch on R2 once in the dashboard (R2). That cannot be done through the API.

**What happens by itself**

- The settings of the Worker itself, such as the database, queue, schedule, logs, traces and error reports (Observability), the Preview settings and the custom domain, are written in `wrangler.jsonc` at the top of the repository. Every deploy and every Preview applies that file, so you never click them together in the dashboard, and a copy of the repository behaves exactly like the original. Each setting in the file has a short comment and a link to Cloudflare's manual. To change one, edit the file and let it land on `main`; a change made by hand in the dashboard is overwritten by the next deploy.
- `package.json` and `package-lock.json` at the top hold nothing but a start-up step: on a branch other than `main`, Workers Builds runs it to install the app's packages, so a Preview can be built without any command typed in the dashboard.
- The `previews` block contains runtime settings for a Worker Preview created explicitly with `npx wrangler preview`. The configured Workers Builds command for non-production branches runs `tools/setup.mjs`, which performs `wrangler deploy --dry-run`; it does not invoke `wrangler preview`. The pull-request check verifies the build and dry run only. It does not start a Worker Preview or produce a Preview URL.
- On any branch other than `main` (pull requests) the script only does a dry run: it reads, builds with `wrangler deploy --dry-run` and creates, migrates and deploys nothing. The build fails if the dry run fails, so Cloudflare can be a required status check (see `docs/agents/repository-automation.md`).
- On every build the script makes the build command and the deploy command (`node tools/setup.mjs`) the same for production and for previews, through the Builds API (see below). So steps 2 and 5 are only needed the first time; after that the script keeps the commands in line.

What the Deploy command does (`tools/setup.mjs`; Workers Builds supplies the token as `CLOUDFLARE_API_TOKEN`):

1. Finds the account through the API (set `CLOUDFLARE_ACCOUNT_ID` if the token sees several accounts and none holds the Worker yet).
2. Looks up each resource by name and reuses it: D1 database `D1_DATABASE_NAME` (default `quill`), KV namespace titled `quill-SESSIONS` (the title `wrangler kv namespace create SESSIONS` gives), R2 bucket `quill-attachments` and queue `quill-send-jobs`. The last two names are fixed on purpose: they are conventions of the app, written in `wrangler.jsonc`, not values tied to an account, and a test checks that the script and the config agree. Only what does not exist is created. Nothing is ever deleted, renamed, emptied or recreated.
3. Finds or creates the Cloudflare Access application `quill-setup`, which lets only `ADMIN_EMAIL` reach `/admin`, `/admin/*`, `/setup`, `/setup.html`, `/setup.js` and `/api/setup/*`, and writes its team domain and audience tag into the Worker's variables (`ACCESS_TEAM_DOMAIN`, `ACCESS_AUD`). If Zero Trust is not set up, `ADMIN_EMAIL` is missing, an existing `quill-setup` has a policy that is not an allowlist of `ADMIN_EMAIL`, the step is skipped with a message and the setup wizard and the Access sign-in to `/admin` stay off. If an existing `quill-setup` with a correct policy lacks the paths for `/admin` or the wizard, they are added (that needs Access write permission). A destination that is the bare host, or a wildcard destination that matches a path (for example `host/*` for every path of the host), counts as covering it, so nothing is added for that path; a lone `*` never counts as covering. If paths are missing and the policies have no ids, nothing is added and the wizard stays off. If the token lacks the Access permissions or the Access API cannot be reached, the step is skipped with a message. Existing Worker variables are preserved only when the script can recover them from the Worker settings API; if that request also fails and the build values are empty, deployment may write empty values instead. The wizard and the Access sign-in to `/admin` stay off if those values are missing; if valid values remain, the wizard stays on. This does not mean the Access application protects every required URL: if `/setup.html`, `/setup.js` or `/api/setup/*` is missing and not covered by an existing destination, the wizard cannot be completed until those paths are added or otherwise covered. The Worker still checks the Access token itself. The deploy goes on in every case.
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

With Workers Builds the front page leads to `/setup` until an administrator exists, on every build, so a fresh install needs no command line. The wizard sits behind Cloudflare Access and checks the Access token itself, so it also stays closed if the Access application is missing. It:

1. Creates the first administrator and signs them in. The address must be the one that signed in through Access, and an account that already exists is never promoted. Mail settings can be saved only by a signed-in administrator.
2. Shows the address the app was built for (`PUBLIC_HOST`) next to the one you reached it on, and warns when they differ. The host is fixed at build time and is changed in the build variables.
3. Saves the mail settings for verification and password mails (SMTP, which is tested before it is saved, or a Resend key) and an optional feedback address. They are stored encrypted in the database, apply within a minute and never override a value set in the build.

After the first administrator exists the wizard answers only a signed-in administrator who also passes Access. Run it again at `/setup` to change the mail settings. Docker does not create an Access application. A direct deployment does not create one automatically either, but the wizard works if you create and configure Access yourself and set `ACCESS_TEAM_DOMAIN` and `ACCESS_AUD` as described above. Without those values, the wizard is disabled. In Docker, use `ADMIN_EMAIL` and `ADMIN_PASSWORD` as described above.

The old Deploy workflow used these repository secrets, which are now unused and can be deleted when you are ready: `CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_ACCOUNT_ID`, `PUBLIC_HOST`, `SYSTEM_FROM_ADDRESS`, `TURNSTILE_SITE_KEY`, `TURNSTILE_HOSTNAMES`, `D1_DATABASE_NAME`, `D1_DATABASE_ID`, `KV_SESSIONS_ID`, `SYSTEM_SMTP_HOST`, `SYSTEM_SMTP_PORT`, `SYSTEM_SMTP_USER`, `FEEDBACK_NOTIFY_EMAIL`, `OAUTH_GOOGLE_CLIENT_ID`, `OAUTH_MICROSOFT_CLIENT_ID`, `THEME_KEY_PREFIX`, `THEME_COOKIE_DOMAIN`, `SITE_FAMILY` and `DONATION_HTML`. Copy the non-secret ones to the build variables first.

## Develop

```fish
cd app
and npm ci
and npm test
and npm run validate    # the full check before deploying
and cd ..
```

To try it locally without Docker, render a copy with your values and start it. The renderer excludes `node_modules`, so install dependencies in `build/app` after each render:

```fish
node tools/render.mjs .cloudflare.env build
```

Secrets such as `MAIL_CRED_KEY` do not belong in the values file; set them with `wrangler secret put` or as container environment variables. The database is created by the files in `infra/migrations`.

`docker/entrypoint.sh` renders and starts the app from environment variables in a container, with data in `/data`. The one-time first-admin bootstrap requires `ADMIN_EMAIL` and `ADMIN_PASSWORD` (at least 12 characters), supplied as container secrets. It creates an account only when that email does not already exist; an existing account is never promoted automatically.

```fish
cd build/app
and npm ci --ignore-scripts
and npx wrangler d1 migrations apply DB --local --persist-to ../../.wrangler --config ../wrangler.jsonc
and npx wrangler dev --persist-to ../../.wrangler --config ../wrangler.jsonc
```

For a stable local `MAIL_CRED_KEY` and restoring `build/.dev.vars` after rendering, follow [Develop](../english/develop.md).

The contact tools:

```fish
cd kontakter
and python3 -m venv .venv
and .venv/bin/python -m pip install -r requirements-dev.txt requests pypdf dnspython playwright
and .venv/bin/python -m pytest -q
```

## How the repository is organised

- `app/` is the Worker: `app/src` (TypeScript: sign-in, letter flow, send queue, attachments, contacts, encryption and administration), `app/public` (the interface), and `app/tests`. `wrangler.jsonc` at the top is the configuration of the Worker: D1, KV, R2, the `quill-send-jobs` queue, Durable Objects, a cron trigger every minute, logs and traces, and the Preview settings.
- `shared/` holds code shared by the Worker and the container: encryption, SMTP, Microsoft Graph, Resend, TOTP and input checks.
- `infra/migrations/` holds the D1 migrations.
- `kontakter/` holds the Python tools that maintain the contact register (`scraper`, `verify`, `tests`).
- `tools/` has `deploy.sh`, `render.mjs`, `check-addresses.mjs` and the documentation tools; `scripts/verify-production.mjs` checks a deployed instance.
- `docker/` and `Dockerfile` run the app in a container, with `docker/scheduler.mjs` running the scheduled work there. `overrides/` and `zensical.toml` configure the documentation site.

## Continuous integration

| Workflow | Trigger | What it does |
|---|---|---|
| `ci.yml` | Non-draft pull requests targeting `dev` or `main`: opened, synchronized, reopened or marked ready | Validates the app, dry-runs deployment, runs tool tests and address checks, runs the Python contact-tool tests, and uploads coverage reports when the PR is not from a fork. |
| `docs.yml` | Documentation changes in pull requests targeting `dev` or `main`, or pushes to `main`, or manual dispatch; draft PRs are skipped | Builds the Zensical documentation with strict checks. On non-PR runs on `main`, it also publishes the site to GitHub Pages. |
| `no-suppressions.yml` | Non-draft pull requests | Rejects newly added code-analysis or lint suppression directives in the diff. |
| `dependabot-automerge.yml` | After the repository owner approves the exact current head | Requests squash auto-merge for minor and patch Dependabot updates; new pushes or changed reviews disable pending auto-merge. |
| `release-please.yml` | Pushes to `main` or manual dispatch | Creates or updates the Release Please pull request. |

Workflow actions use selected release tags. `.github/workflows/actions.lock` records their resolved commit SHAs for reference; it does not change the action references in the workflow files. The owner must explicitly approve the specific PR before it is merged. Use squash. Do not enable auto-merge without explicit approval for that PR. This repository does not use a merge queue. See `docs/agents/repository-automation.md` for Dependabot and repository rules.

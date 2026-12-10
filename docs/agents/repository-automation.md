# Repository automation

What the repository does by itself, and what it needs from the owner. Read this before changing an assignee rule, the alert issues, the merge process or a dependency tool.

## Merging

- When a pull request is ready, enable auto-merge on it (`gh pr merge --auto --squash`). The queue updates the branch against `main`, runs the checks on the merge group and merges when everything is green.
- A pull request that changes `.github/workflows/`, the scripts they run in `.github/scripts/` or `.github/CODEOWNERS` itself needs a review by the owner named in `.github/CODEOWNERS`. Nothing else is covered, so other changes need no code-owner review.
- The ruleset lives in the repository settings, not in a file. A workflow that gates a merge must also trigger on `merge_group`, or the queue never sees its result. `ci.yml` and `security.yml` only run there, so `pr-ci.yml` and `pr-security.yml` are copies that run on pull requests; change a job in one and in its copy. The copies run only where the ruleset needs a check on the head of a pull request, and the trigger filters them, never a job `if`: GitHub counts a job skipped by `if` as passed, but leaves the checks of a workflow that did not start pending, which blocks the merge. They run when a pull request is marked ready for review (a draft gets none) and on pushes to `dependabot/**` branches (those pull requests are never drafts and the bot rebases them; a push to such a branch with no open pull request wastes one run and is harmless). Coverage and SARIF uploads are skipped for forks and for Dependabot pull requests, because their token can be read-only. A push to any other pull request, a pull request that is opened or reopened ready, and a pull request whose base branch is changed to `main` start nothing: their required checks stay pending until the pull request is converted to a draft and marked ready again, so every pull request is opened as a draft. `pages.yml` runs only on `main`, so a broken docs build shows up after the merge, not on the pull request.

## Assignees

`.github/workflows/assign.yml` assigns new pull requests and issues. It reads `.github/CODEOWNERS` from the target branch, assigns the owners of the changed files (last matching rule wins), falls back to every listed owner, and adds the author when the author is a person. An item that already has an assignee is left alone. Pull requests from forks and from Dependabot are skipped: they get a read-only token, and `pull_request_target` is switched off on purpose.

## Security alert issues

`.github/workflows/security-alert-issues.yml` runs every six hours and on demand. It turns Dependabot, code scanning and secret scanning alerts into issues labelled `security-alert`, the alert kind and `severity:<level>`, reopens an issue whose alert comes back, and closes the issue (as completed) when its alert is fixed or dismissed. Every alert issue is assigned to the code owners from `.github/CODEOWNERS` and to the accounts that open the fixing pull requests: the logins in the repository variable `ALERT_WORKERS`. When the variable is not set, only the code owners are assigned. An open issue that lacks one of them gets it on the next run, and nobody is removed.

The default `GITHUB_TOKEN` cannot read alerts, so the workflow uses a GitHub App:

- Repository variable `ALERTS_APP_CLIENT_ID` and secret `ALERTS_APP_PRIVATE_KEY`.
- App permissions, read only: Dependabot alerts, code scanning alerts and secret scanning alerts.

Public repositories keep details out of the issue: a Dependabot issue carries only the alert number and severity, and secret scanning alerts are not turned into issues at all. Read those in the Security tab.

## Dependencies

Dependabot (`.github/dependabot.yml`) is the only dependency tool. It updates the workflow actions, the npm packages of `app/`, the Docker base image digest and compose images, and the Python requirements in the repository root and under `kontakter/`. It runs weekly, waits 7 days after a release (cooldown), groups minor and patch updates, labels the pull requests `dependencies`, assigns the owner and titles them `chore(deps)`. Dependabot cannot enable auto-merge here (that needs `pull_request_target`, which is switched off), so its pull requests go through the queue like any other.

## Code coverage

`ci.yml` uploads two Cobertura XML reports to GitHub Code Quality with `actions/upload-code-coverage`: `app/coverage/cobertura-coverage.xml` from `npm run test:coverage` (c8, label `code-coverage/c8`) and `kontakter/coverage.xml` from `pytest --cov` (label `code-coverage/pytest`). The jobs that upload have `code-quality: write`, and the upload is skipped for pull requests from forks, which get a read-only token. A bot comments the coverage on each pull request. The "Restrict code coverage" rule is not on: it would have to be set in the ruleset, together with each coverage job as a required status check.

## Cloudflare status check

Workers Builds reports a check on every branch it builds. On `main` it deploys; on any other branch (pull requests and the merge queue's `gh-readonly-queue/*` branches) `tools/setup.mjs` does a read-only dry run and the build fails if it fails. Add the check as a required status check in the ruleset (by hand) and turn on Enable Preview Builds (by hand). `wrangler.jsonc` at the repository root holds every Worker setting (resources, logs, traces, Issues and the `previews` block), so none is set in the dashboard; `tools/setup.mjs` keeps the build command of production and previews and the deploy command of production in line through the Builds API. Without preview builds a required Cloudflare check never reports on a queue branch and nothing merges. That Workers Builds builds the queue branches has to be confirmed once, with a test pull request, before the check is made required.

A preview build runs the repository's own code (`npm ci`, the tests, the script) from the pushed branch. Give previews their own build token (Settings → Builds → API token for previews) with read permissions only; the preview step reads and dry-runs, and the script hides the token from the dry-run itself. Never reuse the production token there, and keep branch pushes to people you trust.

## Setup wizard

With Workers Builds, `tools/setup.mjs` finds or creates the Cloudflare Access application `quill-setup` (only `ADMIN_EMAIL` may open `/admin`, `/setup`, `/setup.html`, `/setup.js` and `/api/setup/*`; missing paths are added to an existing application whose policy is an allowlist of that address), writes its team domain and audience tag into the Worker's variables `ACCESS_TEAM_DOMAIN` and `ACCESS_AUD`, and creates the Worker secret `MAIL_CRED_KEY` once. A bare host or a wildcard destination that matches a path (for example `host/*`) counts as covering it, so nothing is added for it; a lone `*` never counts. The Worker checks the Access token itself (`app/src/access-jwt.ts`), so the wizard is off when those variables are empty. If the update fails, deployment continues. Existing Worker variables are preserved only when `tools/setup.mjs` can recover them from the Worker settings API; if that request also fails and the build values are empty, deployment may write empty values instead. The wizard stays on only when valid Access values are available; if no valid values can be recovered and the bindings are empty, the wizard is off. Existing values do not add missing paths to the Access application, so the wizard's URLs may remain inaccessible until those paths are added or otherwise covered. Until an administrator exists, `/` redirects to `/setup`; afterwards only a signed-in administrator can open it again. The wizard saves mail settings encrypted in the `app_settings` table, and values set at build time win over them. The build token needs the Access permissions listed in the README. Docker and `tools/deploy.sh` create no Access application, so the wizard is off there.

## GitHub Actions references

Use the action release tags already chosen for the workflows (for example, `actions/checkout@v7`). Do not require commit-SHA pinning. Dependabot keeps the action references current.

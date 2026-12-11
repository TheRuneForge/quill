# Repository automation

What the repository does by itself, and what it needs from the owner. Read this before changing an assignee rule, the alert issues, the merge process or a dependency tool.

## Pull request lifecycle and merge policy

### Branches and protections

- `dev` is the integration branch. Feature and maintenance pull requests target `dev`.
- `main` is the release branch. Promotion from `dev` to `main` is owner-controlled; agents do not create or merge that promotion.
- Never push directly to `dev` or `main`. Both branches are protected by active rulesets. Treat the live rulesets as authoritative for required checks and approvals; check the target branch rather than assuming every repository has identical checks.
- The rulesets permit squash only, require linear history, and protect the branch against deletion and non-fast-forward updates. The `dev` ruleset requires CodeRabbit. The `main` ruleset requires CodeQL and any repository-specific build checks configured there.
- On `main`, an approval from the designated reviewer team is required for changes to `CODEOWNERS`, `AGENTS.md`, `CLAUDE.md`, `CODEX.md`, `REPO.md` or `SECURITY.md`. `CODEOWNERS` also requires owner review for `.github/workflows/`, `.github/scripts/` and `CODEOWNERS` itself.
- All five repositories allow auto-merge and squash, disable merge commits and rebase merges, and automatically delete merged head branches. Auto-merge must still be explicitly enabled on each individual PR.
- There is no merge queue. Do not add a queue or `merge_group` triggers unless the owner explicitly requests one.

### Standard lifecycle

1. Open a draft PR and keep it draft while work is in progress.
2. Complete local tests, linting, code review and security review. Batch fixes and pushes; do not spend CI runs on iterative debugging.
3. Once the change is final, mark it Ready for review and enable auto-merge with squash (`gh pr merge --auto --squash`). Do this for every PR, including PRs that still need the owner's approval.
4. GitHub waits for all required status checks and human approvals. Leave auto-merge enabled while waiting. Never bypass, weaken or silently remove a required check or review.
5. If a finding arrives before merge, disable auto-merge, return the PR to draft, fix the complete set of findings in a coherent batch, validate locally, then mark it ready and enable auto-merge again. Do not push new work to a Ready PR.
6. After a successful squash merge, GitHub deletes the head branch automatically. If a defect is discovered later, open a new corrective PR; do not rewrite shared branch history or treat `main` as irreversible.

### Process diagram

```mermaid
flowchart TD
    A[Feature branch] --> B[Draft PR to dev]
    B --> C[Local tests and code/security review]
    C --> D{Findings resolved?}
    D -- No --> C
    D -- Yes --> E[Ready for review + enable auto-merge squash]
    E --> F{Required checks and approvals satisfied?}
    F -- No --> G[Wait; keep protections in force]
    G --> F
    F -- Yes --> H[GitHub squash-merges PR]
    H --> I[GitHub deletes merged branch]
    I --> J{Defect found later?}
    J -- Yes --> K[Open a new corrective PR]
    J -- No --> L[Continue development]
```

## Assignees

`.github/workflows/assign.yml` assigns new pull requests and issues. It reads `CODEOWNERS` from the target branch, assigns the owners of the changed files (last matching rule wins), falls back to every listed owner, and adds the author when the author is a person. An item that already has an assignee is left alone. Pull requests from forks and from Dependabot are skipped: they get a read-only token, and `pull_request_target` is switched off on purpose.

## Security alert issues

`.github/workflows/security-alert-issues.yml` runs every six hours and on demand. It turns Dependabot, code scanning and secret scanning alerts into issues labelled `security-alert`, the alert kind and `severity:<level>`, reopens an issue whose alert comes back, and closes the issue (as completed) when its alert is fixed or dismissed. Every alert issue is assigned to the code owners from `CODEOWNERS` and to the accounts that open the fixing pull requests: the logins in the repository variable `ALERT_WORKERS`. When the variable is not set, only the code owners are assigned. An open issue that lacks one of them gets it on the next run, and nobody is removed.

The default `GITHUB_TOKEN` cannot read alerts, so the workflow uses a GitHub App:

- Repository variable `ALERTS_APP_CLIENT_ID` and secret `ALERTS_APP_PRIVATE_KEY`.
- App permissions, read only: Dependabot alerts, code scanning alerts and secret scanning alerts.

Public repositories keep details out of the issue: a Dependabot issue carries only the alert number and severity, and secret scanning alerts are not turned into issues at all. Read those in the Security tab.

## Dependencies

Dependabot (`.github/dependabot.yml`) is the only dependency tool. It updates the workflow actions, the npm packages of `app/`, the Docker base image digest and compose images, and the Python requirements in the repository root and under `kontakter/`. It runs weekly, waits 7 days after a release (cooldown), groups minor and patch updates, labels the pull requests `dependencies`, assigns the owner and titles them `chore(deps)`. The Dependabot workflow does not enable auto-merge itself; after validation, enable auto-merge with squash for its pull requests just as for any other PR.

## Code coverage

`ci.yml` uploads two Cobertura XML reports to GitHub Code Quality with `actions/upload-code-coverage`: `app/coverage/cobertura-coverage.xml` from `npm run test:coverage` (c8, label `code-coverage/c8`) and `kontakter/coverage.xml` from `pytest --cov` (label `code-coverage/pytest`). The jobs that upload have `code-quality: write`, and the upload is skipped for pull requests from forks, which get a read-only token. A bot comments the coverage on each pull request. The "Restrict code coverage" rule is not on: it would have to be set in the ruleset, together with each coverage job as a required status check.

## Cloudflare status check

Workers Builds reports a check on branches it builds. On `main` it deploys; on other branches, including pull-request branches, `tools/setup.mjs` performs a read-only dry run and fails the build if it fails. `wrangler.jsonc` at the repository root holds every Worker setting (resources, logs, traces, Issues and the `previews` block), so none is set in the dashboard; `tools/setup.mjs` keeps the production and preview build commands and the production deploy command in line through the Builds API. Enable Preview Builds so pull-request branches receive the check. Before making the check required, confirm it reports on a test PR. This repository does not use a merge queue and has no queue branches.

A preview build runs the repository's own code (`npm ci`, the tests, the script) from the pushed branch. Give previews their own build token (Settings → Builds → API token for previews) with read permissions only; the preview step reads and dry-runs, and the script hides the token from the dry-run itself. Never reuse the production token there, and keep branch pushes to people you trust.

## Setup wizard

With Workers Builds, `tools/setup.mjs` finds or creates the Cloudflare Access application `quill-setup` (only `ADMIN_EMAIL` may open `/admin`, `/setup`, `/setup.html`, `/setup.js` and `/api/setup/*`; missing paths are added to an existing application whose policy is an allowlist of that address), writes its team domain and audience tag into the Worker's variables `ACCESS_TEAM_DOMAIN` and `ACCESS_AUD`, and creates the Worker secret `MAIL_CRED_KEY` once. A bare host or a wildcard destination that matches a path (for example `host/*`) counts as covering it, so nothing is added for it; a lone `*` never counts. The Worker checks the Access token itself (`app/src/access-jwt.ts`), so the wizard is off when those variables are empty. If the update fails, deployment continues. Existing Worker variables are preserved only when `tools/setup.mjs` can recover them from the Worker settings API; if that request also fails and the build values are empty, deployment may write empty values instead. The wizard stays on only when valid Access values are available; if no valid values can be recovered and the bindings are empty, the wizard is off. Existing values do not add missing paths to the Access application, so the wizard's URLs may remain inaccessible until those paths are added or otherwise covered. Until an administrator exists, `/` redirects to `/setup`; afterwards only a signed-in administrator can open it again. The wizard saves mail settings encrypted in the `app_settings` table, and values set at build time win over them. The build token needs the Access permissions listed in the README. Docker and `tools/deploy.sh` create no Access application, so the wizard is off there.

## GitHub Actions references

Use the action release tags already chosen for the workflows (for example, `actions/checkout@v7`). Do not require commit-SHA pinning. Dependabot keeps the action references current.

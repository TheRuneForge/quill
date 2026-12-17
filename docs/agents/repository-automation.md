# Repository automation

This page describes what the repository actually runs. The delivery rules in `AGENTS.md` take precedence.

## Pull requests and merging

- Keep a pull request in Draft while work is in progress. Run the relevant tests, checks and reviews locally before marking it ready.
- After two review-status checks on a Ready PR, return it to Draft whether or not the requested reviews arrived. Review checks are not fix rounds. Perform a fresh exhaustive review of every changed file and the diff line by line, word by word and character by character, then repeat all relevant code, security, dependency, test, build and lint checks.
- Do not enable or trigger CodeRabbit unless the owner explicitly authorizes it for that PR. When authorized and enabled, require a completed review of the exact current head; otherwise perform manual code and security review and report that automated review is unavailable.
- If a finding needs a change, return the PR to Draft, fix the complete set of findings in one coherent signed commit, validate locally, then mark it ready and obtain a fresh review.
- The owner must explicitly approve the specific PR before it is merged. Use squash. Auto-merge is off by default. If the owner explicitly approves auto-merge for that PR, enable it only after the current-head review, findings, required checks and human approvals are complete; bind it to the reviewed commit with `gh pr merge --auto --squash --match-head-commit <reviewed-sha>`. If a new finding arrives or the head changes while auto-merge is pending, disable auto-merge immediately before returning the PR to Draft and reviewing again.
- This repository does not use a merge queue. Never bypass or weaken branch protections, and do not change GitHub rulesets or repository settings as part of a code change.

## GitHub Actions

| Workflow | Trigger | What it does |
|---|---|---|
| `ci.yml` | Non-draft pull requests targeting `dev` or `main`: opened, synchronized, reopened or marked ready | Validates the app, dry-runs deployment, runs tool tests and address checks, runs the Python contact-tool tests, and uploads coverage reports when the PR is not from a fork. |
| `docs.yml` | Documentation changes in pull requests targeting `dev` or `main`, or pushes to `main`, or manual dispatch; draft PRs are skipped | Builds the Zensical site with strict checks. On non-PR runs on `main`, it also publishes the site to GitHub Pages. |
| `no-suppressions.yml` | Non-draft pull requests | Rejects newly added code-analysis or lint suppression directives in the diff. |
| `release-please.yml` | Pushes to `main` or manual dispatch | Creates or updates the Release Please pull request. |
| `dependabot-automerge.yml` | After the repository owner approves the exact current head; only Dependabot PRs | Requests squash auto-merge for minor and patch updates; new pushes or changed reviews disable pending auto-merge. |

There are no checked-in `security.yml`, `pr-security.yml`, `claude.yml`, `assign.yml` or `security-alert-issues.yml` workflows. Semgrep and Trivy scans are not run by this repository's GitHub Actions. Do not describe those scans, automatic issue assignment, automatic security-alert issues or Claude Code issue handling as active automation. GitHub Apps and GitHub-managed scanning configured outside these workflow files are not controlled by these Draft guards; their review and scan timing must be configured separately in the repository or app settings.

Workflow actions use selected release tags. `.github/workflows/actions.lock` records their resolved commit SHAs for reference; it does not change the action references in the workflow files. Refresh the lock file when an action reference changes.

## Dependencies

The `.github/workflows/dependabot-automerge.yml` workflow never approves a PR itself. It requests squash auto-merge for minor and patch updates only after the repository owner (`DataRunesmith`) approves the exact current head. A new push, conversion back to Draft, review dismissal or non-approval review disables pending auto-merge. Major updates remain manual; required checks, review threads and repository protections still apply.

## Code coverage

`ci.yml` uploads the app's Cobertura report from `npm run test:coverage` and the contact tools' Cobertura report from `pytest --cov` to GitHub Code Quality. Uploads are skipped for pull requests from forks because their token is read-only. The workflow does not post a coverage comment or enforce a coverage threshold.

## Cloudflare Workers Builds

The production branch is `main`. On `main`, Workers Builds runs `tools/setup.mjs`, which resolves the Cloudflare resources, configures the Access application, deploys the Worker and creates the `MAIL_CRED_KEY` Worker secret if it is missing.

On every non-production branch, including pull-request branches, `tools/setup.mjs` performs read-only resource lookups and runs `wrangler deploy --dry-run`. It does not create resources, apply migrations, deploy the Worker or invoke `wrangler preview`. The pull-request check therefore verifies the build and dry run only; it does not start a Worker Preview or produce a Preview URL.

The `previews` block in `wrangler.jsonc` contains runtime settings for a Worker Preview if one is explicitly created with `npx wrangler preview`. It is not a Preview deployment command. Workers Builds commands and build-time variables are configured in Cloudflare; `tools/setup.mjs` keeps the production and non-production commands aligned. Preview Builds must be enabled in Cloudflare for non-production branch checks to run. The preview build token should be read-only because the branch code is executed during the build.

## Setup and secrets

With Workers Builds, `tools/setup.mjs` finds or creates the Cloudflare Access application `quill-setup` and allows only the addresses in `ADMIN_EMAIL`. It protects `/admin`, `/admin/*`, `/setup`, `/setup.html`, `/setup.js` and `/api/setup/*`, and writes the Access team domain and audience tag to the Worker variables `ACCESS_TEAM_DOMAIN` and `ACCESS_AUD`.

A direct deployment with `tools/deploy.sh` does not create an Access application. Create and configure the application yourself, protect the same paths with an allow policy for `ADMIN_EMAIL`, and set `ACCESS_TEAM_DOMAIN` and `ACCESS_AUD` in the values file. If those values are empty, the Worker disables Access sign-in and the setup wizard.

`MAIL_CRED_KEY` is created once as a Worker secret by Workers Builds. Other secrets, including `SYSTEM_SMTP_PASSWORD`, `RESEND_API_KEY`, `TURNSTILE_SECRET` and OAuth client secrets, must be set as Worker secrets; never put them in build variables or the values file. If SMTP is configured through build-time variables, set only `SYSTEM_SMTP_HOST`, `SYSTEM_SMTP_PORT` and `SYSTEM_SMTP_USER` there, and set the password separately as a Worker secret. A configured build-time mail provider takes precedence over mail settings saved through the setup wizard.

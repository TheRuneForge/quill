# Continuous integration

| Workflow | Trigger | What it does |
|---|---|---|
| `ci.yml` | Non-draft pull requests targeting `dev` or `main`: opened, synchronized, reopened or marked ready | Validates the app, dry-runs deployment, runs tool tests and address checks, runs the Python contact-tool tests, and uploads coverage reports when the PR is not from a fork. |
| `docs.yml` | Documentation changes in pull requests targeting `dev` or `main`, or pushes to `main`, or manual dispatch; draft PRs are skipped | Builds the Zensical documentation with strict checks. On non-PR runs on `main`, it also publishes the site to GitHub Pages. |
| `no-suppressions.yml` | Non-draft pull requests | Rejects newly added code-analysis or lint suppression directives in the diff. |
| `release-please.yml` | Pushes to `main` or manual dispatch | Creates or updates the Release Please pull request. |
| `dependabot-automerge.yml` | After the repository owner approves the exact current head; only Dependabot PRs | Requests squash auto-merge for minor and patch updates; new pushes or changed reviews disable pending auto-merge. |

There are no checked-in `security.yml`, `pr-security.yml`, `claude.yml`, `assign.yml` or `security-alert-issues.yml` workflows. GitHub Actions does not run Semgrep or Trivy scans in this repository. Do not describe those scans, automatic issue assignment, automatic security-alert issues or Claude Code issue handling as active automation.

Workflow actions use selected release tags. `.github/workflows/actions.lock` records their resolved commit SHAs for reference; it does not change the action references in the workflow files. Refresh the lock file when an action reference changes.

Pull requests stay in Draft while work is in progress. Do not enable or trigger CodeRabbit or another review bot unless the owner explicitly authorizes it for the specific PR. If automated review is disabled or not authorized, perform manual code and security review; if CodeRabbit is enabled and authorized, require a completed review of the exact current commit. A green check or skipped review without a submission is not a review. The owner must explicitly approve the specific PR before it is merged. Use squash. Do not enable auto-merge without explicit approval for that PR. This repository does not use a merge queue. Do not change GitHub rulesets or protections as part of a code change.

Dependabot updates are configured in `.github/dependabot.yml`. The workflow never approves a PR itself. It requests squash auto-merge for minor and patch updates only after the repository owner (`DataRunesmith`) approves the exact current head. A new push, conversion back to Draft, review dismissal or non-approval review disables pending auto-merge; major updates remain manual. Required checks and repository protections still apply. PR review rules are maintained in `AGENTS.md`.

# Continuous integration

| Workflow | Trigger | What it does |
|---|---|---|
| `ci.yml` | Non-draft pull requests targeting `dev` or `main`: opened, synchronized, reopened or marked ready | Validates the app, dry-runs deployment, runs tool tests and address checks, runs the Python contact-tool tests, and uploads coverage reports when the PR is not from a fork. |
| `docs.yml` | Documentation changes in pull requests targeting `main` or pushes to `main`, or manual dispatch; draft PRs are skipped | Builds the Zensical documentation with strict checks. On non-PR runs on `main`, it also publishes the site to GitHub Pages. |
| `no-suppressions.yml` | Non-draft pull requests | Rejects newly added code-analysis or lint suppression directives in the diff. |
| `release-please.yml` | Pushes to `main` or manual dispatch | Creates or updates the Release Please pull request. |
| `dependabot-automerge.yml` | Non-draft pull requests; the job runs only for Dependabot | Approves Dependabot PRs and requests squash auto-merge for non-major updates. Required checks and repository protections still apply. |

There are no checked-in `security.yml`, `pr-security.yml`, `claude.yml`, `assign.yml` or `security-alert-issues.yml` workflows. GitHub Actions does not run Semgrep or Trivy scans in this repository. Do not describe those scans, automatic issue assignment, automatic security-alert issues or Claude Code issue handling as active automation.

Workflow actions use selected release tags. `.github/workflows/actions.lock` records their resolved commit SHAs for reference; it does not change the action references in the workflow files. Refresh the lock file when an action reference changes.

Pull requests stay in Draft while work is in progress. A completed CodeRabbit review of the exact current commit is required; a green check or skipped review is not enough. Any change after that review requires a fresh review. The owner must explicitly approve the specific PR before it is merged. Use squash. Do not enable auto-merge without explicit approval for that PR. This repository does not use a merge queue. Do not change GitHub rulesets or protections as part of a code change.

Dependabot updates are configured in `.github/dependabot.yml`. The `.github/workflows/dependabot-automerge.yml` workflow approves Dependabot PRs and requests squash auto-merge for non-major updates; major updates remain manual. The bot approval does not replace owner approval or bypass required checks and repository protections. PR review rules are maintained in `AGENTS.md`.

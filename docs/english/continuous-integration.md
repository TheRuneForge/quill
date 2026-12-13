# Continuous integration

| Workflow | Runs on | What it does |
|---|---|---|
| `ci.yml` | the merge queue | `npm ci` and `npm run validate` in `app/`, a dry run of `tools/deploy.sh`, the tool tests and `tools/check-addresses.mjs`, and the Python tests in `kontakter/`; the coverage (c8 and pytest-cov) is uploaded as Cobertura to GitHub Code Quality |
| `pr-ci.yml` | when a pull request is marked ready for review, and on pushes to Dependabot branches | the same jobs as `ci.yml`, so the ruleset's required checks also report on the pull request head; the coverage upload is skipped for forks and Dependabot |
| `docs.yml` | `main`, manual run | builds the documentation and publishes it to GitHub Pages from `main`; also built on pull requests |
| `security.yml` | the merge queue, weekly | Semgrep and Trivy (filesystem scan) with SARIF upload to code scanning; pull requests from forks upload no SARIF and get a text summary in the job log instead |
| `pr-security.yml` | when a pull request is marked ready for review, and on pushes to Dependabot branches | the same jobs and SARIF categories as `security.yml`; forks and Dependabot upload no SARIF and get a text summary in the job log instead |
| `claude.yml` | comments, reviews and new issues | Claude Code answers requests in issues and pull requests |

Actions are pinned by commit SHA. Merging goes through GitHub's native merge queue. Assignees, security alerts and the dependency tools are described in `docs/agents/repository-automation.md`.

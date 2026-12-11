# Repository automation

What the repository does by itself, and what it needs from the owner. Read this before changing the merge process or a dependency tool.

## Pull request lifecycle and merge policy

### Branches and protections

- `dev` is the integration branch. Feature and maintenance pull requests target `dev`.
- `main` is the release branch. Promotion from `dev` to `main` is owner-controlled; agents do not create or merge that promotion.
- Never push directly to `dev` or `main`. Both branches are protected by active rulesets. Treat the live rulesets as authoritative for required checks and approvals; check the target branch rather than assuming every repository has identical checks.
- The rulesets permit squash only, require linear history, and protect the branch against deletion and non-fast-forward updates. The main ruleset requires CodeQL and any repository-specific build checks configured there. CodeRabbit is handled as a separate review-completion gate, not a required GitHub status check: SKIPPED and Review rate limited can pass without a completed review.
- On `main`, an approval from the designated reviewer team is required for changes to `CODEOWNERS`, `AGENTS.md`, `CLAUDE.md`, `CODEX.md`, `REPO.md` or `SECURITY.md`. `CODEOWNERS` also requires owner review for `.github/workflows/`, `.github/scripts/` and `CODEOWNERS` itself.
- All five repositories allow auto-merge and squash, disable merge commits and rebase merges, and automatically delete merged head branches. Auto-merge must still be explicitly enabled on each individual PR.
- There is no merge queue. Do not add a queue or `merge_group` triggers unless the owner explicitly requests one.

### Standard lifecycle

1. Open a draft PR and keep it draft while work is in progress.
2. Complete local tests, linting, code review and security review. Batch fixes and pushes; do not spend CI runs on iterative debugging.
3. Once the change is final, mark it Ready for review. This may start automatic CodeRabbit review only where the repository is eligible; public repositories with fewer than 10 stars do not receive automatic reviews. Do not enable auto-merge yet.
4. Verify a completed CodeRabbit review of the current PR head. SKIPPED, Review rate limited, or a green status without a completed review is insufficient. For these public repositories with fewer than 10 stars, start a manual review either with the Trigger review checkbox in CodeRabbit's status comment or by commenting @coderabbitai review. The comment reviews commits pushed since the last review. If CodeRabbit says the last commit was already reviewed and a full pass is needed, use @coderabbitai full review. Verify that the resulting review's commit SHA matches the current PR head. If rate-limited, check availability with @coderabbitai rate limit, wait for the rolling allowance to replenish, then use one trigger once. Avoid repeated review requests and pushes that consume review capacity. Any new commit after review requires a fresh review before merge.
5. Resolve or explicitly assess the review findings. Capture the SHA from the latest CodeRabbit review, verify it equals the current PR head, then enable auto-merge with squash using gh pr merge --auto --squash --match-head-commit "$REVIEWED_HEAD_SHA". This binds auto-merge enablement to the reviewed head. Do not push after enabling auto-merge; if a new commit appears, disable auto-merge and repeat the review gate.
6. GitHub waits for the remaining required status checks and human approvals. Leave auto-merge enabled while waiting for those remaining requirements. Never bypass, weaken or silently remove them. Keep the PR head frozen after enabling auto-merge: GitHub can keep auto-merge enabled after a write-access user pushes a new commit, and CodeRabbit is not a required GitHub status check. If a new commit appears, disable auto-merge immediately and repeat the review gate.
7. If a finding arrives or any new commit is pushed before merge, disable auto-merge immediately, return the PR to draft, fix the complete set of findings in a coherent batch, validate locally, then mark it ready and obtain a fresh CodeRabbit review before enabling auto-merge again. Do not push new work to a Ready PR without a new review.
8. After a successful squash merge, GitHub deletes the head branch automatically. If a defect is discovered later, open a new corrective PR; do not rewrite shared branch history or treat main as irreversible.

### Bind auto-merge to the reviewed commit

Before enabling auto-merge, take the commit SHA from CodeRabbit's latest submitted review and compare it with the current PR head. Use the same reviewed SHA with GitHub CLI's --match-head-commit flag:

~~~sh
set -euo pipefail
PR=123
REVIEWED_HEAD_SHA="$(gh pr view "$PR" --json reviews --jq '[.reviews[] | select(.author.login == "coderabbitai")][-1].commit.oid')"
CURRENT_HEAD_SHA="$(gh pr view "$PR" --json headRefOid --jq '.headRefOid')"
test -n "$REVIEWED_HEAD_SHA"
test "$REVIEWED_HEAD_SHA" = "$CURRENT_HEAD_SHA"
gh pr merge "$PR" --auto --squash --match-head-commit "$REVIEWED_HEAD_SHA"
~~~

This prevents enabling auto-merge against a head different from the one reviewed. Do not push after enabling auto-merge. If a new commit appears, disable auto-merge and repeat the review gate.

### CodeRabbit review and rate limits

CodeRabbit is a review-completion gate in the PR process, not a required GitHub status check. A SKIPPED result or the passing Review rate limited check can appear without a completed review. Never use either as evidence that the PR was reviewed.

The included review allowance is per developer identity and refills over a rolling window, not as a full reset at the top of each hour. The applied refill rate is adaptive and can be lower than the plan's headline limit; use the PR review receipt or @coderabbitai rate limit to see current availability. For these public repositories with fewer than 10 stars, start a manual review either with the Trigger review checkbox in CodeRabbit's status comment or with an @coderabbitai review comment. The latter reviews commits pushed since the last review; use @coderabbitai full review when a full re-review is needed. Before enabling auto-merge, use gh pr merge --auto --squash --match-head-commit "$REVIEWED_HEAD_SHA" with the SHA from the latest CodeRabbit review, after verifying it matches the current PR head. If the allowance is exhausted, wait; do not enable auto-merge while waiting.

If reviews must stop until included capacity returns, do not enable Pay as you go file reviews. If the After included review limits selector is available, set it to Off. Do not select Automatic or On demand unless the owner explicitly approves paid over-limit reviews.

CodeRabbit Configuration V3

Do not copy a V2 YAML example and merely add `version: 3`. V3 changes the configuration layout and canonical field names; unknown or retired keys are rejected rather than translated. V3 custom pre-merge checks and path instructions are maintained as Markdown files under `.coderabbit/`, while the repository opts in through its primary `.coderabbit.yaml` or `.coderabbit.config.ts`. Migrate each repository using CodeRabbit's current V3 migration guidance and validate the effective configuration before relying on it. Do not introduce a repository configuration file solely to control the review quota: quota continuation is an organization-level billing setting, not a V3 repository YAML option.

These public repositories have fewer than 10 stars, so CodeRabbit disables automatic reviews. Start a manual review with either the Trigger review checkbox in its status comment or an @coderabbitai review comment. The comment reviews only commits pushed since the previous review; use @coderabbitai full review to review the entire changeset. Do not assume that marking a PR Ready starts a review. Bind auto-merge to the reviewed SHA with --match-head-commit and do not push after enabling it. If automatic review later becomes available, avoid incremental reviews on every push so a single finished PR does not consume repeated review events. Confirm the effective settings with @coderabbitai configuration.

The included allowance is per developer and refills over a rolling window. Adaptive fair-use limits can lower the available hourly refill rate; the review receipt and `@coderabbitai rate limit` report show the rate and remaining reviews for this account. For exact continuation and billing behavior, see CodeRabbit's [review rate limits](https://docs.coderabbit.ai/management/rate-limits.md) and [usage-based reviews](https://docs.coderabbit.ai/management/usage-based-addon.md) documentation.

Progress reporting is informational: it does not turn skipped or rate-limited reviews into failing checks. The actual review must still be verified before auto-merge.

### Process diagram

~~~mermaid
flowchart TD
    A[Feature branch] --> B[Draft PR to dev]
    B --> C[Local tests and code/security review]
    C --> D{Findings resolved?}
    D -- No --> C
    D -- Yes --> E[Mark Ready for review]
    E --> F{CodeRabbit review completed?}
    F -- No --> G{Rate limited?}
    G -- Yes --> H[Check rate limit and wait for refill]
    H --> I[Trigger one review when capacity returns]
    I --> F
    G -- No --> J[Investigate missing or skipped review]
    J --> F
    F -- Yes --> K{Do findings require a new commit?}
    K -- Yes --> X[Return to Draft; fix and validate locally]
    X --> D
    K -- No --> L[Enable auto-merge with squash]
    L --> M{Remaining required checks and approvals satisfied?}
    M -- No --> N[Wait; keep protections in force]
    N --> M
    M -- Yes --> O[GitHub squash-merges PR]
    O --> P[GitHub deletes merged branch]
    P --> Q{Defect found later?}
    Q -- Yes --> R[Open a new corrective PR]
    Q -- No --> S[Continue development]
~~~

## Assignees

There is no .github/workflows/assign.yml in this repository. GitHub does not automatically assign new issues or pull requests through a repository workflow; maintainers assign them manually when needed.

## Security alerts

There is no .github/workflows/security-alert-issues.yml in this repository. Monitor Dependabot, code-scanning and secret-scanning alerts in the repository's Security tab and GitHub notifications; do not expect an alert issue to be created, assigned, reopened or closed automatically.

## Dependencies

Dependabot (`.github/dependabot.yml`) is the only dependency tool. It updates the workflow actions, the npm packages of `app/`, the Docker base image digest and compose images, and the Python requirements in the repository root and under `kontakter/`. It runs weekly, waits 7 days after a release (cooldown), groups minor and patch updates, labels the pull requests `dependencies`, assigns the owner and titles them `chore(deps)`. The Dependabot workflow does not enable auto-merge itself; after validation, enable auto-merge with squash for its pull requests just as for any other PR.

## Code coverage

`ci.yml` uploads two Cobertura XML reports to GitHub Code Quality with `actions/upload-code-coverage`: `app/coverage/cobertura-coverage.xml` from `npm run test:coverage` (c8, label `code-coverage/c8`) and `kontakter/coverage.xml` from `pytest --cov` (label `code-coverage/pytest`). The jobs that upload have `code-quality: write`, and the upload is skipped for pull requests from forks, which get a read-only token. A bot comments coverage only on pull requests targeting dev that are not documentation-only. The "Restrict code coverage" rule is not on: it would have to be set in the ruleset, together with each coverage job as a required status check.

## Cloudflare status check

Workers Builds reports a check on branches it builds. On `main` it deploys; on other branches, including pull-request branches, `tools/setup.mjs` performs a read-only dry run and fails the build if it fails. `wrangler.jsonc` at the repository root holds every Worker setting (resources, logs, traces, Issues and the `previews` block), so none is set in the dashboard; `tools/setup.mjs` keeps the production and preview build commands and the production deploy command in line through the Builds API. Enable Preview Builds so pull-request branches receive the check. Before making the check required, confirm it reports on a test PR. This repository does not use a merge queue and has no queue branches.

A preview build runs the repository's own code (`npm ci`, the tests, the script) from the pushed branch. Give previews their own build token (Settings → Builds → API token for previews) with read permissions only; the preview step reads and dry-runs, and the script hides the token from the dry-run itself. Never reuse the production token there, and keep branch pushes to people you trust.

## Setup wizard

With Workers Builds, `tools/setup.mjs` finds or creates the Cloudflare Access application `quill-setup` (only `ADMIN_EMAIL` may open `/admin`, `/setup`, `/setup.html`, `/setup.js` and `/api/setup/*`; missing paths are added to an existing application whose policy is an allowlist of that address), writes its team domain and audience tag into the Worker's variables `ACCESS_TEAM_DOMAIN` and `ACCESS_AUD`, and creates the Worker secret `MAIL_CRED_KEY` once. A bare host or a wildcard destination that matches a path (for example `host/*`) counts as covering it, so nothing is added for it; a lone `*` never counts. The Worker checks the Access token itself (`app/src/access-jwt.ts`), so the wizard is off when those variables are empty. If the update fails, deployment continues. Existing Worker variables are preserved only when `tools/setup.mjs` can recover them from the Worker settings API; if that request also fails and the build values are empty, deployment may write empty values instead. The wizard stays on only when valid Access values are available; if no valid values can be recovered and the bindings are empty, the wizard is off. Existing values do not add missing paths to the Access application, so the wizard's URLs may remain inaccessible until those paths are added or otherwise covered. Until an administrator exists, `/` redirects to `/setup`; afterwards only a signed-in administrator can open it again. The wizard saves mail settings encrypted in the `app_settings` table, and values set at build time win over them. The build token needs the Access permissions listed in the README. Docker and `tools/deploy.sh` create no Access application, so the wizard is off there.

## GitHub Actions references

Use the action release tags already chosen for the workflows (for example, `actions/checkout@v7`). Do not require commit-SHA pinning. Dependabot keeps the action references current.

## Documentation tooling

The docs workflow installs Python and venv from Ubuntu APT with major.minor pins. Zensical 0.1.6 and every resolved Python dependency are pinned in requirements-docs.txt and installed from PyPI into the ignored, repository-local .venv-docs/. This is the one documented exception to the APT-only toolchain rule. The environment is used only for documentation and is separate from the application's Python tools and dependencies.

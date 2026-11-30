# Repository automation

What the repository does by itself, and what it needs from the owner. Read this before changing a label, an assignee rule, the alert issues, the merge process or a dependency tool.

## Merging

- `main` is protected by a ruleset: squash merges only, signed commits, review by the code owners, CodeQL code scanning and GitHub's native merge queue.
- Enable auto-merge on a pull request (`gh pr merge --auto --squash`). The queue updates the branch against `main`, runs the checks on the merge group and merges when everything is green.
- A pull request that changes `.github/workflows/`, the scripts they run in `.github/scripts/` or `.github/CODEOWNERS` itself needs a review by the owner named in `.github/CODEOWNERS`. Nothing else is covered, so other changes need no code-owner review.
- The ruleset lives in the repository settings, not in a file. A workflow that gates a merge must also trigger on `merge_group`, or the queue never sees its result.
- Mergify is not used. Do not add `.mergify.yml` or `@mergifyio` commands.

## Labels

`.github/workflows/labeler.yml` runs on every pull request from the same repository.

- Path labels come from `.github/labeler.yml` (`actions/labeler` with `sync-labels`), so a label disappears when its files leave the pull request.
- Title labels come from the Conventional Commit prefix: `feat` gives `enhancement`, `fix` gives `bug`, `docs` gives `documentation`, `security` gives `security`, `deps` gives `dependencies`, and a `!` gives `breaking`. They are reconciled on every run, and labels that are not managed by the title are never removed.
- Pull requests from forks and from Dependabot are skipped: they get a read-only token, and `pull_request_target` is switched off on purpose. A maintainer labels those by hand.

## Assignees

`.github/workflows/assign.yml` assigns new pull requests and issues. It reads `.github/CODEOWNERS` from the target branch, assigns the owners of the changed files (last matching rule wins), falls back to every listed owner, and adds the author when the author is a person. An item that already has an assignee is left alone. The same skip rules as for labels apply.

## Security alert issues

`.github/workflows/security-alert-issues.yml` runs every six hours and on demand. It turns Dependabot, code scanning and secret scanning alerts into issues labelled `security-alert`, the alert kind and `severity:<level>`, reopens an issue whose alert comes back, and closes the issue (as completed) when its alert is fixed or dismissed.

The default `GITHUB_TOKEN` cannot read alerts, so the workflow uses a GitHub App:

- Repository variable `ALERTS_APP_CLIENT_ID` and secret `ALERTS_APP_PRIVATE_KEY`.
- App permissions, read only: Dependabot alerts, code scanning alerts and secret scanning alerts.

Public repositories keep details out of the issue: a Dependabot issue carries only the alert number and severity, and secret scanning alerts are not turned into issues at all. Read those in the Security tab.

## Dependencies

Dependabot (`.github/dependabot.yml`) updates workflow actions, with a 7-day cooldown, the `dependencies` label and the owner as assignee. Renovate (`renovate.json`) updates everything else and has its GitHub Actions manager switched off: its lockfile step cannot run behind the Aqua organisation IP allow list, whereas Dependabot can keep `actions.lock` in step.
## Workflow pins

Every action is pinned by commit SHA with the version in a comment, and `.github/workflows/actions.lock` is keyed by the same SHA. After changing a `uses:` line run `gh actions-lock --no-narrow` and `gh actions-lock --verify-local`. The details are in `docs/agents/ubuntu-baseline.md` or, where that file does not exist yet, in the workflow comments.


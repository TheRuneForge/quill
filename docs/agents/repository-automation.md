# Repository automation

What the repository does by itself, and what it needs from the owner. Read this before changing a label, an assignee rule, the alert issues, the merge process or a dependency tool.

## Merging

- `main` is protected by a ruleset: squash merges only, signed commits, review by the code owners, CodeQL code scanning and GitHub's native merge queue.
- Enable auto-merge on a pull request (`gh pr merge --auto --squash`). The queue updates the branch against `main`, runs the checks on the merge group and merges when everything is green.
- A pull request that changes `.github/workflows/`, the scripts they run in `.github/scripts/` or `.github/CODEOWNERS` itself needs a review by the owner named in `.github/CODEOWNERS`. Nothing else is covered, so other changes need no code-owner review.
- The ruleset lives in the repository settings, not in a file. A workflow that gates a merge must also trigger on `merge_group`, or the queue never sees its result.
- Mergify is not used. Do not add `.mergify.yml` or `@mergifyio` commands.

## Routine for every pull request

These steps are not optional and not one-off. Run them for every pull request you open or touch, every time, without waiting to be asked. A pull request is not done until each step has been checked, not when you push.

This routine is the exception that `AGENTS.md` names to "check a PR's state only when asked": each check is a single read at the moment this routine names (after a push, when the checks have finished, after a branch update, before you call the pull request done). It never means a subscription, a background monitor or a polling loop, which stay forbidden.

### 1. Squash and auto-merge

- Right after opening a pull request, run `gh pr merge <number> --auto --squash`. The queue merges with squash, so there is no other strategy to pick, and it prints that the strategy is set by the queue.
- Check it: `gh pr view <number> --json autoMergeRequest,mergeable,mergeStateStatus`. Auto-merge must be on (or the pull request already queued) and `mergeable` must be `MERGEABLE`.
- Check again after every branch update and every force-push: they can switch auto-merge off. Turn it on again when it is gone.
- A pull request that waits for a code-owner review (workflows, `.github/scripts/`, `CODEOWNERS`) still gets auto-merge. It merges as soon as the owner approves.

### 2. Update the branch

- Keep every open pull request current with `main`. Whenever another pull request has merged, update the others with `gh pr update-branch <number>` (GitHub's "Update branch"); do not wait for the queue to complain.
- If the update is refused or conflicts, resolve it as described under Conflicts. Never use `git push` with an unsigned commit. Only a pull request branch in this repository can be changed: if the branch lives in a fork, say so in a comment on the pull request and report it to the owner.
- After an update, repeat the checks in step 1.

### 3. Conflicts

- After every merge into `main`, look at the other open pull requests: `gh pr list --limit 200 --json number,mergeable,mergeStateStatus`. `CONFLICTING` or `DIRTY` means you resolve it now. Do not leave a conflicting pull request for the owner. This applies to your own pull request branches. On a branch that another contributor owns in this repository (Dependabot's, or the owner's), the only thing you may do is `gh pr update-branch <number>`, a non-forced update that rewrites nothing. If it is refused or conflicts, leave the branch alone, comment on the pull request and report it to the owner, who resolves it (on a Dependabot pull request the comment `@dependabot rebase` asks Dependabot to rebase).
- `createCommitOnBranch` makes a commit with one parent, so it cannot publish a local merge commit, and commits must be signed. Resolve like this: merge `origin/main` into a local copy, keep the intent of both sides and run the tests. Create a temporary branch from the current `main`, put the resolved result on it as one signed commit with `createCommitOnBranch`, move the pull request branch to that commit (`PATCH /git/refs/heads/<branch>` with `force: true`) and delete the temporary branch. Moving your own pull request branch this way is the only forced ref update that is allowed; never touch `main`.
- Before publishing, check whether the pull request adds executable files or symbolic links, or changes file modes (`git diff --summary origin/main` shows `mode 100755`, `mode 120000` and mode changes). `createCommitOnBranch` cannot set a file mode or create a symbolic link, so it would drop the mode and turn a link into a regular file. If there are any, stop and report the blocker to the owner instead of publishing.
- Just before the forced `PATCH`, read the branch head again. If it is not the head you started from, discard the prepared commit and start over from the new head. The `PATCH` has no expected-old-value condition, so a push that lands between that read and the `PATCH` is overwritten; that short window is accepted.
- `.github/workflows/actions.lock` conflicts whenever several pull requests touch workflows. Do not merge it by hand: take the workflows from both sides and regenerate it with `gh actions-lock --no-narrow`, then check it with `gh actions-lock --verify-local`.
- Check the pull request again afterwards (step 1): `MERGEABLE`, auto-merge on, checks started.

### 4. Reviews

- Every commit that is pushed gets a CodeRabbit review. It arrives a few minutes after the push (two to four minutes is normal, later on a busy day) and again for each new commit. The code scanning tools (CodeQL, Semgrep, Trivy) add their findings as review threads when their checks finish, which can be much later: about twenty minutes for the Swift analysis in skerry. So there is no single moment to look: check after the push, again when the checks have finished, and once more before you call the pull request done.
- Because every commit triggers a review, prefer one large commit to several small ones. When a pull request needs more work, put it in one bigger commit.
- Read all of it. The REST endpoints for reviews and comments do not show inline threads. List the unresolved threads with GraphQL in every open pull request: `pullRequest(number: N) { reviewThreads(first: 100) { pageInfo { hasNextPage endCursor } nodes { id isResolved path line comments(first: 20) { nodes { author { login } body } } } } }`. Both connections need `first`; when `hasNextPage` is true, repeat the query with `after: endCursor`. Read the review bodies and the check results too.
- Fix what is valid **with a code change**. A reply and a resolved thread are not a fix. Verify each finding against the current code, not against its label or its severity. A finding that is wrong gets a reply that says why, with the evidence, and only then is the thread resolved. A finding that is a policy decision for the owner stays open.
- The ruleset requires all review threads to be resolved before a pull request can merge.
- CodeRabbit's rule "Merge low-risk changes" can merge a pull request once its review is done, so do not leave the review check for later.
- Never resolve a thread to get past a gate.

## Labels

`.github/workflows/labeler.yml` runs on every pull request from the same repository.

- Path labels come from `.github/labeler.yml` (`actions/labeler` with `sync-labels`), so a label disappears when its files leave the pull request.
- Title labels come from the Conventional Commit prefix: `feat` gives `enhancement`, `fix` gives `bug`, `docs` gives `documentation`, `security` gives `security`, `deps` gives `dependencies`, and a `!` gives `breaking`. They are reconciled on every run, and labels that are not managed by the title are never removed.
- Pull requests from forks and from Dependabot are skipped: they get a read-only token, and `pull_request_target` is switched off on purpose. A maintainer labels those by hand.

## Assignees

`.github/workflows/assign.yml` assigns new pull requests and issues. It reads `.github/CODEOWNERS` from the target branch, assigns the owners of the changed files (last matching rule wins), falls back to every listed owner, and adds the author when the author is a person. An item that already has an assignee is left alone. The same skip rules as for labels apply.

## Security alert issues

`.github/workflows/security-alert-issues.yml` runs every six hours and on demand. It turns Dependabot, code scanning and secret scanning alerts into issues labelled `security-alert`, the alert kind and `severity:<level>`, reopens an issue whose alert comes back, and closes the issue (as completed) when its alert is fixed or dismissed. Every alert issue is assigned to the code owners from `.github/CODEOWNERS` and to the accounts that open the fixing pull requests: the logins in the repository variable `ALERT_WORKERS`. When the variable is not set, only the code owners are assigned. An open issue that lacks one of them gets it on the next run, and nobody is removed.

The default `GITHUB_TOKEN` cannot read alerts, so the workflow uses a GitHub App:

- Repository variable `ALERTS_APP_CLIENT_ID` and secret `ALERTS_APP_PRIVATE_KEY`.
- App permissions, read only: Dependabot alerts, code scanning alerts and secret scanning alerts.

Public repositories keep details out of the issue: a Dependabot issue carries only the alert number and severity, and secret scanning alerts are not turned into issues at all. Read those in the Security tab.

## Dependencies

Dependabot (`.github/dependabot.yml`) is the only dependency tool. It updates the workflow actions, the npm packages of `app/`, the Docker base image digest and compose images, and the Python requirements in the repository root and under `kontakter/`. It runs weekly, waits 7 days after a release (cooldown), groups minor and patch updates, labels the pull requests `dependencies`, assigns the owner and titles them `chore(deps)`. Toolchains (Node, Python) come from the Ubuntu archive and are not touched by Dependabot. Dependabot cannot enable auto-merge here (that needs `pull_request_target`, which is switched off), so its pull requests go through the queue like any other. After a bump of an action, check that `actions.lock` followed with `gh actions-lock --verify-local`.

## Code coverage

`ci.yml` uploads two Cobertura XML reports to GitHub Code Quality with `actions/upload-code-coverage`: `app/coverage/cobertura-coverage.xml` from `npm run test:coverage` (c8, label `code-coverage/c8`) and `kontakter/coverage.xml` from `pytest --cov` (label `code-coverage/pytest`). The jobs that upload have `code-quality: write`, and the upload is skipped for pull requests from forks, which get a read-only token. A bot comments the coverage on each pull request. The "Restrict code coverage" rule is not on: it would have to be set in the ruleset, together with each coverage job as a required status check.

## Workflow pins

Every action is pinned by commit SHA with the version in a comment, and `.github/workflows/actions.lock` is keyed by the same SHA. After changing a `uses:` line run `gh actions-lock --no-narrow` and `gh actions-lock --verify-local`. The details are in `docs/agents/ubuntu-baseline.md` or, where that file does not exist yet, in the workflow comments.


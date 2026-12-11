# AGENTS.md

## Mindset

Automated reviews and code scanning run only after "Ready for review". They confirm finished work; they are not a debugging environment. Find and fix defects locally while the pull request is a Draft.

## Principles

- Follow the owner's instructions exactly. Do not add unrelated scope, files, tools, languages or policy changes.
- Verify facts against primary sources: repository code and configuration, official documentation, or command output. Do not guess. If a fact cannot be verified, say what remains unchecked.
- Understand the complete change and its purpose before reviewing individual lines.
- Never authorize CodeRabbit or another bot to auto-fix, commit, push, open pull requests, or change repository settings unless the owner explicitly approves it.
- Never enable or use paid, usage-based or on-demand review credits, or purchase add-ons, without the owner's explicit approval.
- Do not forward notifications or create unnecessary noise.

## Resource efficiency

- Inspect the current state and complete scope before changing anything.
- Validate locally before pushing.
- Batch related fixes into one coherent, signed commit and one push per repository per fix round.
- Run only checks relevant to the change. Do not rerun successful workflows without a reason.
- Never use CI or review bots as debugging environments or to discover basic defects.
- Prefer simple, maintainable solutions that minimize lifetime compute, CI, review and maintenance costs.

## Commits

- Use Conventional Commits with an imperative subject of at most 72 characters.
- Prefer one coherent commit per repository per fix round; avoid micro-commits and repeated pushes.
- Keep configured commit signing enabled. Do not disable signing to make a commit succeed.

## Pull requests

1. Open every change as a Draft pull request. Draft is the active work state.
2. While it is Draft, inspect the complete change and run relevant local tests, linters, code review and security review. Fix findings locally and batch related changes.
3. When implementation is complete and local validation passes, mark the PR Ready for review. Do not enable auto-merge yet. Public open-source repositories may require a manual CodeRabbit trigger; marking a PR Ready does not prove a review has started.
4. **CodeRabbit review gate:**
   - Require a completed CodeRabbit review of the current PR head before considering review complete. A `SKIPPED` result, rate-limit reply, or green check without a review submission is not a review.
   - If automatic review does not start, use the Trigger review checkbox in CodeRabbit's status comment or comment `@coderabbitai review`. Use `@coderabbitai full review` only when CodeRabbit says the latest commit was already reviewed and a full pass is needed.
   - Verify that the CodeRabbit review's commit SHA exactly matches the current PR head SHA. Any later commit makes that review stale.
   - If rate-limited, check availability once, wait for the included allowance to replenish, then issue one review trigger. Follow up until a real review is published. Do not repeatedly trigger reviews or push commits to consume the allowance.
   - Do not use paid or on-demand review credits. Wait for the included allowance unless the owner explicitly approves a cost.
5. If a finding requires a change, disable auto-merge if enabled, convert the PR back to Draft, fix the complete set of open findings in one coherent signed commit and one push, validate locally, then mark it Ready and obtain a fresh review. Never push new work to a Ready PR.
6. Enable squash auto-merge only after the current-head review is complete, findings have been resolved or explicitly assessed, required checks are green, and required human approvals are present. Bind auto-merge to the reviewed SHA:
   `gh pr merge --auto --squash --match-head-commit "$REVIEWED_HEAD_SHA"`
   Keep auto-merge disabled while review is pending. If a new commit appears after auto-merge is enabled, disable it and repeat the review gate.
7. Work unrelated to an open PR goes in a new Draft PR.
8. A PR gets at most two fix rounds. If it is still wrong after the second, stop iterative pushes, perform a full re-analysis and reconsider or redesign the change on a new branch.
9. Feature and maintenance PRs target `dev`. Never push directly to `dev` or `main`. Promotion from `dev` to `main` is owner-controlled; agents do not create or merge that promotion.
10. Do not manually merge PRs or use merge/rebase commits. Use GitHub auto-merge with squash. There is no merge queue; do not add one or add `merge_group` triggers unless the owner explicitly asks.
11. GitHub automatically deletes merged head branches. If a defect is found after merge, fix it with a new corrective PR. Never rewrite or force-push shared branch history.

## Zensical exception

Zensical 0.1.6 is an explicit exception to the APT-only package requirement across all five repositories. Where a repository uses Zensical, install it from PyPI in an isolated `.venv-docs` and pin it in `requirements-docs.txt`. Python and the virtual-environment base still come from Ubuntu APT. This exception applies only to Zensical; do not generalize it to other packages or tools. Repositories using MkDocs Material from Ubuntu APT do not use this exception.

## Findings and repository settings

- Fix findings with a code change. Resolve a review thread only when the finding is fixed or shown to be wrong with evidence.
- Do not change GitHub repository settings or rulesets unless the owner explicitly asks. Report discrepancies; never silently weaken protections.

## Repository and documentation

- Keep settings in repository files and configuration rather than dashboards where possible, so a clone needs minimal manual setup.
- Write documentation in plain language for readers who are not experts.
- Keep repository-specific automation documentation accurate. Do not describe a workflow, labeler, assignment rule or alert process unless the corresponding implementation exists.

## Language

- Code, commits, pull requests and labels are in English.
- Write documentation in English first, with a Swedish copy in `/sv` where the repository maintains one.
- Communicate with the owner in Swedish, briefly, and report only what changed, what was verified, and what remains blocked.

## Where to read more

- `docs/agents/ubuntu-baseline.md` before changing runner labels, toolchain installation, Ubuntu package pins or Dependabot configuration.
- `docs/agents/repository-automation.md` for pull request lifecycle, branch protection, workflows, release and documentation automation.

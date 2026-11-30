# AGENTS.md

## Scope

- Work only in this repo. Never read, change or open PRs against other repos.
- Do exactly what is asked. No extra files, lines, steps or config.
- Repo-specific rules: see REPO.md.

## Toolchains

- Toolchains on Ubuntu runners are Ubuntu packages pinned to the version Ubuntu 26.04 LTS shipped with. The version is written as `package=version` in the `apt-get install` step of the workflow and listed in `docs/agents/ubuntu-baseline.md`; no script installs or checks them. Do not use `setup-*` actions for them.
- Read `docs/agents/ubuntu-baseline.md` before changing a runner label, a toolchain install, the Dockerfile base image or the Dependabot configuration.

## Workflow

- Never work around rulesets, checks or branch rules.
- Ask before deviating from a tool's standard setup.
- Read `docs/agents/repository-automation.md` before changing labels, assignees, security alert issues, the merge process or a dependency tool, and every time you open or work on a pull request: it holds the routine for reviews, conflicts, branch updates, squash and auto-merge.

## Git and review

- Squash merge, signed commits.
- Merging is done by GitHub's native merge queue. After creating a PR, enable auto-merge on it (`gh pr merge --auto --squash`) and let the queue merge it. Do not merge it directly.
- Never merge a PR yourself. Keep its branch current with `gh pr update-branch` and resolve conflicts as `docs/agents/repository-automation.md` describes (routine for every pull request); the merge queue still updates it against main and tests it before merging.
- Never push to main. Never force-push, with one exception: moving your own PR branch to a fresh signed commit on top of main when `gh pr update-branch` cannot resolve a conflict (see the routine in `docs/agents/repository-automation.md`).
- If a PR is dequeued or a check fails, fix it on the same branch, push, and queue it again. Do not open a replacement PR.
- A review conversation is resolved only after the comment is read in full and the flagged code is analyzed. A confirmed defect is fixed before resolving.
- Nothing personal in code or docs. Generic placeholders only.

## Mandatory code quality requirements

These requirements apply to every change, regardless of language, project size, or whether the change appears minor.

### 1. Full-code investigation when a defect is found

Whenever CodeRabbit, CodeQL, another automated tool, a test, or a human review identifies a defect or potential defect:

- Do not restrict the investigation to the reported line or finding.
- Read the entire affected file and inspect the surrounding implementation.
- Trace relevant callers, callees, dependencies, data flows, error paths, state transitions, and related features.
- Search the repository for other occurrences of the same pattern and for related defects.
- Review the wider codebase wherever the issue could have systemic implications.
- Identify and fix all confirmed defects within the requested scope. Report unrelated defects with supporting evidence and obtain authorization before expanding scope.
- Add or update regression tests where appropriate.
- Re-run relevant tests, builds, linters, static analysis, and security checks after the fixes.
- Review the resulting changes again. Repeat the investigation and verification cycle until no known actionable issues remain.

Treat a finding as a signal to investigate the quality of the surrounding implementation, not as an isolated task to silence. Closing or resolving a review thread without correcting and verifying the underlying defect is not a fix.

### 2. Quality gate before every push

Never push code to GitHub unless it has been reviewed and verified to meet the highest reasonably achievable quality standard for the project.

Before pushing:

- Review the complete diff, including every changed and newly added file.
- Check correctness, security, reliability, error handling, edge cases, accessibility where relevant, maintainability, and consistency with the project's architecture and conventions.
- Consider regressions and interactions with existing functionality; do not assume that a small diff has a small risk.
- Run all relevant tests, builds, formatters, linters, static analysis, and security scans available for the project.
- Address all known actionable defects and review findings. Do not dismiss findings merely because they are inconvenient, difficult to reproduce, or outside the immediate scope of the change.
- Verify that tests actually exercise the changed behavior and that passing checks are not being mistaken for proof that the implementation is defect-free.
- Inspect the final diff once more after all fixes and checks.

Do not push incomplete, inadequately reviewed, knowingly defective, or questionable code simply to make progress or obtain feedback from CI or reviewers. CI, CodeRabbit, CodeQL, and human review are additional safeguards, not substitutes for doing the engineering work before pushing.

If a required check cannot be run, or a finding cannot be resolved, do not silently proceed with the push. Investigate alternatives and clearly report the specific blocker, its impact, and the evidence available. A push despite an unresolved blocker requires explicit authorization; never present such a push as fully verified.

**Quality is a prerequisite for pushing, not work to defer until after the push.**

### 3. No PR activity subscriptions

Do not subscribe to GitHub activity on pull requests (for example with `subscribe_pr_activity`), and do not start background monitors or polling loops to watch a PR. Check a PR's state when asked, when it is directly needed to finish the task, or at the moments the routine in `docs/agents/repository-automation.md` names. Each check is a single read, never a subscription, monitor or loop. If a subscription already exists, unsubscribe from it.

## Reporting and context

- Report only the result, and only when done or blocked. No progress updates, no recaps.
- Never poll. Never read GitHub notifications.
- React only to warnings, errors and security alerts. Ignore routine confirmations such as merge or subscription notices. Review findings from bots (CodeRabbit, CodeQL, Trivy, Semgrep) are not confirmations: read and handle them as the routine describes.
- Load only the tools, files and history the current task needs.

## Language

- Code, commits, PRs, labels: English.
- Documentation: English first, Swedish copy in /sv.
- Talk to the owner in Swedish.

## Evidence-based review, CI, and conflict investigation

GitHub status labels and summary states are metadata, not proof of the underlying reality. Never treat `outdated`, `resolved`, `dismissed`, `closed`, or similar labels as evidence that a finding is obsolete, fixed, understood, or invalid.

### Review comments and threads

- Read every relevant review thread in full and in context: the original comment, replies, inline discussion, the diff and code originally flagged, subsequent changes, and the current implementation.
- Inspect threads marked `outdated`, `resolved`, or `dismissed`. A thread can become outdated automatically after a branch update; a resolved or dismissed thread may have been dismissed without addressing the concern or may reflect a misunderstanding.
- Independently assess whether the original concern was valid. Trace the affected code and verify whether the current implementation actually addresses it.
- Do not infer that a finding is fixed or invalid from its status. Do not resolve or dismiss a finding until its underlying concern has been understood and, when confirmed, corrected and verified.

### CI logs and failures

- Read the complete relevant job logs, not only the final error, annotation, or summary. Include earlier steps and output needed to understand the run and identify the actual failure.
- Identify the first causal failure and distinguish root causes from independent failures and downstream or cascading errors. Do not mistake a consequential error for the original cause.
- Inspect the workflow definition and relevant configuration when interpreting a run. Verify the credentials, permissions, conditions, and execution paths actually used; do not infer behavior from a UI summary or an assumed environment state.
- Verify claimed corrections against the current code and configuration, then use a fresh run or an appropriate local reproduction where possible.

### Merge conflicts and branch updates

- Inspect the complete conflict details and conflict markers, both sides of each conflict, the base and head revisions, merge base, changed files, and relevant diffs. Understand the intent of both sides before resolving; never choose `ours` or `theirs` blindly.
- Do not assume that an `update branch` event, a changed conflict indicator, or an `outdated` review thread means the conflict or finding is resolved.
- After resolution, inspect the resulting diff and code to verify that the result reflects the agreed intent of both sides, that unrelated work has not been lost, and that any deliberate removal or change in behavior is the agreed outcome. Run relevant checks.

### Evidence and conclusions

- Base conclusions on the underlying code, complete review context, full relevant logs, configuration, and reproducible checks—not on status labels alone.
- State what was directly inspected, what was verified, and what remains uncertain. Never claim a finding is fixed or a check passed without supporting evidence.

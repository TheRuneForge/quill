# AGENTS.md

## Mindset

Automated reviews and code scanning run only after a pull request is Ready for review. They confirm finished work; they are not a debugging environment. Find and fix defects locally while the pull request is a Draft.

## Delivery ownership

Own the complete delivery lifecycle, not only the code edit. Track the repository's open pull requests, drafts, dependencies and remaining work. Review the full change, relevant CI, a real code review of the exact current commit, security and dependency findings, configuration and repository-level risks. Fix findings, validate locally, follow up until requested reviews actually arrive, and verify the final pull-request state.

A push, a green check, an approval on an older commit, or a request for review does not make a delivery complete. Completion requires the full scope to be reviewed, relevant local validation to pass, current-head review to be present, security and dependency findings to be resolved or explicitly assessed with evidence, required checks to pass, and the final GitHub state to be verified. Check the repository beyond the immediate pull request when the task calls for it.

Do not transfer project coordination, test management, security follow-up or reminder work to the owner. Report only what is verified and state any genuine blocker precisely.

## Principles

- Follow the owner's instructions exactly. Do not add unrelated scope, files, tools, languages or policy changes.
- Verify facts against primary sources: repository code and configuration, official documentation, or command output. Do not guess. If a fact cannot be verified, say what remains unchecked.
- Understand the complete change and its purpose before reviewing individual lines.
- Never authorize CodeRabbit or another bot to auto-fix, commit, push, open pull requests, or change repository settings unless the owner explicitly approves it.
- Never enable or use paid, usage-based or on-demand review credits, or purchase add-ons, without the owner's explicit approval.
- Do not create duplicate or unnecessary pull requests, commits, CI runs, notifications or review requests.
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
3. When implementation is complete and local validation passes, mark the PR Ready for review. Do not enable auto-merge or merge unless the owner explicitly approves that specific PR.
4. **CodeRabbit review gate:**
   - Require a completed CodeRabbit review of the current PR head before considering review complete. A `SKIPPED` result, rate-limit reply, or green check without a review submission is not a review.
   - If automatic review does not start, use the Trigger review checkbox in CodeRabbit's status comment or comment `@coderabbitai review`. Use `@coderabbitai full review` only when CodeRabbit says the latest commit was already reviewed and a full pass is needed.
   - Verify that the CodeRabbit review's commit SHA exactly matches the current PR head SHA. Any later commit makes that review stale.
   - If rate-limited, check availability once, wait for the included allowance to replenish, then issue one review trigger. Follow up until an actual review is published. Do not repeatedly trigger reviews or push commits to consume the allowance.
   - Do not use paid or on-demand review credits. Wait for the included allowance unless the owner explicitly approves a cost.
5. If a finding requires a change, return the PR to Draft, fix the complete set of open findings in one coherent signed commit and one push, validate locally, then mark it Ready and obtain a fresh review. Never push new work to a Ready PR.
6. Merge only after the owner explicitly approves that specific PR. If auto-merge is explicitly approved, enable it only after the current-head review is complete, findings have been resolved or explicitly assessed, required checks are green, and required human approvals are present. Bind it to the reviewed SHA. Never bypass or weaken required protections.
7. Work unrelated to an open PR goes in a new Draft PR. Do not create a new PR merely to move unfinished work elsewhere.
8. **Review checks are not fix rounds.** The two review checks refer only to checking whether requested reviews have arrived and apply to the current PR head; they do not limit the number of correction rounds. After the second review check, return the PR to Draft and perform a fresh, exhaustive review of the entire PR change: read every changed file and inspect the diff line by line, word by word and character by character, including documentation, configuration and workflows. Repeat all relevant code reviews, security reviews, dependency checks, tests, builds, linters and repository-level checks. Fix all findings locally in coherent, signed commits, validate again, and repeat the complete review and validation until no unresolved finding remains. Only then may the PR be marked Ready for review and have reviews requested or checked against the exact current head. Do not create a new branch or PR merely because two review checks have occurred or because more than two correction rounds were needed. Continue on the existing PR unless the owner asks otherwise or a documented technical constraint makes continuation unsafe; explain that constraint before creating a replacement branch or PR.
9. After dev is retired, feature and maintenance PRs target main. Never push directly to a protected branch or merge an owner-controlled PR.
10. Do not manually merge PRs or use merge/rebase commits. Use squash when the owner has approved the merge. There is no merge queue; do not add one or add `merge_group` triggers unless the owner explicitly asks.
11. Never rewrite or force-push shared branch history. If a defect is found after merge, fix it with a new corrective PR.

## Zensical exception

Zensical 0.1.6 is an explicit exception to the APT-only package requirement across all five repositories. Where a repository uses Zensical, install it from PyPI in an isolated `.venv-docs` and pin it in `requirements-docs.txt`. Python and the virtual-environment base still come from Ubuntu APT. This exception applies only to Zensical; do not generalize it to other packages or tools. Repositories using MkDocs Material from Ubuntu APT do not use this exception. Never bypass a dependency, license or security policy finding; report it and wait for an owner decision when an exception is required.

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

# AGENTS.md

## Mindset

Draft is exclusively for implementation and the author's own checks. External human reviews and external CI/code-scanning checks belong after the pull request is marked Ready for review. Draft is not a debugging channel for GitHub infrastructure or review bots. Find and fix defects with local tools.

Read and assess every available output produced by every tool or integration—including results, logs, comments, findings, statuses and resolution states—regardless of tool, age or whether it concerns the current or an earlier contribution. A reported “resolved” state is only a claim; independently verify that the underlying issue is fixed or demonstrably invalid before treating it as resolved.

## Delivery ownership

Own the complete delivery lifecycle. In Draft, complete the implementation and all available owner-controlled reviews and validations. After Ready, follow external human reviews and required-check results through completion. Track the full change, findings, dependencies, configuration and repository-level risks; do not transfer coordination or follow-up work to the owner.

Completion requires the full change to be reviewed, all available owner-controlled checks to pass, external human reviews to address the exact current head, required external checks to pass, security and dependency findings to be resolved or explicitly assessed with evidence, and the final pull-request state to be verified. A green check or approval on an older commit is not evidence for the current head.

If a required tool, permission, data source or equivalent validation is unavailable, state exactly what could not be checked and why. Never claim a review or check was completed when it was not. Do not substitute guesses for missing evidence.

## Instruction precedence

This is the only document containing instructions for AI agents in this repository. Other documentation describes the repository and its implementation; it does not add or override agent instructions.

## Principles

- Follow the owner's instructions exactly. Do not add unrelated scope, files, tools, languages or policy changes.
- Verify facts against primary sources: repository code and configuration, official documentation, or command output. Do not guess. If a fact cannot be verified, say what remains unchecked.
- Understand the complete change and its purpose before reviewing individual lines.
- Do not trigger CodeRabbit or another external review bot unless the owner explicitly authorizes that bot for that specific pull request. Never bypass an owner-disabled setting.
- Never authorize a bot to auto-fix, commit, push, open pull requests, or change repository settings unless the owner explicitly approves it.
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

## Mandatory full-repository validation

For every code review of a Draft contribution, perform a complete review of the entire repository, not merely the diff or changed files. Inspect the complete codebase, configuration, workflows, dependencies, scripts, documentation and their interactions.

Before reviewing, inventory the tools actually available in the AI agent's environment. Use every available tool that can meaningfully analyze or validate this repository. This includes, but is not limited to, independent code analysis and review, static and dynamic analysis, security analysis, dependency and license analysis, secret detection, syntax and formatting checks, linters, type checks, tests, builds, configuration and workflow validation, and documentation checks. The examples are illustrative, not an exhaustive allowlist. Select and run the full applicable toolset for the repository; do not silently omit a relevant category or tool.

If any relevant tool or required capability is missing, unavailable, unusable, or blocked by permissions or environment limitations, stop the review immediately at that point. Do not continue with a partial review, substitute a different tool, waive the check, or claim completion. Tell the repository owner exactly which tool or capability is missing and wait for the owner to install or enable it before continuing.

Read and assess the complete output of every check, including standard output, standard error, logs, reports, artifacts, warnings, comments and findings. Verify each finding against the actual repository state. A reported resolution or dismissed status is not proof that the underlying issue is fixed.

Every actionable negative result, error, warning or finding must be investigated and corrected in the code to the highest appropriate quality. Do not hide, suppress, waive or downgrade findings merely to obtain a clean report. A finding may be classified as a demonstrable false positive or not applicable only with specific reproducible evidence. After any correction, repeat the complete full-repository validation with the full applicable toolset—not only the check that originally failed. Continue this cycle until all applicable checks are clean and no finding or warning remains unresolved.

External review systems, CI services, hosted workflows and action runners are quality gates outside the agent's environment. Do not trigger or use them to debug, iterate or discover defects while a PR is Draft. Their role is independent verification of the completed work after handoff at Ready for review. Read and assess all results they produce, but never treat an external green status or a resolved label as a substitute for the agent's own full-repository validation.

This rule is mandatory and takes precedence over any narrower instruction to check only relevant changed files, use an equivalent substitute for a missing tool, limit fix rounds, or otherwise reduce the required validation scope. Do not mark a Draft PR Ready while any required tool is unavailable or any own-check finding remains unresolved.

## Pull requests

1. Open every change as a Draft pull request. Draft is the active implementation state.
2. **Draft means own work and own checks only.** While Draft, inspect the complete change and run the full set of relevant checks using available local or owner-controlled tools: code review, security review, dependency review, tests, linters, type checks, builds, documentation validation and configuration checks as applicable. Fix findings locally and repeat the relevant checks until they pass.
3. Do not use GitHub Actions, CI, external code-scanning services, external review bots or GitHub-hosted review infrastructure as debugging tools. Do not trigger or request external reviews while the PR is Draft. If a platform automatically runs a check despite Draft status, do not use that run to debug or iterate; report the configuration discrepancy.
4. If a required own-check tool, permission, data source or equivalent capability is missing or unavailable, state the exact limitation. Use an alternative only when it provides equivalent evidence. Never claim full review or successful validation when a check was not performed.
5. Mark the PR Ready for review only after implementation is complete and all available own checks have passed. **Ready is the handoff to external reviewers and external checks, not a debugging switch.** Never mark Ready merely to start, rerun or troubleshoot CI, code scanning or a review bot.
6. After Ready, allow configured external human reviews and required CI/code-scanning checks to run against the exact current PR head. Follow up on their results. A missing, skipped, failed or unavailable check is a blocker to report, not a reason to use external infrastructure for debugging. Do not treat results from an older head as current.
7. If an external review or required check identifies a finding that needs a code change, convert the PR back to Draft before editing. Fix the complete relevant set of findings, run the affected own checks again, then mark Ready for a fresh external human review and fresh checks. Never push new work while the PR is Ready.
8. Do not trigger CodeRabbit or another external review bot unless the owner explicitly authorizes that bot for that specific PR. In particular, do not bypass an owner-disabled CodeRabbit setting or use paid/on-demand review credits without explicit approval. A bot review is not a prerequisite unless the owner explicitly requires it.
9. Do not enable auto-merge or merge unless the owner explicitly approves that specific PR. Follow repository protections; never bypass or weaken them.
10. Work unrelated to an open PR goes in a separate Draft PR. Do not create duplicate PRs or move unfinished work to a new PR merely to avoid completing the current one.
11. Never rewrite or force-push shared branch history. If a defect is found after merge, fix it with a new corrective PR.

12. Allow at most two iterative fix rounds. If findings remain after the second, stop piecemeal pushes and perform a full re-analysis before deciding on a coherent correction or redesign. Do not mark the PR Ready while own-check findings remain.
13. Do not manually merge pull requests or use merge/rebase commits. When the owner approves integration, use squash and let GitHub rulesets enforce required protections. There is no merge queue; do not add one or add `merge_group` triggers unless the owner explicitly asks.
14. After `dev` is retired, feature and maintenance pull requests target `main`. Never push directly to a protected branch or merge an owner-controlled pull request.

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

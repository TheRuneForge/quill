# AGENTS.md

## Ownership and delivery

Own the requested delivery lifecycle: inspect the current state, implement the requested scope, validate it, and verify the resulting pull-request state. Do not transfer routine coordination or follow-up work to the owner.

Follow the owner's explicit instructions. If repository guidance conflicts with the owner's established branch or CI policy, follow the owner and correct this document when it is the subject of the change.

## Branch strategy

- The only long-lived branches are main and dev.
- Feature and maintenance pull requests target dev.
- main is the release branch. Only the owner promotes reviewed changes from dev to main.
- Bots and agents must never create or merge a dev-to-main pull request or otherwise handle promotion to main.
- Dependabot version-update PRs target dev; its auto-merge workflow is restricted to non-major, non-Draft PRs with dev as the base.
- Never push directly to dev or main; use a pull request from a short-lived working branch.
- Do not add a merge queue or merge_group triggers unless the owner explicitly asks.

## Instruction precedence

This is the only document containing instructions for AI agents in this repository. Other documentation describes the repository and its implementation; it does not add or override agent instructions.

## Principles

- Verify facts against repository code and configuration, official documentation, or command output. Do not guess.
- Understand the full change and its purpose before reviewing individual lines.
- Do not create duplicate or unnecessary pull requests, commits, CI runs, notifications, or review requests.
- Do not trigger CodeRabbit or another external review bot unless the owner explicitly authorizes that bot for that specific pull request. Never bypass an owner-disabled setting.
- Never authorize a bot to auto-fix, commit, push, open pull requests, or change repository settings unless the owner explicitly approves it.
- Never enable paid, usage-based, or on-demand review services or credits without the owner's explicit approval.
- Do not change GitHub repository settings or rulesets unless the owner explicitly asks.

## Resource efficiency

- Inspect the current state and complete scope before changing anything.
- Validate locally before pushing.
- Batch related fixes into one coherent, signed commit and one push per repository per fix round.
- Run checks relevant to the change. Run the full repository suite when the change is cross-cutting, affects shared runtime/build behavior, or when the project test strategy requires it.
- Do not rerun successful workflows without a reason.
- Never use CI or review bots as debugging environments. Draft is for implementation and owner-controlled checks; external checks are for final verification after Ready.
- Prefer simple, maintainable solutions that minimize lifetime compute, CI, review, and maintenance costs.

## Commits

- Use Conventional Commits with an imperative subject of at most 72 characters.
- Prefer one coherent commit per repository per fix round; avoid micro-commits and repeated pushes.
- Keep configured commit signing enabled. Do not disable signing to make a commit succeed.
- Never rewrite or force-push shared branch history.

## Validation and findings

- Review every changed file and the surrounding code, configuration, workflows, dependencies, and documentation that can affect the change.
- Use relevant available tools for syntax, formatting, lint, type checks, tests, builds, dependency/license checks, security checks, secrets checks, documentation, and workflow validation as applicable.
- For broad or security-sensitive changes, expand validation to the full repository and all applicable project checks.
- Do not invoke paid or usage-based tools without the owner's explicit approval.
- If a relevant tool, permission, or data source is unavailable, state exactly what could not be checked and why. Use a materially equivalent available tool when appropriate; never claim an unavailable check passed. Ask the owner only when the missing capability is essential and no reasonable equivalent exists.
- Investigate every actionable error, warning, or finding. Fix findings introduced by the change. Verify whether other findings predate the change; document pre-existing findings with evidence rather than expanding scope without the owner's direction.
- A finding may be classified as a false positive or not applicable only with specific, reproducible evidence. Do not add blanket suppressions or downgrade rules merely to obtain a clean report.
- Read and assess the complete output of every check that is run, including standard output, standard error, logs, reports, warnings, and findings.

## Pull requests

1. Open changes as Draft pull requests. Draft is the implementation state.
2. While Draft, complete the implementation and relevant owner-controlled reviews and validations locally. Do not use GitHub Actions, hosted code scanning, or external review bots to debug or iterate.
3. Do not request external human reviews while Draft. If a platform automatically runs a check despite Draft status, do not use that run to debug; report the configuration discrepancy.
4. Mark the PR Ready for review only after implementation is complete and relevant own checks have passed. Ready is the handoff to external reviewers and required checks, not a debugging switch.
5. After Ready, follow human reviews and required checks against the exact current head. Results from an older head are not current evidence.
6. If an external review or required check identifies a finding that needs a code change, convert the PR back to Draft before editing. Fix the finding, rerun affected own checks, then mark Ready again. Never push new work while the PR is Ready.
7. The repository Dependabot workflow may enable squash auto-merge only for non-major, non-Draft Dependabot PRs targeting dev after DataRunesmith has approved the exact current head; it must never approve PRs or act on main. All other auto-merge or merge requires the owner's explicit approval for that specific PR. Follow repository protections; never bypass or weaken them.
8. Do not manually merge pull requests or integrate them with merge commits. When the owner approves integration, use squash and let GitHub protections enforce required checks.
9. Keep unrelated work out of an existing PR. Do not create duplicate PRs or move unfinished work merely to avoid completing the current one.
10. Allow at most two iterative fix rounds. If findings remain after the second, stop piecemeal pushes and perform a full re-analysis before deciding on a coherent correction or redesign. Do not mark the PR Ready while relevant own-check findings remain.

## Zensical exception

Zensical is an explicit exception to the APT-only package requirement in repositories that use it. Install it from PyPI in an isolated .venv-docs and pin Zensical together with its compatible zensical-ui version in requirements-docs.txt. Python and the virtual-environment base still come from Ubuntu APT, without APT version pins. This exception applies only to Zensical; do not generalize it to other packages or tools. Repositories using MkDocs Material from Ubuntu APT do not use this exception. Never bypass a dependency, license, or security policy finding; report it and wait for an owner decision when an exception is required.

## Repository and documentation

- Keep settings in repository files and configuration rather than dashboards where possible, so a clone needs minimal manual setup.
- Write documentation in plain language for readers who are not experts.
- Keep repository-specific automation documentation accurate. Do not describe a workflow, labeler, assignment rule, or alert process unless the corresponding implementation exists.
- Code, commits, pull requests, and labels are in English.
- Write documentation in English first, with a Swedish copy in /sv where the repository maintains one.
- Communicate with the owner in Swedish, briefly, and report what changed, what was verified, and what remains blocked.

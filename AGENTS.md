# AGENTS.md

## Mindset

Automated reviews and code scanning run only after
"Ready for review". They confirm finished work; they
are not a way to find faults. Find and fix every fault
yourself while the pull request is a draft.

## Principles

- Do exactly what is asked. No extra files, tools,
  languages or rule changes.
- Look it up before you say it. Before you state a
  fact or write anything that depends on one (a tool,
  library, API, service, setting, file, command,
  version, a past event, anything), read the primary
  source first: the official documentation, the code,
  the config or the output of a command. Do it before
  answering, not after the owner pushes back. Do not
  answer from memory and do not guess. If a source
  cannot be reached, try another route to the same
  source. If that fails too, say which part is
  unchecked and why, and do not present it as fact.
- Understand the whole before the details. Read the
  whole change and its purpose first and settle how
  the parts fit together. Only then look at single
  lines or sentences. Do not run review rounds on
  fragments.
- Nothing personal in code or docs. Generic
  placeholders only.
- Don't forward your own notifications, it's
  considered spam and flooding and is strictly
  prohibited.

## Commits

- Commit only when the change is worth committing.
  Prefer one coherent commit over several small ones.

## Resource efficiency

- Inspect the current state and the complete scope before changing anything.
- Validate locally before pushing. Batch related changes into one coherent commit and one push per repository.
- Run only checks relevant to the change. Do not rerun successful workflows without a reason or use CI/review bots to discover basic defects.
- Prefer simple, maintainable solutions that minimize lifetime compute, CI, review and maintenance costs.

## Pull requests

1. Open each change as a draft pull request. A draft is the active work state.
2. While it is a draft, inspect the complete change and run relevant local tests, linters, code review and security review. Fix all findings before marking it ready. Batch related fixes; prefer one coherent commit and one push. Do not use CI or review bots as debugging environments.
3. When the change is final, mark the PR **Ready for review** and enable auto-merge with squash (`gh pr merge --auto --squash`) in the same step. This applies to every PR, whether owner review is required or not. Auto-merge is allowed repository-wide but is opt-in per PR, so explicitly enable it. GitHub must wait for every required check and approval. Never bypass or weaken them. Leave auto-merge enabled while a required human approval is pending.
4. Never push to a Ready PR. If a correction is needed before merge, disable auto-merge, convert it back to draft, batch the fix, run local checks, then mark it ready and re-enable auto-merge.
5. Work unrelated to an open PR goes in a new draft PR.
6. A PR gets at most two fix rounds. If it is still wrong after the second, convert it back to draft, run a full code and security review, and reconsider the implementation; rewrite it on a new branch if necessary. Do not use GitHub CI as a debugging environment.
7. Feature and maintenance PRs target `dev`; never push directly to `dev` or `main`. Promotion from `dev` to `main` is owner-controlled; agents do not create or merge that promotion.
8. Do not manually merge PRs or use merge/rebase commits. Use GitHub auto-merge with squash. There is no merge queue; do not add one or add `merge_group` triggers unless the owner explicitly asks.
9. GitHub automatically deletes merged PR branches. If a defect is found after merge, fix it with a new corrective PR. Never rewrite or force-push shared branch history, and never treat a merge to `main` as irreversible.

## Findings

- Fix a finding with a code change.
- Resolve a thread only when the finding is fixed, or
  shown to be wrong with evidence.
- Do not change GitHub repository settings or rulesets unless the owner explicitly asks. Report discrepancies; never silently weaken protections.

## Repository and documentation

- Settings belong in files in the repository
  (`wrangler.jsonc`, workflows, scripts), not in a
  dashboard, so that a clone needs as little hand work
  as possible.
- Documentation explains each step in plain words for
  readers who are not experts.

## Language

- Code, commits, PRs and labels in English.
- Documentation in English first, with a Swedish copy
  in `/sv`. You make sure that the documentation
  exists in both languages in respective places.
- Talk to the owner in Swedish, briefly, and report
  only what was added, changed or removed.

## Where to read more

- `docs/agents/ubuntu-baseline.md` before changing a runner label, a toolchain install or the Dependabot configuration.
- `docs/agents/repository-automation.md` for the pull-request routine, merge policy, assignees and security alert issues.

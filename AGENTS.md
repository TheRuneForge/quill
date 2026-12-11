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
- Validate locally before pushing. Batch related changes into one coherent commit and one push per repository per fix round.
- Run only checks relevant to the change. Do not rerun successful workflows without a reason or use CI/review bots to discover basic defects.
- Prefer simple, maintainable solutions that minimize lifetime compute, CI, review and maintenance costs.

## Pull requests

1. Open each change as a draft pull request. A draft is the active work state.
2. While it is a draft, inspect the complete change and run relevant local tests, linters, code review and security review. Fix all findings before marking it ready. Batch related fixes; prefer one coherent commit and one push per repository per fix round. Do not use CI or review bots as debugging environments.
3. When the change is final, mark the PR Ready for review. Public repositories with fewer than 10 stars do not receive automatic reviews, so marking Ready alone does not start one. Do not enable auto-merge yet; use one of the documented manual triggers in step 4.
4. Verify that CodeRabbit has completed a real review of the current PR head. A completed review is sufficient regardless of whether it was started with the Trigger review checkbox or @coderabbitai review; do not trigger another review when a qualifying current-head review already exists. A SKIPPED result, Review rate limited check, or green status without a completed review is not a review and must not be treated as approval. For these public repositories with fewer than 10 stars, start a manual review either with the Trigger review checkbox in CodeRabbit's status comment or by commenting @coderabbitai review. The comment reviews commits pushed since the last review; use @coderabbitai full review if CodeRabbit says the latest commit was already reviewed and a full pass is needed. Verify the resulting review's commit SHA matches the current PR head. If rate-limited, check availability with @coderabbitai rate limit, wait for the rolling allowance to replenish, then use one trigger once. Do not repeatedly trigger reviews or push commits to consume the allowance. Any new commit after review requires a fresh review before merge.
5. Resolve or explicitly assess the review findings. The live dev ruleset requires no approving review and no status checks for this PR. Its CODEOWNERS gate covers only .github/workflows/, .github/scripts/ and CODEOWNERS, not docs-only changes. GitHub therefore cannot block a new docs-only head on a CodeRabbit review. Disable auto-merge before any new commit is pushed. If another write-access user could push while auto-merge is enabled, keep auto-merge disabled. Capture the SHA from the latest CodeRabbit review, verify that it equals the current PR head, then enable auto-merge with squash using gh pr merge --auto --squash --match-head-commit "$REVIEWED_HEAD_SHA". This applies to every PR, whether owner review is required or not. GitHub waits for the remaining required checks and approvals. Never bypass or weaken them. Keep auto-merge disabled while the CodeRabbit review is pending. Freeze the PR head after enabling auto-merge: GitHub can keep auto-merge enabled after a write-access user pushes a new commit, and CodeRabbit is not a required GitHub check. If a new commit appears, disable auto-merge immediately and repeat the review gate.
6. If a correction is needed before merge, disable auto-merge if enabled, convert the PR back to draft, batch the fix, run local checks, then mark it ready and obtain a fresh CodeRabbit review before enabling auto-merge again.
7. Work unrelated to an open PR goes in a new draft PR.
8. A PR gets at most two fix rounds. If it is still wrong after the second, convert it back to draft, run a full code and security review, and reconsider the implementation; rewrite it on a new branch if necessary. Do not use GitHub CI as a debugging environment.
9. Feature and maintenance PRs target dev; never push directly to dev or main. Promotion from dev to main is owner-controlled; agents do not create or merge that promotion.
10. Do not manually merge PRs or use merge/rebase commits. Use GitHub auto-merge with squash. There is no merge queue; do not add one or add merge_group triggers unless the owner explicitly asks.
11. GitHub automatically deletes merged PR branches. If a defect is found after merge, fix it with a new corrective PR. Never rewrite or force-push shared branch history, and never treat a merge to main as irreversible.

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
- Talk to the owner in Swedish, briefly. Report verified
  changes, verification results and blockers; avoid generic
  progress updates.

## Where to read more

- `docs/agents/repository-automation.md` for the branch model, workflow triggers, dependency handling and action locking.

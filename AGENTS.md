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

## Pull requests

1. Open every pull request as a draft.
2. While it is a draft, run your own checks: tests,
   linters, code reviews and security reviews. Repeat
   until none of them has any findings left.
3. Only then mark it "Ready for review".
4. Never push to a pull request that is ready for
   review. Convert it back to draft, make the changes
   there, and repeat steps 2 and 3.
5. Work that is unrelated to an open pull request goes
   in a new draft pull request.
6. A pull request gets at most two review rounds. If
   it is still wrong after the second, convert it back
   to draft, run code review and security review until
   no findings are left. From this point make a full
   analysis of the code, rewrite it from the ground up
   if that's necessary. Using GitHub infrastructure
   and review bots as debugging tools is strictly
   prohibited. Stand on your own two feet or don't
   bother at all.

## Findings

- Fix a finding with a code change.
- Resolve a thread only when the finding is fixed, or
  shown to be wrong with evidence.
- Do not make policy changes. Questions about policy
  are ignored.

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

- `docs/agents/ubuntu-baseline.md` before changing a
  runner label, a toolchain install or the Dependabot
  configuration.
- `docs/agents/repository-automation.md` for labels,
  assignees, security alert issues and the merge
  queue.

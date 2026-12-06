# AGENTS.md

## How we work

- Commit only when the change is worth committing. Prefer one coherent commit to several small ones.
- Open every pull request as a draft. While it is a draft, run your own checks on it: tests, linters, a code review and a security review.
- When you are satisfied with the code and its purpose, mark the pull request "Ready for review". Then the automated reviews and code scanning run. Follow them until they are done.
- Fix a finding with a code change. Resolve a thread only when the finding is fixed, or shown to be wrong with evidence. A policy decision stays open for the owner.
- Never push to a pull request that is ready for review or has auto-merge on. Every push restarts CI and the reviews and disturbs the merge queue. Plan the whole change and check it while the pull request is a draft.
- Work that is unrelated to an open pull request goes in a new draft pull request.
- If related work shows that a pull request has faults or gaps, convert it back to draft. A small fix is not enough to make it ready again: go through the code from the ground up, look at the details and the whole, find what is missing and build it, run the code review and the security review and fix every remark. Only when you are sure it is finished, mark it ready for review so the bots review and test it. Done properly, it passes without remarks, goes into the merge queue and lands on `main`.
- Settings belong in files that are in the repository (`wrangler.jsonc`, workflows, scripts), not in a dashboard, so that a clone needs as little hand work as possible. Documentation explains each step in plain words for readers who are not experts.
- A pull request gets at most two review rounds. If it is still wrong after the second, close it and rewrite it from scratch on a new branch.
- Look it up before you say it. Before you state a fact or write anything that depends on one (a tool, library, API, service, setting, file, command, version, a past event, anything), read the primary source first: the official documentation, the code, the config or the output of a command. Do it before answering, not after the owner pushes back. Do not answer from memory and do not guess. If a source cannot be reached, try another route to the same source. If that fails too, say which part is unchecked and why, and do not present it as fact.
- Do exactly what is asked. No extra files, tools, languages or rule changes without asking first.
- Nothing personal in code or docs. Generic placeholders only.
- Code, commits, PRs and labels in English. Documentation in English first, with a Swedish copy in `/sv`. Talk to the owner in Swedish, briefly, and report only what was added, changed or removed.

## Where to read more

- `docs/agents/ubuntu-baseline.md` before changing a runner label, a toolchain install or the Dependabot configuration.
- `docs/agents/repository-automation.md` for labels, assignees, security alert issues and the merge queue.

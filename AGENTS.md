# AGENTS.md

## How we work

- Commit only when the change is worth committing. Prefer one coherent commit to several small ones.
- Open every pull request as a draft. While it is a draft, run your own checks on it: tests, linters, a code review and a security review.
- When you are satisfied with the code and its purpose, mark the pull request "Ready for review". Then the automated reviews and code scanning run. Follow them until they are done.
- Fix a finding with a code change. Resolve a thread only when the finding is fixed, or shown to be wrong with evidence. A policy decision stays open for the owner.
- Never add commits to a pull request that is ready for review or has auto-merge on. Every push runs CI and the reviews again and disturbs the merge queue. Plan the whole change and check it while the pull request is a draft, and turn on auto-merge only when the content is final. If something was missed, open a new draft pull request.
- A pull request gets at most two review rounds. If it is still wrong after the second, close it and rewrite it from scratch on a new branch.
- Do exactly what is asked. No extra files, tools, languages or rule changes without asking first.
- Nothing personal in code or docs. Generic placeholders only.
- Code, commits, PRs and labels in English. Documentation in English first, with a Swedish copy in `/sv`. Talk to the owner in Swedish, briefly, and report only what was added, changed or removed.

## Where to read more

- `docs/agents/ubuntu-baseline.md` before changing a runner label, a toolchain install or the Dependabot configuration.
- `docs/agents/repository-automation.md` for labels, assignees, security alert issues and the merge queue.

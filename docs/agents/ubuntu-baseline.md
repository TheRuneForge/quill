# Ubuntu baseline

This page is for coding agents and maintainers. Read it before changing a GitHub Actions runner or installing system packages in a workflow.

## The rule

- Linux jobs use `ubuntu-latest`. Do not replace it with a fixed Ubuntu release label.
- Treat the GitHub-hosted runner image as the toolchain baseline. Its standard tools are sufficient; do not add version pins to reproduce a particular Node.js, npm, Python or other toolchain release.
- When a required system package is missing, install it from the Ubuntu archive using its package name only, for example `sudo apt-get install --yes --no-install-recommends nodejs npm`. Do not add `=version` constraints, major/minor wildcards, or `--allow-downgrades`.
- Use the versions supplied by the current `ubuntu-latest` image and Ubuntu archive. They may change as GitHub updates the runner image and Ubuntu publishes updates. That is expected; do not add workflows or scripts whose purpose is to hold or check those versions.
- Keep `apt-get update` retries where useful for transient archive/network failures. This is reliability handling, not version control.
- Put `/usr/bin` on `GITHUB_PATH` only when needed to ensure an APT-installed executable takes precedence over a runner-provided one.
- Do not add `setup-node`, `setup-python` or similar actions merely to pin a toolchain version. Add a setup action only when the workflow has a concrete requirement that the runner's standard environment cannot meet.

## Reproducibility

Reproducibility comes from the workflow definition, dependency lockfiles, test results, and the runner/job logs and timestamps—not from freezing the runner's system toolchain. When a runner-image update changes behavior, use the recorded job environment and logs to identify the change and fix the actual compatibility issue. Do not pre-emptively pin versions to avoid normal runner updates.

This policy applies to GitHub-hosted `ubuntu-latest` jobs. A Docker image has its own base-image and package lifecycle; do not assume that changing the Actions runner label changes the environment inside a container.

# Repository conventions

## Documentation language

- Write and maintain documentation in English and Swedish.
- Keep the Swedish version under `/sv`, mirroring the English documentation structure where practical.
- Keep both language versions aligned when documentation changes; do not leave one language stale.

## Documentation tooling

- Use Zensical to build and serve the repository documentation.
- Keep Zensical and its complete dependency set pinned in `requirements-docs.txt`.
- Install the pinned documentation toolchain into the ignored repository-local `.venv-docs/`; do not install it into the system Python environment or mix it with application dependencies.
- Python and the virtual-environment support must come from the repository's supported Ubuntu environment. Do not introduce a separate Python toolchain manager or an unpinned documentation dependency.
- Keep documentation build configuration and navigation in the repository. Validate both language versions with the same documentation build.

## Repository-specific guidance

- Keep this file focused on repository facts, conventions, architecture and documentation/tooling requirements. Agent behavior and task execution rules belong in `AGENTS.md`.

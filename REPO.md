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

## Package installation policy

- Zensical 0.1.6 is the sole PyPI exception to the APT-only package requirement. Install it and its complete pinned dependency set only in `.venv-docs/`, using `requirements-docs.txt`.
- Python and virtual-environment support must come from Ubuntu APT. Do not generalize the Zensical exception to any other package or tool.
- Do not bypass dependency, license or security-policy findings; report them and wait for an owner decision when an exception is needed.

## Repository-specific guidance

- Keep this file focused on repository facts, conventions, architecture and documentation/tooling requirements. Agent behavior and task execution rules belong in `AGENTS.md`.

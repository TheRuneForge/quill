# Kontinuerlig integration

| Arbetsflöde | Utlösare | Gör |
|---|---|---|
| `ci.yml` | merge queue | `npm ci` och `npm run validate` i `app/`, torrkörning av `tools/deploy.sh`, verktygstesterna och `tools/check-addresses.mjs`, samt Python-testerna i `kontakter/`; täckningen (c8 och pytest-cov) laddas upp som Cobertura till GitHub Code Quality |
| `pr-ci.yml` | när en pull request markeras redo, och vid push till Dependabots grenar | samma jobb som `ci.yml`, så att rulesetets krävda kontroller också rapporterar på pull requestens huvud; täckningsuppladdningen hoppas över för forks och Dependabot |
| `docs.yml` | `main`, manuell körning | bygger dokumentationen och publicerar den på GitHub Pages från `main`; byggs även på pull requests |
| `security.yml` | merge queue, varje vecka | Semgrep och Trivy (filsystemsskanning) med SARIF-uppladdning till kodskanningen; pull requests från forks laddar inte upp SARIF utan får en textsammanfattning i jobbloggen |
| `pr-security.yml` | när en pull request markeras redo, och vid push till Dependabots grenar | samma jobb och SARIF-kategorier som `security.yml`; forks och Dependabot laddar inte upp SARIF utan får en textsammanfattning i jobbloggen |
| `claude.yml` | kommentarer, granskningar och nya ärenden | Claude Code svarar på förfrågningar i ärenden och pull requests |

Åtgärderna är fästa vid commit-SHA. Merge sker via GitHubs egen merge queue. Tilldelning, säkerhetslarm och beroendeverktyg beskrivs i `docs/agents/repository-automation.md`.

English: see [docs/eng/README.md](https://github.com/TheRuneForge/quill/blob/main/docs/eng/README.md).

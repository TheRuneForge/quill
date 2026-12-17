# Kontinuerlig integration

| Arbetsflöde | Utlösare | Gör |
|---|---|---|
| `ci.yml` | Pull requests mot `dev` eller `main`: öppnad, ny push, återöppnad eller markerad som redo | Validerar appen, torrkör driftsättningen, kör verktygstester och adresskontroller, kör Python-testerna för kontaktverktygen och laddar upp täckningsrapporter när PR:en inte kommer från en fork. |
| `docs.yml` | Dokumentationsändringar i pull requests mot `main` eller pushar till `main`, eller manuell körning; utkast hoppas över | Bygger Zensical-dokumentationen med strikta kontroller. Vid körningar på `main` som inte är pull requests publiceras den även på GitHub Pages. |
| `no-suppressions.yml` | Pull requests | Stoppar nya direktiv som tystar kodanalys eller lintning i ändringsdiffen. |
| `release-please.yml` | Pushar till `main` eller manuell körning | Skapar eller uppdaterar Release Please-pull requesten. |
| `dependabot-automerge.yml` | Pull requests; jobbet körs bara för Dependabot | Godkänner Dependabot-PR:er och begär squash-auto-merge för icke-majoruppdateringar. Obligatoriska kontroller och skyddsregler gäller fortfarande. |

Det finns inga incheckade arbetsflöden för `security.yml`, `pr-security.yml`, `claude.yml`, `assign.yml` eller `security-alert-issues.yml`. GitHub Actions kör alltså inga Semgrep- eller Trivy-skanningar i det här repot. Beskriv inte sådana skanningar, automatisk ärendetilldelning, automatiska säkerhetsärenden eller Claude Code-hantering som aktiv automation.

Workflow-actions använder valda release-taggar. `.github/workflows/actions.lock` dokumenterar deras upplösta commit-SHA:er men ändrar inte referenserna i workflow-filerna. Uppdatera låsfilen när en action-referens ändras.

Pull requests hålls som Draft medan arbetet pågår. En färdig CodeRabbit-granskning av exakt aktuell commit krävs; en grön kontroll eller en överhoppad granskning räcker inte. Ändras PR:en efter granskningen krävs en ny granskning. Ägaren måste uttryckligen godkänna den specifika PR:en före merge. Använd squash. Aktivera inte auto-merge utan uttryckligt godkännande för just den PR:en. Repot använder ingen merge-kö. Ändra inte regler eller skydd i GitHub som del av en kodändring.

Beroendeuppdateringar konfigureras i `.github/dependabot.yml`. Arbetsflödet `.github/workflows/dependabot-automerge.yml` godkänner Dependabot-PR:er och begär squash-auto-merge för icke-majoruppdateringar; majoruppdateringar hanteras manuellt. Botens godkännande ersätter inte ägarens godkännande och kringgår inte obligatoriska kontroller eller skyddsregler. Granskningsreglerna finns i repots `AGENTS.md`.

English: see [Continuous integration](english/continuous-integration.md).

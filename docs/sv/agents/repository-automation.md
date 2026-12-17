# Automatisering i repot

Vad repot gör automatiskt och vad det behöver från ägaren. Läs detta innan du ändrar mergeprocessen eller ett beroendeverktyg.

## Pull request-livscykel och mergepolicy

### Grenar och skydd

- dev tas bort efter den här synkroniseringen. När grenen är borttagen riktas feature- och underhålls-PR:er mot main.
- main blir den skyddade integrations- och releasegrenen när dev har tagits bort. Den pågående synkroniseringen från dev till main styrs av ägaren.
- Pusha aldrig direkt till en skyddad gren. Det aktiva main-rulesetet gäller standardgrenen; API:t för tillämpliga regler returnerar inga regler för dev. Klassisk branch protection har inte verifierats. Kontrollera alltid reglerna för målgrenen.
- Rulesets tillåter endast squash, kräver linjär historik och skyddar grenarna mot borttagning och icke-fast-forward-uppdateringar. `main` kräver CodeQL och eventuella projektspecifika byggkontroller. CodeRabbit hanteras som ett separat krav på genomförd granskning, inte som en obligatorisk GitHub-statuskontroll: SKIPPED och Review rate limited kan passera utan att någon granskning har genomförts.
- Det finns ingen CODEOWNERS-fil i repot, så CODEOWNERS tillämpar inga sökvägsbaserade ägarkrav. Följ det aktiva GitHub-rulesetet och de vanliga granskningskraven för workflow- och säkerhetskänsliga ändringar.
- Alla fem repos tillåter auto-merge och squash, inaktiverar merge- och rebase-commits och tar automatiskt bort mergade head-grenar. Auto-merge måste ändå aktiveras separat för varje PR.
- Ingen merge-kö används. Lägg inte till en kö eller `merge_group`-triggers utan uttrycklig begäran från ägaren.

### Standardflöde

1. Öppna en Draft-PR och låt den vara Draft medan arbetet pågår.
2. Slutför lokala tester, lintning, kodgranskning och säkerhetsgranskning. Samla fixar och pushar; använd inte CI för iterativ felsökning.
3. När ändringen är färdig, markera PR:en Ready for review. Det kan starta automatisk CodeRabbit-granskning endast där repot är berättigat; publika repos med färre än 10 stjärnor får ingen automatisk granskning. Aktivera inte auto-merge ännu.
4. Verifiera att CodeRabbit har granskat aktuell PR-commit. SKIPPED, Review rate limited eller en grön status utan en faktisk granskning räcker inte. I dessa publika repos med färre än 10 stjärnor startas granskningen manuellt, antingen genom kryssrutan Trigger review i CodeRabbits statuskommentar eller genom kommentaren @coderabbitai review. Kommentaren granskar commits som pushats sedan föregående granskning. Om CodeRabbit säger att senaste committen redan granskats och en fullständig ny granskning behövs, använd @coderabbitai full review. Kontrollera att granskningskvittots commit-SHA motsvarar aktuell PR-head. Vid kvotbegränsning: kontrollera med @coderabbitai rate limit, vänta tills kapacitet fyllts på och använd sedan en av metoderna en gång. Undvik upprepade begäranden och onödiga pushar. Varje ny commit efter granskning kräver en ny granskning före merge.
5. Bedöm alla granskningsfynd och åtgärda eller motivera dem. Ägaren måste uttryckligen godkänna just denna PR; ett teamgodkännande eller rulesetets obligatoriska godkännanden ersätter inte det beslutet. Hämta SHA-värdet från den senaste CodeRabbit-granskningen och kontrollera att det motsvarar aktuell PR-head. Kontrollera att samtliga obligatoriska statuskontroller är gröna och att alla obligatoriska mänskliga godkännanden finns. Aktivera först därefter auto-merge med squash och --match-head-commit "$REVIEWED_HEAD_SHA". Det binder aktiveringen till den granskade committen.
6. När granskad head, obligatoriska kontroller och godkännanden är uppfyllda kan GitHub squash-merga PR:en omedelbart. Frys head fram till merge. Kringgå, försvaga eller ta aldrig bort skydd i tysthet. Om en ny commit tillkommer före merge ska auto-merge stängas av och granskningsflödet göras om.
7. Om ett nytt fynd kommer eller någon pushar en ny commit före merge: stäng av auto-merge omedelbart, återför PR:en till Draft, åtgärda alla fynd i en sammanhängande ändring, validera lokalt, markera den Ready igen och invänta en ny CodeRabbit-granskning av den nya committen innan auto-merge aktiveras. Pusha inte nytt arbete till en Ready-PR utan att begära en ny granskning.
8. Efter lyckad squash-merge tar GitHub automatiskt bort head-grenen. Om ett fel upptäcks senare, öppna en ny korrigerande PR; skriv inte om delad historik och behandla inte merge till `main` som oåterkallelig.

### Knyt auto-merge till den granskade committen

Hämta commit-SHA från CodeRabbits senaste inskickade granskning och jämför den med aktuell PR-head innan auto-merge aktiveras. Använd samma SHA med GitHub CLI-flaggan --match-head-commit:

~~~sh
set -euo pipefail
PR=123
REVIEWED_HEAD_SHA="$(gh pr view "$PR" --json reviews --jq '[.reviews[] | select(.author.login == "coderabbitai")][-1].commit.oid')"
CURRENT_HEAD_SHA="$(gh pr view "$PR" --json headRefOid --jq '.headRefOid')"
test -n "$REVIEWED_HEAD_SHA"
test "$REVIEWED_HEAD_SHA" = "$CURRENT_HEAD_SHA"
# Sätt endast efter att ägaren uttryckligen godkänt just denna PR.
test "${OWNER_APPROVED:-}" = "yes"
gh pr merge "$PR" --auto --squash --match-head-commit "$REVIEWED_HEAD_SHA"
~~~

Sätt OWNER_APPROVED=yes först när ägaren uttryckligen har godkänt just denna PR; ett teamgodkännande ersätter inte det. Detta hindrar auto-merge från att aktiveras för en annan head än den som granskades. Pusha inte efter att auto-merge aktiverats. Om en ny commit tillkommer, stäng av auto-merge och gör om granskningsflödet.

### CodeRabbit och granskningskvoter

CodeRabbit är ett krav i PR-processen på att granskningen faktiskt ska vara genomförd, inte en obligatorisk GitHub-statuskontroll. SKIPPED eller en godkänd Review rate limited-kontroll kan förekomma utan att någon granskning har genomförts. Räkna aldrig något av detta som bevis på granskning.

Den inkluderade granskningskvoten gäller per utvecklaridentitet och fylls på över ett rullande tidsfönster, inte genom en full återställning varje hel timme. Den faktiska påfyllningstakten anpassas och kan vara lägre än planens angivna maxnivå. Använd granskningskvittot eller @coderabbitai rate limit för att se aktuell kapacitet. Om kvoten är slut, vänta; aktivera inte auto-merge under väntetiden. Bind aktiveringen till granskad commit med --match-head-commit och pusha inte efter att auto-merge aktiverats.

Om granskningar ska stoppas tills inkluderad kapacitet fyllts på, aktivera inte **Pay as you go file reviews**. Om valet **After included review limits** finns, ställ det på **Off**. Välj inte **Automatic** eller **On demand** om ägaren inte uttryckligen har godkänt betalda granskningar över kvoten.

### CodeRabbit Configuration V3

Kopiera inte en V2-YAML-konfiguration och lägg bara till `version: 3`. V3 ändrar konfigurationsstrukturen och de kanoniska fältnamnen; okända eller utfasade nycklar översätts inte automatiskt. V3:s egna pre-merge-kontroller och sökvägsinstruktioner hanteras som Markdown-filer under `.coderabbit/`, medan repot aktiverar konfigurationen via sin primära `.coderabbit.yaml` eller `.coderabbit.config.ts`. Migrera enligt CodeRabbits aktuella V3-guide och validera den effektiva konfigurationen innan den används. Skapa inte en repo-konfigurationsfil enbart för att styra granskningskvoten: kvotfortsättning är en organisationsinställning för fakturering, inte ett V3-alternativ i repo-YAML.

Dessa publika repos har färre än 10 stjärnor och får därför ingen automatisk CodeRabbit-granskning. Starta en manuell granskning med antingen kryssrutan Trigger review i statuskommentaren eller kommentaren @coderabbitai review. Kommentaren granskar endast commits som pushats efter föregående granskning; använd @coderabbitai full review för att granska hela ändringsmängden. Utgå inte från att Ready-status startar granskningen. Bind auto-merge till den granskade SHA:n med --match-head-commit och pusha inte efter aktivering. Om automatisk granskning blir tillgänglig senare, undvik inkrementella granskningar vid varje push så att ett färdigt PR-arbete inte förbrukar onödiga granskningshändelser. Kontrollera effektiv konfiguration med @coderabbitai configuration.

Den inkluderade kvoten gäller per utvecklare och fylls på rullande. Adaptiva fair-use-gränser kan sänka påfyllningen per timme; granskningskvittot och `@coderabbitai rate limit` visar aktuell takt och återstående granskningar. Se CodeRabbits dokumentation om [granskningskvoter](https://docs.coderabbit.ai/management/rate-limits.md) och [användningsbaserade granskningar](https://docs.coderabbit.ai/management/usage-based-addon.md) för detaljer om fortsättning och fakturering.

Status- och förloppsmeddelanden är endast information. De gör inte en överhoppad eller kvotbegränsad granskning till en genomförd granskning. Verifiera alltid själva granskningen innan auto-merge aktiveras.

### Processdiagram

~~~mermaid
flowchart TD
    A[Featuregren] --> B[Draft-PR mot main]
    B --> C[Lokala tester samt kod- och säkerhetsgranskning]
    C --> D{Är fynden åtgärdade?}
    D -- Nej --> C
    D -- Ja --> E[Markera Ready for review]
    E --> F{Är CodeRabbit-granskningen klar?}
    F -- Nej --> G{Är kvoten slut?}
    G -- Ja --> H[Kontrollera kvot och invänta påfyllning]
    H --> I[Starta en granskning när kapacitet finns]
    I --> F
    G -- Nej --> J[Undersök saknad eller överhoppad granskning]
    J --> F
    F -- Ja --> K[Är fynden åtgärdade eller uttryckligen bedömda?]
    K -- Nej --> X[Återgå till Draft; åtgärda och validera lokalt]
    X --> C
    K -- Ja --> Y{Har en ny commit pushats efter granskningen?}
    Y -- Ja --> X
    Y -- Nej --> L[Är alla obligatoriska kontroller och godkännanden klara?]
    L -- Nej --> M[Vänta; håll auto-merge avstängt]
    M --> L
    L -- Ja --> N[Aktivera SHA-bunden auto-merge med squash]
    N --> O[GitHub squash-mergar PR:en]
    O --> P[GitHub tar bort den mergade grenen]
    P --> Q[Upptäcks ett fel senare?]
    Q -- Ja --> R[Öppna en ny korrigerande PR]
    Q -- Nej --> S[Fortsätt utvecklingen]
~~~

## Etiketter

Repot har inget .github/workflows/labeler.yml eller .github/labeler.yml. Underhållarna sätter etiketter på issues och pull requests manuellt; ingen automatisk synkronisering utifrån sökväg eller titel är konfigurerad. Dependabot-PR:er får däremot etiketten dependencies via .github/dependabot.yml.

## Ansvariga

Repot har inget .github/workflows/assign.yml. Underhållarna tilldelar issues och pull requests manuellt när det behövs. Dependabot-PR:er är undantaget och tilldelas automatiskt enligt .github/dependabot.yml.

## Säkerhetslarm

Repot har inget .github/workflows/security-alert-issues.yml. Bevaka Dependabot-, code-scanning- och secret-scanning-larm i repots flik Security och via GitHubs aviseringar. Förvänta dig inte att larm automatiskt skapar, tilldelar, öppnar igen eller stänger issues.

## Beroenden

Dependabot (.github/dependabot.yml) är det enda verktyget för beroendeuppdateringar. Det uppdaterar workflow-actions, npm-paketen i app/, Docker-basbildens digest och compose-bilder samt Python-kraven i repo-roten och under kontakter/. Det körs varje vecka, väntar sju dagar efter en release (cooldown), grupperar minor- och patchuppdateringar, märker PR:erna dependencies, tilldelar ägaren och använder titeln chore(deps). Arbetsflödet `.github/workflows/dependabot-automerge.yml` godkänner Dependabot-PR:er och begär squash-auto-merge för minor- och patchuppdateringar; majoruppdateringar hanteras manuellt. Botens godkännande ersätter inte ägarens godkännande och kringgår inte obligatoriska kontroller eller skyddsregler.

## Kodtäckning

ci.yml laddar upp två Cobertura XML-rapporter till GitHub Code Quality med actions/upload-code-coverage: app/coverage/cobertura-coverage.xml från npm run test:coverage (c8, etikett code-coverage/c8) och kontakter/coverage.xml från pytest --cov (etikett code-coverage/pytest). Uppladdningsjobben har code-quality: write. Uppladdningen hoppas över för PR:er från forks, som får en skrivskyddad token. En bot kommenterar kodtäckningen endast på pull requests mot dev som inte enbart ändrar dokumentation. Regeln Restrict code coverage är inte aktiverad; den måste i så fall ställas in i ruleset tillsammans med varje täckningsjobb som obligatorisk statuskontroll.

## Cloudflare-statuskontroll

Workers Builds rapporterar en kontroll på grenar som den bygger. På main gör den en deploy; på andra grenar, inklusive PR-grenar, kör tools/setup.mjs en skrivskyddad torrkörning och underkänner bygget om den misslyckas. wrangler.jsonc i repo-roten innehåller alla Worker-inställningar (resurser, loggar, traces, Issues och blocket previews), så inget av detta ställs in i kontrollpanelen. tools/setup.mjs håller produktions- och förhandsgranskningskommandona samt produktions-deploy-kommandot synkroniserade via Builds API. Aktivera Preview Builds så att PR-grenar får kontrollen. Bekräfta att den rapporteras på en test-PR innan kontrollen görs obligatorisk. Repot använder ingen merge-kö och har inga kögrenar.

En förhandsgranskning bygger och kör repots egen kod (npm ci, testerna och skriptet) från den pushade grenen. Ge förhandsgranskningar en egen build-token (Settings → Builds → API token for previews) med endast läsbehörighet; steget läser och torrkör, och skriptet döljer tokenen från själva torrkörningen. Återanvänd aldrig produktionstokenen där och begränsa pushar till grenar till personer du litar på.

## Installationsguide

Med Workers Builds hittar eller skapar tools/setup.mjs Cloudflare Access-applikationen quill-setup. Endast ADMIN_EMAIL får öppna /admin, /setup, /setup.html, /setup.js och /api/setup/*; saknade sökvägar läggs till i en befintlig applikation vars policy är en tillåtelselista med den adressen. En värd utan sökväg eller en wildcard-destination som täcker en sökväg (till exempel host/*) räknas som täckning; en ensam * gör det aldrig. Skriptet skriver teamdomänen och audience-taggen till Workerns variabler ACCESS_TEAM_DOMAIN och ACCESS_AUD samt skapar Worker-hemligheten MAIL_CRED_KEY en gång. Workern kontrollerar själv Access-tokenen (app/src/access-jwt.ts), så guiden är avstängd när variablerna är tomma. Om uppdateringen misslyckas fortsätter deploymenten. Befintliga Worker-variabler bevaras bara om tools/setup.mjs kan hämta dem via Worker Settings API; om även den begäran misslyckas och byggvärdena är tomma kan deploymenten skriva tomma värden. Guiden är aktiv endast när giltiga Access-värden finns. Befintliga värden lägger inte automatiskt till saknade sökvägar i Access-applikationen, så guidens URL:er kan förbli otillgängliga tills sökvägarna täcks. Innan en administratör finns omdirigeras / till /setup; därefter kan endast en inloggad administratör öppna den igen. Guiden sparar e-postinställningar krypterat i tabellen app_settings, och värden som sätts vid bygget har företräde. Build-tokenen behöver de Access-behörigheter som listas i README. Docker och tools/deploy.sh skapar ingen Access-applikation, så guiden är avstängd där.

## GitHub Actions-referenser

Behåll GitHub Actions-referenser på valda release-taggar; upplösta commit-SHA:er dokumenteras i `.github/workflows/actions.lock`. Uppdatera låsfilen med `gh actions-lock` när en workflow-action ändras.

# Automatisering i repot

Vad repot gör automatiskt och vad det behöver från ägaren. Läs detta innan du ändrar mergeprocessen eller ett beroendeverktyg.

## Pull request-livscykel och mergepolicy

### Grenar och skydd

- dev tas bort efter den här synkroniseringen. När grenen är borttagen riktas feature- och underhålls-PR:er mot main.
- main blir den skyddade integrations- och releasegrenen när dev har tagits bort. Den pågående synkroniseringen från dev till main styrs av ägaren.
- Pusha aldrig direkt till en skyddad gren. Det aktiva main-rulesetet gäller standardgrenen; API:t för tillämpliga regler returnerar inga regler för dev. Klassisk branch protection har inte verifierats. Kontrollera alltid reglerna för målgrenen.
- Rulesets tillåter endast squash, kräver linjär historik och skyddar grenarna mot borttagning och icke-fast-forward-uppdateringar. `main` kräver CodeQL och eventuella projektspecifika byggkontroller. CodeRabbit är en separat granskningsgate endast när ägaren uttryckligen har aktiverat och godkänt det för den specifika PR:en. Om integrationen är avstängd eller inte godkänd ska granskningen göras manuellt. SKIPPED, Review rate limited och grön status utan inskickad granskning räknas aldrig som en genomförd granskning.
- Det finns ingen CODEOWNERS-fil i repot, så CODEOWNERS tillämpar inga sökvägsbaserade ägarkrav. Följ det aktiva GitHub-rulesetet och de vanliga granskningskraven för workflow- och säkerhetskänsliga ändringar.
- Alla fem repos tillåter auto-merge och squash, inaktiverar merge- och rebase-commits och tar automatiskt bort mergade head-grenar. Auto-merge måste ändå aktiveras separat för varje PR.
- Ingen merge-kö används. Lägg inte till en kö eller `merge_group`-triggers utan uttrycklig begäran från ägaren.

### Standardflöde

1. Öppna en Draft-PR och låt den vara Draft medan arbetet pågår.
2. Slutför lokala tester, lintning, manuell kodgranskning och säkerhetsgranskning. Samla fixar och pushar; använd inte CI för iterativ felsökning.
3. När implementationen och de lokala kontrollerna är klara, markera PR:en Ready for review. Aktivera inte auto-merge.
4. Skicka begärda review-förfrågningar och kontrollera två gånger om granskningarna har kommit. Efter den andra kontrollen ska PR:en tillbaka till Draft, oavsett om granskningarna kommit eller inte.
5. I Draft görs en ny fullständig granskning av hela PR:en: varje ändrad fil och diff gås igenom rad för rad, ord för ord och tecken för tecken. Upprepa relevanta kod-, säkerhets- och beroendegranskningar samt tester, byggen, lintning och repo-kontroller. Åtgärda alla fynd lokalt i sammanhängande signerade commits och upprepa granskning och validering tills inget olöst fynd återstår.
6. CodeRabbit eller annan granskningsbot får endast aktiveras eller triggas om ägaren uttryckligen godkänt det för just denna PR. Om botgranskning är avstängd eller inte godkänd ska den inte kringgås; slutför granskningen manuellt och rapportera att botgranskning saknas.
7. Markera PR:en Ready först när hela granskningen och valideringen är ren. Ägaren måste uttryckligen godkänna just denna PR. Kontrollera att obligatoriska statuskontroller är gröna och att alla obligatoriska mänskliga godkännanden finns. Aktivera endast auto-merge med squash om ägaren uttryckligen godkänt auto-merge för PR:en, och bind det till den granskade SHA:n.
8. Om ett nytt fynd kommer eller en ny commit pushas före merge: stäng av auto-merge omedelbart, återför PR:en till Draft, åtgärda hela fyndmängden, validera lokalt och upprepa granskningsflödet. Pusha inte nytt arbete till en Ready-PR.
9. Efter lyckad squash-merge tar GitHub automatiskt bort head-grenen. Om ett fel upptäcks senare, öppna en ny korrigerande PR; skriv inte om delad historik.

### Knyt auto-merge till den granskade committen

När den manuella granskningen är klar, hämta aktuell head-SHA och behandla den som den granskade committen. Kontrollera att den inte har ändrats innan auto-merge aktiveras:

~~~fish
set PR 123
set REVIEWED_HEAD_SHA "<SHA du faktiskt granskade>"
set CURRENT_HEAD_SHA (gh pr view "$PR" --json headRefOid --jq .headRefOid)
test -n "$REVIEWED_HEAD_SHA"; or exit 1
test "$REVIEWED_HEAD_SHA" = "$CURRENT_HEAD_SHA"; or exit 1
# Sätt endast efter att ägaren uttryckligen godkänt just denna PR och auto-merge.
test "$OWNER_APPROVED" = yes; or exit 1
gh pr merge "$PR" --auto --squash --match-head-commit "$REVIEWED_HEAD_SHA"
~~~

Sätt `OWNER_APPROVED` i fish med `set -gx OWNER_APPROVED yes` först när ägaren uttryckligen har godkänt just denna PR och auto-merge. Om head ändras efter granskningen ska auto-merge inte aktiveras; återför PR:en till Draft och gör om fullgranskningen.

## Etiketter

Repot har inget .github/workflows/labeler.yml eller .github/labeler.yml. Underhållarna sätter etiketter på issues och pull requests manuellt; ingen automatisk synkronisering utifrån sökväg eller titel är konfigurerad. Dependabot-PR:er får däremot etiketten dependencies via .github/dependabot.yml.

## Ansvariga

Repot har inget .github/workflows/assign.yml. Underhållarna tilldelar issues och pull requests manuellt när det behövs. Dependabot-PR:er är undantaget och tilldelas automatiskt enligt .github/dependabot.yml.

## Säkerhetslarm

Repot har inget .github/workflows/security-alert-issues.yml. Bevaka Dependabot-, code-scanning- och secret-scanning-larm i repots flik Security och via GitHubs aviseringar. Förvänta dig inte att larm automatiskt skapar, tilldelar, öppnar igen eller stänger issues.

## Beroenden

Arbetsflödet `.github/workflows/dependabot-automerge.yml` godkänner aldrig en PR självt. Det begär squash-auto-merge för minor- och patchuppdateringar först när repoägaren (`DataRunesmith`) har godkänt exakt aktuell head. En ny push, återgång till Draft, avvisad granskning eller annan granskning än godkännande stänger av väntande auto-merge. Majoruppdateringar hanteras manuellt; obligatoriska kontroller, granskningstrådar och skyddsregler gäller fortfarande.

## Kodtäckning

ci.yml laddar upp två Cobertura XML-rapporter till GitHub Code Quality med actions/upload-code-coverage: app/coverage/cobertura-coverage.xml från npm run test:coverage (c8, etikett code-coverage/c8) och kontakter/coverage.xml från pytest --cov (etikett code-coverage/pytest). Uppladdningsjobben har code-quality: write. Uppladdningen hoppas över för PR:er från forks, som får en skrivskyddad token. En bot kommenterar kodtäckningen endast på pull requests mot dev som inte enbart ändrar dokumentation. Regeln Restrict code coverage är inte aktiverad; den måste i så fall ställas in i ruleset tillsammans med varje täckningsjobb som obligatorisk statuskontroll.

## Cloudflare-statuskontroll

Workers Builds rapporterar en kontroll på grenar som den bygger. På main gör den en deploy; på andra grenar, inklusive PR-grenar, kör tools/setup.mjs en skrivskyddad torrkörning och underkänner bygget om den misslyckas. wrangler.jsonc i repo-roten innehåller alla Worker-inställningar (resurser, loggar, traces, Issues och blocket previews), så inget av detta ställs in i kontrollpanelen. tools/setup.mjs håller produktions- och förhandsgranskningskommandona samt produktions-deploy-kommandot synkroniserade via Builds API. Aktivera Preview Builds så att PR-grenar får kontrollen. Bekräfta att den rapporteras på en test-PR innan kontrollen görs obligatorisk. Repot använder ingen merge-kö och har inga kögrenar.

En förhandsgranskning bygger och kör repots egen kod (npm ci, testerna och skriptet) från den pushade grenen. Ge förhandsgranskningar en egen build-token (Settings → Builds → API token for previews) med endast läsbehörighet; steget läser och torrkör, och skriptet döljer tokenen från själva torrkörningen. Återanvänd aldrig produktionstokenen där och begränsa pushar till grenar till personer du litar på.

## Installationsguide

Med Workers Builds hittar eller skapar tools/setup.mjs Cloudflare Access-applikationen quill-setup. Endast ADMIN_EMAIL får öppna /admin, /admin/*, /setup, /setup.html, /setup.js och /api/setup/*; saknade sökvägar läggs till i en befintlig applikation vars policy är en tillåtelselista med den adressen. En värd utan sökväg eller en wildcard-destination som täcker en sökväg (till exempel host/*) räknas som täckning; en ensam * gör det aldrig. Skriptet skriver teamdomänen och audience-taggen till Workerns variabler ACCESS_TEAM_DOMAIN och ACCESS_AUD samt skapar Worker-hemligheten MAIL_CRED_KEY en gång. Workern kontrollerar själv Access-tokenen (app/src/access-jwt.ts), så guiden är avstängd när variablerna är tomma. Om uppdateringen misslyckas fortsätter deploymenten. Befintliga Worker-variabler bevaras bara om tools/setup.mjs kan hämta dem via Worker Settings API; om även den begäran misslyckas och byggvärdena är tomma kan deploymenten skriva tomma värden. Guiden är aktiv endast när giltiga Access-värden finns. Befintliga värden lägger inte automatiskt till saknade sökvägar i Access-applikationen, så guidens URL:er kan förbli otillgängliga tills sökvägarna täcks. Innan en administratör finns omdirigeras / till /setup; därefter kan endast en inloggad administratör öppna den igen. Guiden sparar e-postinställningar krypterat i tabellen app_settings, och värden som sätts vid bygget har företräde. Build-tokenen behöver de Access-behörigheter som listas i README. Docker skapar ingen Access-applikation. tools/deploy.sh skapar inte heller någon automatiskt, men guiden fungerar om en Access-applikation konfigureras manuellt och giltiga ACCESS_TEAM_DOMAIN- och ACCESS_AUD-värden anges. Utan de värdena är guiden avstängd.

## GitHub Actions-referenser

Behåll GitHub Actions-referenser på valda release-taggar; upplösta commit-SHA:er dokumenteras i `.github/workflows/actions.lock`. Uppdatera låsfilen med `gh actions-lock` när en workflow-action ändras.

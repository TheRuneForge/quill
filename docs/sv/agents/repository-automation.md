# Automatisering i repot

Den här sidan beskriver vad repot faktiskt kör. Leveransreglerna i `AGENTS.md` gäller före den här beskrivningen.

## Pull requests och merge

- De enda långlivade grenarna är `main` och `dev`.
- Feature- och underhålls-PR:er riktas mot `dev`. `main` är releasegrenen; endast ägaren för över granskade ändringar från `dev` till `main`.
- Bottar och agenter får aldrig skapa eller merga en PR från `dev` till `main` eller på annat sätt hantera överföringen till `main`.
- Låt aktivt arbete ligga som Draft. Slutför implementationen och relevanta lokala kontroller innan PR:en markeras Ready.
- Externa CI-kontroller och mänskliga granskningar är slutlig verifiering efter Ready, inte felsökningsverktyg.
- Trigga inte CodeRabbit eller någon annan extern granskningsbot utan uttryckligt godkännande för just den PR:en. Använd inte betalda eller användningsbaserade granskningstjänster utan uttryckligt godkännande.
- Ägaren måste uttryckligen godkänna den specifika PR:en före merge. Använd squash; aktivera inte auto-merge utan uttryckligt godkännande för just den PR:en.
- Dependabot-arbetsflödet får aktivera squash-auto-merge endast för icke-major-uppdateringar som inte är Draft och som riktas mot `dev`, efter att `DataRunesmith` har godkänt exakt aktuell head. Arbetsflödet godkänner aldrig PR:er självt och agerar aldrig på `main`.
- Repot använder ingen merge-kö. Kringgå eller försvaga aldrig grenregler och ändra inte GitHubs rulesets eller repo-inställningar som del av en kodändring.

## Etiketter

Repot har inget .github/workflows/labeler.yml eller .github/labeler.yml. Underhållarna sätter etiketter på issues och pull requests manuellt; ingen automatisk synkronisering utifrån sökväg eller titel är konfigurerad. Dependabot-PR:er får däremot etiketten dependencies via .github/dependabot.yml.

## Ansvariga

Repot har inget .github/workflows/assign.yml. Underhållarna tilldelar issues och pull requests manuellt när det behövs. Dependabot-PR:er är undantaget och tilldelas automatiskt enligt .github/dependabot.yml.

## Säkerhetslarm

Repot har inget .github/workflows/security-alert-issues.yml. Bevaka Dependabot-, code-scanning- och secret-scanning-larm i repots flik Security och via GitHubs aviseringar. Förvänta dig inte att larm automatiskt skapar, tilldelar, öppnar igen eller stänger issues.

## Beroenden

Arbetsflödet `.github/workflows/dependabot-automerge.yml` godkänner aldrig en PR självt. Det begär squash-auto-merge för minor- och patchuppdateringar först när repoägaren (`DataRunesmith`) har godkänt exakt aktuell head. En ny push, återgång till Draft, avvisad granskning eller annan granskning än godkännande stänger av väntande auto-merge. Majoruppdateringar hanteras manuellt; obligatoriska kontroller, granskningstrådar och skyddsregler gäller fortfarande.

## Kodtäckning

ci.yml laddar upp två Cobertura XML-rapporter till GitHub Code Quality med actions/upload-code-coverage: app/coverage/cobertura-coverage.xml från npm run test:coverage (c8, etikett code-coverage/c8) och kontakter/coverage.xml från pytest --cov (etikett code-coverage/pytest). Uppladdningsjobben har code-quality: write. Uppladdningen hoppas över för PR:er från forks, som får en skrivskyddad token. Regeln Restrict code coverage är inte aktiverad; den måste i så fall ställas in i ruleset tillsammans med varje täckningsjobb som obligatorisk statuskontroll.

## Cloudflare-statuskontroll

Workers Builds rapporterar en kontroll på grenar som den bygger. På main gör den en deploy; på andra grenar, inklusive PR-grenar, kör tools/setup.mjs en skrivskyddad torrkörning och underkänner bygget om den misslyckas. wrangler.jsonc i repo-roten innehåller alla Worker-inställningar (resurser, loggar, traces, Issues och blocket previews), så inget av detta ställs in i kontrollpanelen. tools/setup.mjs håller produktions- och förhandsgranskningskommandona samt produktions-deploy-kommandot synkroniserade via Builds API. Aktivera Preview Builds så att PR-grenar får kontrollen. Bekräfta att den rapporteras på en test-PR innan kontrollen görs obligatorisk. Repot använder ingen merge-kö och har inga kögrenar.

En förhandsgranskning bygger och kör repots egen kod (npm ci, testerna och skriptet) från den pushade grenen. Ge förhandsgranskningar en egen build-token (Settings → Builds → API token for previews) med endast läsbehörighet; steget läser och torrkör, och skriptet döljer tokenen från själva torrkörningen. Återanvänd aldrig produktionstokenen där och begränsa pushar till grenar till personer du litar på.

## Installationsguide

Med Workers Builds hittar eller skapar tools/setup.mjs Cloudflare Access-applikationen quill-setup. Endast ADMIN_EMAIL får öppna /admin, /admin/*, /setup, /setup.html, /setup.js och /api/setup/*; saknade sökvägar läggs till i en befintlig applikation vars policy är en tillåtelselista med den adressen. En värd utan sökväg eller en wildcard-destination som täcker en sökväg (till exempel host/*) räknas som täckning; en ensam * gör det aldrig. Skriptet skriver teamdomänen och audience-taggen till Workerns variabler ACCESS_TEAM_DOMAIN och ACCESS_AUD samt skapar Worker-hemligheten MAIL_CRED_KEY en gång. Workern kontrollerar själv Access-tokenen (app/src/access-jwt.ts), så guiden är avstängd när variablerna är tomma. Om uppdateringen misslyckas fortsätter deploymenten. Befintliga Worker-variabler bevaras bara om tools/setup.mjs kan hämta dem via Worker Settings API; om även den begäran misslyckas och byggvärdena är tomma kan deploymenten skriva tomma värden. Guiden är aktiv endast när giltiga Access-värden finns. Befintliga värden lägger inte automatiskt till saknade sökvägar i Access-applikationen, så guidens URL:er kan förbli otillgängliga tills sökvägarna täcks. Innan en administratör finns omdirigeras / till /setup; därefter kan endast en inloggad administratör öppna den igen. Guiden sparar e-postinställningar krypterat i tabellen app_settings, och värden som sätts vid bygget har företräde. Build-tokenen behöver de Access-behörigheter som listas i README. Docker skapar ingen Access-applikation. tools/deploy.sh skapar inte heller någon automatiskt, men guiden fungerar om en Access-applikation konfigureras manuellt och giltiga ACCESS_TEAM_DOMAIN- och ACCESS_AUD-värden anges. Utan de värdena är guiden avstängd.

## GitHub Actions-referenser

Behåll GitHub Actions-referenser på valda release-taggar; upplösta commit-SHA:er dokumenteras i `.github/workflows/actions.lock`. Uppdatera låsfilen med `gh actions-lock` när en workflow-action ändras.

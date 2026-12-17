# Quill

Ett webbverktyg för att skriva brev till politiker, myndigheter och redaktioner från sitt eget e-postkonto. Brev skickas via SMTP eller Microsoft Graph. Resend kan användas för verifierings- och lösenordsmejl. Mailkontots inloggningsuppgifter krypteras; mottagarnas namn och adresser lagras som vanliga värden i D1 och är inte applikationskrypterade.

Appen är en Cloudflare Worker (i `app/`) med D1, KV, R2, köer och Durable Objects. Alla inställningar är platshållare av typen `__NAMN__`, så ingen miljöspecifik uppgift ligger i koden: dina egna värden ligger i en fil som git ignorerar, eller i byggvariabler hos Cloudflare. I `kontakter/` finns Python-verktyg som underhåller kontaktregistret.

## Kör en egen kopia

Det finns tre sätt, och alla ger samma app. Välj ett.

| Sätt | Du behöver | Körs på |
|---|---|---|
| [Docker](#docker) | Docker | Din egen dator eller server |
| [Direkt med Wrangler](#direkt-med-wrangler) | Node.js 24, ett Cloudflare-konto | Cloudflare |
| [Cloudflare Workers Builds](#cloudflare-workers-builds) | Ett GitHub- eller GitLab-konto, ett Cloudflare-konto | Cloudflare, vid varje push till `main` |

Ett GitHub- eller GitLab-konto behövs bara för det sista. För de två första räcker det att ladda ned källkoden som ZIP-fil eller klona den.

### Docker

```sh
ADMIN_EMAIL='du@example.com' ADMIN_PASSWORD='ett-langt-losenord-som-du-valt' docker compose up -d
```

Öppna <http://localhost:8787> och logga in med den adressen och det lösenordet (minst 12 tecken); administratörskontot skapas en gång, vid första starten. Lösenordet får inte innehålla enkelt citattecken, `$` eller omvänt snedstreck. All data, även en genererad krypteringsnyckel, sparas i volymen `data`, så säkerhetskopiera den volymen. Utan e-postinställningar bekräftas nya konton direkt. Om appen ska skicka bekräftelse- och lösenordsmejl sätter du också `SYSTEM_FROM_ADDRESS` tillsammans med antingen `RESEND_API_KEY` eller `SYSTEM_SMTP_HOST`, `SYSTEM_SMTP_PORT`, `SYSTEM_SMTP_USER` och `SYSTEM_SMTP_PASSWORD`. Sätt `PUBLIC_HOST` till värdnamnet som appen nås på; länkarna i mejlen använder det. I stället för att skriva värdena på kommandoraden kan du lägga dem i en fil med namnet `.env` bredvid `compose.yaml`; git ignorerar den.

Porten publiceras bara på den här datorn. För att nå appen från andra datorer sätter du en omvänd proxy med HTTPS framför den; `BIND_ADDRESS=0.0.0.0` publicerar porten okrypterad på alla nätverksgränssnitt, så använd det bara i ett nätverk du litar på. Använd Docker Engine 28.3.3 eller senare; äldre versioner låter andra datorer i samma nätverk nå portar som publicerats på 127.0.0.1.

### Dina värden hos Cloudflare

De två Cloudflare-sätten använder samma icke-hemliga värden. De står i `cloudflare.example.env`; hemligheter anges separat:

| Namn | Värde |
|---|---|
| `PUBLIC_HOST` | Värdnamnet som appen körs på, till exempel `letters.example.com`. Domänen måste finnas i ditt Cloudflare-konto. |
| `D1_DATABASE_NAME`, `D1_DATABASE_ID` | Namn och ID för din D1-databas. Med Workers Builds används bara namnet (standard `quill`); ID:t hittas av `tools/setup.mjs`. |
| `KV_SESSIONS_ID` | ID för KV-namnrymden som håller sessionerna. Med Workers Builds hittas den på titeln `quill-SESSIONS`. |
| `TURNSTILE_SITE_KEY` | Webbplatsnyckeln för en Turnstile-widget. |
| `TURNSTILE_HOSTNAMES` | Värdnamnen som widgeten får användas på, åtskilda med komma; normalt samma som `PUBLIC_HOST`. |
| `SYSTEM_FROM_ADDRESS` | Avsändaren för bekräftelse- och lösenordsmejl. |
| `SYSTEM_SMTP_HOST`, `SYSTEM_SMTP_PORT`, `SYSTEM_SMTP_USER` | Valfria runtime-/byggvariabler för SMTP. Lämna dem tomma om du använder Resend eller installationsguiden för att ställa in e-post. |
| `SYSTEM_SMTP_PASSWORD` | Worker-hemlighet, inte en byggvariabel eller ett värde i värdefilen. Sätt den med `wrangler secret put SYSTEM_SMTP_PASSWORD --name quill`. |
| `FEEDBACK_NOTIFY_EMAIL` | Valfritt. Dit synpunkter från användare skickas. |
| `OAUTH_GOOGLE_CLIENT_ID`, `OAUTH_MICROSOFT_CLIENT_ID` | Valfritt. Klient-ID:n som låter användare koppla ett Google- eller Microsoft-konto för e-post. |
| `THEME_KEY_PREFIX` | Namnet som temainställningen sparas under i webbläsaren, till exempel `quill`. |
| `THEME_COOKIE_DOMAIN` | Valfritt. En överordnad domän att dela temainställningen med dina andra sajter på. |
| `SITE_FAMILY` | Namnet som visas för standardtemat. |
| `DONATION_HTML` | Valfritt. HTML som visas där appen ber om stöd. |
| `ADMIN_EMAIL` | Adressen som släpps in via Cloudflare Access till `/admin` och installationsguiden, och den enda som kan bli första administratör (kommaseparerat för flera). En driftsättning från din dator skapar ingen Access-applikation: skapa en själv med en tillåtelsepolicy för adressen som täcker `/admin`, `/admin/*`, `/setup`, `/setup.html`, `/setup.js` och `/api/setup/*`. Lägg sedan dess teamdomän och audience-tagg i `ACCESS_TEAM_DOMAIN` och `ACCESS_AUD` i värdefilen. |
| `ACCESS_TEAM_DOMAIN`, `ACCESS_AUD` | Med Workers Builds skriver `tools/setup.mjs` dessa när det skapar Access-applikationen. Vid driftsättning från datorn anger du båda värdena från Access-applikationen du själv skapade. Lämna dem tomma endast när Workers Builds skapar applikationen; utan dem är installationsguiden och Access-inloggningen avstängda. |

Kommandona nedan gäller bara när du driftsätter från din dator; Workers Builds skapar det som saknas själv (se [nedan](#cloudflare-workers-builds)). De kräver Node.js, och varje steg går också att göra i Cloudflares kontrollpanel.

Gör detta en gång, före första driftsättningen. De två första kommandona skriver ut ID:n till tabellen ovan:

```sh
npx wrangler d1 create quill
```

```sh
npx wrangler kv namespace create SESSIONS
```

```sh
npx wrangler r2 bucket create quill-attachments
```

```sh
npx wrangler queues create quill-send-jobs
```

Skapa också en Turnstile-widget för `PUBLIC_HOST` i Cloudflares kontrollpanel och notera dess webbplatsnyckel och hemliga nyckel, slå på Email Routing för domänen (Workern har en `send_email`-bindning) och, för att driftsätta från din dator, skapa en API-token från mallen "Edit Cloudflare Workers" med behörigheterna Account: D1: Edit och Account: Queues: Edit tillagda. Token är värdet för `CLOUDFLARE_API_TOKEN` i `.cloudflare.env`.

Och detta en gång, efter första driftsättningen. Varje kommando frågar efter värdet; hemligheterna ligger kvar vid senare driftsättningar:

```sh
npx wrangler secret put MAIL_CRED_KEY --name quill
```

```sh
npx wrangler secret put TURNSTILE_SECRET --name quill
```

```sh
npx wrangler secret put RESEND_API_KEY --name quill
```

Om du använder SMTP i stället för Resend:

```sh
npx wrangler secret put SYSTEM_SMTP_PASSWORD --name quill
```

`MAIL_CRED_KEY` krypterar de sparade e-postinloggningarna; skapa den med `openssl rand -base64 32`, spara en kopia och byt den aldrig. `TURNSTILE_SECRET` är widgetens hemliga nyckel. För e-post sätter du antingen `RESEND_API_KEY` eller `SYSTEM_SMTP_PASSWORD`. `OAUTH_GOOGLE_CLIENT_SECRET` och `OAUTH_MICROSOFT_CLIENT_SECRET` sätts på samma sätt om du använder dem.

Om du inte skapar någon Cloudflare Access-applikation är installationsguiden avstängd. Registrera dig i appen och gör sedan ditt konto till administratör med följande kommando:

```sh
npx wrangler d1 execute quill --remote --command "UPDATE accounts SET is_admin = 1 WHERE email = 'du@example.com'"
```

Om du däremot har skapat Access-applikationen enligt instruktionerna ovan och angett `ACCESS_TEAM_DOMAIN` och `ACCESS_AUD`, öppna `https://PUBLIC_HOST/setup` och följ guiden för att skapa den första administratören och konfigurera e-post.

Tabellerna skapas och uppdateras av filerna i `infra/migrations` vid varje driftsättning.

### Direkt med Wrangler

```sh
cp cloudflare.example.env .cloudflare.env
```

Fyll i `.cloudflare.env` (git ignorerar alla `*.env`-filer utom exemplet), logga in en gång och driftsätt:

```sh
npx wrangler login
```

```sh
sh tools/deploy.sh .cloudflare.env
```

Kör det sista kommandot igen när du vill driftsätta en nyare version. `tools/deploy.sh` fyller i värdena i en tillfällig kopia, bygger dokumentationen till `/docs` om python3 finns, kör nya databasmigreringar, driftsätter kopian och tar bort den. Extra argument går vidare till `wrangler deploy`; `sh tools/deploy.sh .cloudflare.env --dry-run` bygger utan att röra databasen eller ladda upp något. Om `.cloudflare.env` också har raderna `CLOUDFLARE_API_TOKEN=...` och `CLOUDFLARE_ACCOUNT_ID=...` används de, och `wrangler login` behövs inte; om någon av de två redan är exporterad i skalet går det värdet före filen.

### Cloudflare Workers Builds

Cloudflare bygger och publicerar appen själv varje gång något landar på `main`; det finns inget deploy-flöde i GitHub Actions. Du behöver inte förstå hur. Gör stegen nedan en gång, så sköts resten av sig självt.

**Det här gör du en gång**

1. I Cloudflares kontrollpanel: Workers & Pages → Create → Import a repository. Välj din kopia av det här repot och döp Workern till `quill`. Låt rotkatalogen vara `/`.
2. Under Settings → Builds skriver du in dessa två kommandon (kopiera dem exakt):
   - Build command: `npm ci --ignore-scripts --prefix app && npm test --prefix app`
   - Deploy command: `node tools/setup.mjs`
3. Under Settings → Builds → Variables lägger du till `PUBLIC_HOST` (adressen folk ska besöka, till exempel `brev.example.com`) och `ADMIN_EMAIL` (din egen adress; den enda som släpps in till `/admin` och installationsguiden). Lägg till `NODE_VERSION` = `26` så att testerna körs på samma Node-huvudversion som CI. Lägg bara till de övriga icke-hemliga namnen från tabellen ovan som du använder: `SYSTEM_FROM_ADDRESS`, `SYSTEM_SMTP_HOST`, `SYSTEM_SMTP_PORT`, `SYSTEM_SMTP_USER`, `FEEDBACK_NOTIFY_EMAIL`, `OAUTH_*_CLIENT_ID`, `THEME_*`, `SITE_FAMILY` och `DONATION_HTML`. Lägg inte till `SYSTEM_SMTP_PASSWORD` som byggvariabel; sätt den som Worker-hemlighet. Lämna SMTP-variablerna tomma om du vill konfigurera e-post via installationsguiden.
4. Skapa en Cloudflare Turnstile-widget för `PUBLIC_HOST`. Lägg till `TURNSTILE_SITE_KEY` och `TURNSTILE_HOSTNAMES` som byggvariabler. Efter den första driftsättningen sätter du `TURNSTILE_SECRET` som Worker-hemlighet under Settings → Variables and Secrets. Registrering och lösenordsåterställning nekas tills hemligheten är konfigurerad.
5. Under Settings → Builds → API token väljer du en egen **användartoken** (My Profile → API Tokens; kontoägda tokens fungerar inte med Workers Builds) med Workers Scripts: Edit, Workers KV Storage: Edit, Workers R2 Storage: Edit, Queues: Edit, D1: Edit, Access: Apps and Policies: Edit, Access: Organizations, Identity Providers, and Groups: Read, Workers Builds Configuration: Edit och, för den egna domänen, Workers Routes: Edit (zon). Den token som Cloudflare skapar själv saknar D1 och Queues, så bygget stannar vid första resursen.
6. Under Settings → Builds → Branch control slår du på Enable Preview Builds, så att varje pull request får ett testbygge. Ge previews en egen byggtoken med bara läsbehörighet, eftersom koden i en preview kommer från den pushade grenen.
7. Aktivera R2 en gång i kontrollpanelen (R2). Det går inte att göra via API:t.

**Det här sker av sig självt**

- Inställningarna för själva Workern, till exempel databas, kö, schema, loggar, spårning och felrapporter (Observability), Preview-inställningarna och den egna domänen, står i `wrangler.jsonc` överst i repot. Varje driftsättning och varje Preview tillämpar den filen, så du klickar aldrig ihop dem i kontrollpanelen, och en kopia av repot beter sig exakt som originalet. Varje inställning i filen har en kort kommentar och en länk till Cloudflares manual. Vill du ändra något redigerar du filen och låter ändringen landa på `main`; en ändring som görs för hand i kontrollpanelen skrivs över av nästa driftsättning.
- `package.json` och `package-lock.json` överst innehåller bara ett startsteg: på en annan gren än `main` kör Workers Builds det för att installera appens paket, så att en Preview kan byggas utan något kommando inskrivet i kontrollpanelen.
- Blocket `previews` innehåller körinställningar för en Worker Preview som skapas uttryckligen med `npx wrangler preview`. Workers Builds-kommandot för andra grenar än produktion kör `tools/setup.mjs`, som gör en torrkörning med `wrangler deploy --dry-run`; det anropar inte `wrangler preview`. Pull request-kontrollen verifierar alltså bara bygget och torrkörningen. Den startar ingen Worker Preview och skapar ingen Preview-URL.
- På varje gren utom `main` (pull requests) gör skriptet bara en torrkörning: det läser, bygger med `wrangler deploy --dry-run` och skapar, migrerar och driftsätter inget. Bygget misslyckas om torrkörningen misslyckas, så Cloudflare kan vara en obligatorisk statuskontroll (se `docs/agents/repository-automation.md`).
- Vid varje bygge gör skriptet att build-kommandot och deploy-kommandot (`node tools/setup.mjs`) är detsamma för produktion och previews, via Builds API (se nedan). Steg 2 och 5 behövs alltså bara första gången; därefter håller skriptet kommandona i linje.

Det Deploy command gör (`tools/setup.mjs`; Workers Builds ger token som `CLOUDFLARE_API_TOKEN`):

1. Hittar kontot via API:t (sätt `CLOUDFLARE_ACCOUNT_ID` om token ser flera konton och inget av dem ännu har Workern).
2. Slår upp varje resurs på namn och återanvänder den: D1-databasen `D1_DATABASE_NAME` (standard `quill`), KV-namnrymden med titeln `quill-SESSIONS` (titeln som `wrangler kv namespace create SESSIONS` ger), R2-bucketen `quill-attachments` och kön `quill-send-jobs`. De två sista namnen är fasta med avsikt: de är konventioner i appen, skrivna i `wrangler.jsonc`, inte värden som hör till ett konto, och ett test kontrollerar att skriptet och konfigurationen stämmer överens. Bara det som saknas skapas. Inget raderas, byter namn, töms eller skapas om.
3. Hittar eller skapar Cloudflare Access-applikationen `quill-setup`, som bara släpper in `ADMIN_EMAIL` till `/admin`, `/admin/*`, `/setup`, `/setup.html`, `/setup.js` och `/api/setup/*`, och skriver dess teamdomän och audience-tagg till Workerns variabler (`ACCESS_TEAM_DOMAIN`, `ACCESS_AUD`). Saknas Zero Trust eller `ADMIN_EMAIL`, eller har en befintlig `quill-setup` en policy som inte är en tillåtelselista med `ADMIN_EMAIL` hoppas steget över med ett meddelande och installationsguiden och Access-inloggningen till `/admin` stängs av och driftsättningen skriver tomma värden för `ACCESS_TEAM_DOMAIN` och `ACCESS_AUD`. Saknas sökvägar för `/admin` eller guiden i en befintlig `quill-setup` med en korrekt policy, läggs de till (det kräver Access-behörighet att skriva). Ett bart värdnamn eller ett jokertecken som redan täcker en sökväg, till exempel `värdnamn/*`, räknas som täckande, så för den sökvägen läggs inget till; ett ensamt `*` räknas aldrig som täckande. Saknas sökvägar och policyerna saknar ID:n läggs inget till och guiden stängs av och driftsättningen skriver tomma värden för `ACCESS_TEAM_DOMAIN` och `ACCESS_AUD`. Saknar token Access-behörigheter, eller når inte Access-API:t, hoppas steget över med ett meddelande. Befintliga `ACCESS_TEAM_DOMAIN` och `ACCESS_AUD` behålls bara om de kan hämtas från Workerns inställnings-API; om även det anropet misslyckas och byggvärdena är tomma kan driftsättningen skriva tomma värden och Workern förlora sina befintliga Access-inställningar. Guiden och Access-inloggningen till `/admin` är avstängda om värdena saknas; finns giltiga värden kvar förblir guiden på. Det betyder inte att Access-applikationen skyddar alla nödvändiga URL:er: om `/setup.html`, `/setup.js` eller `/api/setup/*` saknas och inte täcks av en befintlig sökväg, kan guiden inte slutföras förrän sökvägarna läggs till eller täcks på annat sätt. Workern kontrollerar fortfarande Access-token själv. Driftsättningen fortsätter i alla fall.
4. Lämnar de ID:n den hittade till `tools/deploy.sh`, som fyller i alla platshållare `__NAMN__` (via `tools/render.mjs`) i en tillfällig kopia, bygger `/docs`, kör väntande D1-migreringar med `wrangler d1 migrations apply DB --remote` mot kopians databas, driftsätter den och tar bort den. Saknas python3 med venv i bygg-avbildningen driftsätts sajten utan `/docs`.
5. Gör efter driftsättningen att Workers Builds-kommandona stämmer med den här sidan (build-kommando och `node tools/setup.mjs` som deploy-kommando, för produktion och previews) och ändrar bara det som skiljer sig. Saknad behörighet ger bara ett meddelande. Om previews är på förblir ditt val; skriptet säger till när de är av.
6. Skapar Worker-hemligheten `MAIL_CRED_KEY` (32 slumpbytes) om den saknas. En befintlig nyckel ersätts eller skrivs aldrig ut.

Första administratören: öppna `https://PUBLIC_HOST/admin`. Access ber dig logga in med ditt Cloudflare-konto. Workern kontrollerar själv Access-intygets signatur, utfärdare, mottagare och giltighetstid, och loggar bara in en adress som står i `ADMIN_EMAIL`; administratörskontot skapas vid första besöket, utan lösenord. Sessionen gäller i 24 timmar, som Access-sessionen. Finns redan ett vanligt konto med adressen och ingen administratör finns än, tas det bort med all sin data, eftersom den som registrerade det kanske aldrig ägde adressen och kan ha kopplat egna inloggningar, API-nycklar eller e-postuppgifter till det; därefter skapas administratörskontot. Finns redan en administratör rörs kontot inte, och du får granska det själv. Ett befintligt administratörskonto behåller sitt lösenord. Att byta lösenord tar bort kontots API-nycklar.

Om Workern redan är driftsatt jämför skriptet databasen och namnrymden det hittade med dem Workern är bunden till, och stannar utan att skapa något om de skiljer sig. En installation vars resurser har andra namn sätter byggvariablerna `D1_DATABASE_ID` och `KV_SESSIONS_ID` en gång; de slås då upp på ID och måste finnas.

Kontrollera vad som skulle hända utan att ändra något, från din dator:

```sh
CLOUDFLARE_API_TOKEN=... PUBLIC_HOST=letters.example.com node tools/setup.mjs --check
```

Val som är bra att känna till:

- Inga inställningar sparas i KV. Byggvariablerna ligger kvar i Workers Builds mellan byggen, och de upptäckta värdena (ID:na och Access-applikationen) slås upp på nytt varje gång; en befintlig Access-applikation återanvänds (bara saknade sökvägar för guiden och administratörsinloggningen läggs till, och bara när dess policy är en lista med `ADMIN_EMAIL`), så ett bygge är aldrig beroende av sparat tillstånd.
- Cron-triggern `* * * * *` ligger kvar i `wrangler.jsonc` och tillämpas av `wrangler deploy`. Workerns `scheduled`-hanterare körs varje minut för att köa väntande utskick, återuppta kontoborttagningar, rensa besök och tillämpa gallring av brev; utan den skickas inga brev. Durable Object-migreringen (`v1`, `CredentialRateLimiter`) ligger också kvar i den filen.
- Skriptet hanterar en hemlighet, `MAIL_CRED_KEY`, som beskrivet. Sätt `TURNSTILE_SECRET` och OAuth-klienthemligheterna med `wrangler secret put`, som ovan, eller under Workerns Settings → Variables and Secrets; e-postinställningar kan sparas i installationsguiden i stället för `RESEND_API_KEY` eller `SYSTEM_SMTP_PASSWORD`. Driftsättningar behåller alla. Skriptet skriver aldrig ut någon token, hemlighet eller värde och skriver inget till en spårad fil.

### Installationsguiden

Med Workers Builds leder startsidan till `/setup` vid varje bygge tills en administratör finns, så en ny installation kräver ingen kommandorad. Guiden ligger bakom Cloudflare Access och kontrollerar själv Access-token, så den förblir stängd även om Access-applikationen saknas. Den:

1. Skapar den första administratören och loggar in den. Adressen måste vara den som loggade in via Access, och ett konto som redan finns befordras aldrig. E-postinställningar kan bara sparas av en inloggad administratör.
2. Visar adressen appen byggdes för (`PUBLIC_HOST`) bredvid den du nådde den på, och varnar om de skiljer sig. Värden är fast vid bygget och ändras i byggvariablerna.
3. Sparar e-postinställningarna för verifierings- och lösenordsmejl (SMTP, som testas innan det sparas, eller en Resend-nyckel) och en valfri feedbackadress. De sparas krypterade i databasen, gäller inom en minut och går aldrig före ett värde som satts i bygget.

När den första administratören finns svarar guiden bara en inloggad administratör som också passerar Access. Kör den igen på `/setup` för att ändra e-postinställningarna. Docker skapar ingen Access-applikation. En direkt driftsättning skapar inte heller någon automatiskt, men guiden fungerar om du själv skapar och konfigurerar Access och sätter `ACCESS_TEAM_DOMAIN` och `ACCESS_AUD` enligt ovan. Utan de värdena är guiden avstängd. I Docker använder du `ADMIN_EMAIL` och `ADMIN_PASSWORD` som beskrivet ovan.

Det gamla Deploy-arbetsflödet använde dessa hemligheter i repot, som nu är oanvända och kan raderas när du vill: `CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_ACCOUNT_ID`, `PUBLIC_HOST`, `SYSTEM_FROM_ADDRESS`, `TURNSTILE_SITE_KEY`, `TURNSTILE_HOSTNAMES`, `D1_DATABASE_NAME`, `D1_DATABASE_ID`, `KV_SESSIONS_ID`, `SYSTEM_SMTP_HOST`, `SYSTEM_SMTP_PORT`, `SYSTEM_SMTP_USER`, `FEEDBACK_NOTIFY_EMAIL`, `OAUTH_GOOGLE_CLIENT_ID`, `OAUTH_MICROSOFT_CLIENT_ID`, `THEME_KEY_PREFIX`, `THEME_COOKIE_DOMAIN`, `SITE_FAMILY` och `DONATION_HTML`. Kopiera först de icke-hemliga till byggvariablerna.

## Utveckla

```fish
cd app
and npm ci
and npm test
and npm run validate    # hela kontrollen före driftsättning
and cd ..
```

Prova lokalt utan Docker genom att rendera en kopia med dina värden och starta den. Renderaren tar inte med `node_modules`, så installera beroendena i `build/app` efter varje rendering:

```fish
node tools/render.mjs .cloudflare.env build
```

Hemligheter, till exempel `MAIL_CRED_KEY`, läggs inte i värdefilen utan sätts med `wrangler secret put` eller som miljövariabler i containern. Databasen skapas av filerna i `infra/migrations`.

`docker/entrypoint.sh` renderar och startar appen från miljövariabler i en container, med data i `/data`. Första administratören skapas en gång från `ADMIN_EMAIL` och `ADMIN_PASSWORD` (minst 12 tecken). Sätt båda som container-hemligheter. Bootstrap skapar bara ett nytt konto om adressen inte redan finns; ett befintligt konto upphöjs aldrig automatiskt till administratör.

```fish
cd build/app
and npm ci --ignore-scripts
and npx wrangler d1 migrations apply DB --local --persist-to ../../.wrangler --config ../wrangler.jsonc
and npx wrangler dev --persist-to ../../.wrangler --config ../wrangler.jsonc
```

För en stabil lokal `MAIL_CRED_KEY` och återställning av `build/.dev.vars` efter rendering, följ [Utveckla](docs/utveckla.md).

Kontaktverktygen:

```fish
cd kontakter
and python3 -m venv .venv
and .venv/bin/python -m pip install -r requirements-dev.txt requests pypdf dnspython playwright
and .venv/bin/python -m pytest -q
```

## Så är repot uppbyggt

- `app/` är Workern: `app/src` (TypeScript: inloggning, brevflöde, utskickskö, bilagor, kontakter, kryptering och administration), `app/public` (gränssnittet), och `app/tests`. `wrangler.jsonc` överst är Workerns konfiguration: D1, KV, R2, kön `quill-send-jobs`, Durable Objects, en cron-trigger varje minut, loggar och spårning samt Preview-inställningarna.
- `shared/` har kod som delas av Workern och containern: kryptering, SMTP, Microsoft Graph, Resend, TOTP och indatakontroller.
- `infra/migrations/` innehåller D1-migreringarna.
- `kontakter/` är Python-verktygen som underhåller kontaktregistret (`scraper`, `verify`, `tests`).
- `tools/` har `deploy.sh`, `render.mjs`, `check-addresses.mjs` och dokumentationsverktygen; `scripts/verify-production.mjs` kontrollerar en driftsatt instans.
- `docker/` och `Dockerfile` kör appen i en container med `docker/scheduler.mjs` som ersättning för cron-triggern. `overrides/` och `zensical.toml` styr dokumentationssajten.

## Kontinuerlig integration

| Arbetsflöde | Utlösare | Gör |
|---|---|---|
| `ci.yml` | Pull requests mot `dev` eller `main`: öppnad, ny push, återöppnad eller markerad som redo | Validerar appen, torrkör driftsättningen, kör verktygstester och adresskontroller, kör Python-testerna för kontaktverktygen och laddar upp täckningsrapporter när PR:en inte kommer från en fork. |
| `docs.yml` | Dokumentationsändringar i pull requests mot `dev` eller `main`, eller pushar till `main`, eller manuell körning; utkast hoppas över | Bygger Zensical-dokumentationen med strikta kontroller. Vid körningar på `main` som inte är pull requests publiceras den även på GitHub Pages. |
| `no-suppressions.yml` | Icke-utkast till pull requests | Stoppar nya direktiv som tystar kodanalys eller lintning i ändringsdiffen. |
| `dependabot-automerge.yml` | Efter att repoägaren godkänt aktuell head | Begär squash-auto-merge för Dependabots minor- och patchuppdateringar; nya pushar eller ändrade granskningar stänger av väntande auto-merge. |
| `release-please.yml` | Pushar till `main` eller manuell körning | Skapar eller uppdaterar Release Please-pull requesten. |

Workflow-actions använder valda release-taggar; upplösta commit-SHA:er dokumenteras i `.github/workflows/actions.lock`, som inte ändrar referenserna i workflow-filerna. Ägaren måste uttryckligen godkänna den specifika PR:en före merge. Använd squash; aktivera inte auto-merge utan uttryckligt godkännande för just den PR:en. Repot använder ingen merge-kö. Dependabot och repots regler beskrivs i `docs/agents/repository-automation.md`.

English: see [the English documentation](docs/english/index.md).

## Sponsors & open-source support

<p align="center">
  <a href="https://www.coderabbit.ai/oss">
    <picture>
      <source media="(prefers-color-scheme: dark)" srcset="https://www.coderabbit.ai/content/assets/white-typemark.svg">
      <img src="https://www.coderabbit.ai/content/assets/orange-typemark.svg" width="280" alt="CodeRabbit">
    </picture>
  </a>
</p>

<p align="center"><strong>CodeRabbit · Open-source code review support</strong><br>
AI-powered pull-request reviews through CodeRabbit's open-source program for eligible public repositories.</p>

> **Transparency:** Product access, free plans and eligibility for open-source programs are not the same as direct financial sponsorship. This section does not imply a cash contribution or endorsement unless explicitly stated.

### Tools & services

| Area | Provider | Support or offering |
| --- | --- | --- |
| Code review & AI | [DeepSource](https://deepsource.com/pricing/) | Open-source plan for public repositories; AI Review and Autofix are usage-priced. |
| Code review & AI | [OpenAI / Codex](https://developers.openai.com/community/codex-for-oss) | Codex for Open Source accepts maintainer applications; benefits depend on selection. |
| Code review & AI | [Anthropic / Claude](https://claude.com/contact-sales/claude-for-oss) | Claude for Open Source offers benefits to selected eligible maintainers. |
| Security & quality | [Semgrep](https://semgrep.dev/pricing/) | Free Edition for code and supply-chain scanning; plan limits apply. |
| Security & quality | [Socket](https://socket.dev/use-case/open-source-security) | Open-source dependency risk analysis, with an optional local firewall product. |
| Security & quality | [SonarSource](https://www.sonarsource.com/open-source/) | SonarQube Cloud open-source offering for eligible projects. |
| Security & quality | [Mend / Renovate](https://github.com/apps/renovate) | Free Renovate GitHub app for public and private repositories; can also be self-hosted. |
| Infrastructure | [Cloudflare](https://www.cloudflare.com/lp/project-alexandria/) | Project Alexandria credits for qualifying projects; Workers Builds also has a free-plan allowance. |
| Infrastructure | [Docker](https://www.docker.com/community/open-source/-application/) | Sponsored Open Source program for eligible projects; approval is required. |
| Infrastructure & collaboration | [GitHub](https://github.com/) | Hosts the repositories and collaboration tools. GitHub Sponsors is a funding platform, not a sponsorship from GitHub. |
| Collaboration | [Slack](https://slack.com/pricing) | Free plan for team collaboration; a general free tier, not a dedicated open-source sponsorship. |

The tools and offers above are organization-wide acknowledgements; availability, eligibility and limits vary by provider and may change. Not every product is necessarily enabled in every repository.

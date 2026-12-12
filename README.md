# Quill

Ett webbverktyg för att skriva brev till politiker, myndigheter och redaktioner från sitt eget e-postkonto. Brev skickas via SMTP, Microsoft Graph eller Resend, och uppgifter om mottagare och inloggningar krypteras.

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

De två Cloudflare-sätten använder samma värden. De står i `cloudflare.example.env`:

| Namn | Värde |
|---|---|
| `PUBLIC_HOST` | Värdnamnet som appen körs på, till exempel `letters.example.com`. Domänen måste finnas i ditt Cloudflare-konto. |
| `D1_DATABASE_NAME`, `D1_DATABASE_ID` | Namn och ID för din D1-databas. Med Workers Builds används bara namnet (standard `quill`); ID:t hittas av `tools/setup.mjs`. |
| `KV_SESSIONS_ID` | ID för KV-namnrymden som håller sessionerna. Med Workers Builds hittas den på titeln `quill-SESSIONS`. |
| `TURNSTILE_SITE_KEY` | Webbplatsnyckeln för en Turnstile-widget. |
| `TURNSTILE_HOSTNAMES` | Värdnamnen som widgeten får användas på, åtskilda med komma; normalt samma som `PUBLIC_HOST`. |
| `SYSTEM_FROM_ADDRESS` | Avsändaren för bekräftelse- och lösenordsmejl. |
| `SYSTEM_SMTP_HOST`, `SYSTEM_SMTP_PORT`, `SYSTEM_SMTP_USER` | Valfritt. SMTP-servern som de mejlen skickas genom; lämna tomt om du använder Resend. |
| `FEEDBACK_NOTIFY_EMAIL` | Valfritt. Dit synpunkter från användare skickas. |
| `OAUTH_GOOGLE_CLIENT_ID`, `OAUTH_MICROSOFT_CLIENT_ID` | Valfritt. Klient-ID:n som låter användare koppla ett Google- eller Microsoft-konto för e-post. |
| `THEME_KEY_PREFIX` | Namnet som temainställningen sparas under i webbläsaren, till exempel `quill`. |
| `THEME_COOKIE_DOMAIN` | Valfritt. En överordnad domän att dela temainställningen med dina andra sajter på. |
| `SITE_FAMILY` | Namnet som visas för standardtemat. |
| `DONATION_HTML` | Valfritt. HTML som visas där appen ber om stöd. |
| `ADMIN_EMAIL` | Adressen som släpps in via Cloudflare Access till `/admin` och installationsguiden, och den enda som kan bli första administratör (kommaseparerat för flera). En driftsättning från din dator skapar ingen Access-applikation: skapa en själv för `/admin` (och `/setup`) med en tillåtelsepolicy för den adressen och lägg dess teamdomän och audience-tagg i `ACCESS_TEAM_DOMAIN` och `ACCESS_AUD` i värdefilen. |
| `ACCESS_TEAM_DOMAIN`, `ACCESS_AUD` | Skrivs av `tools/setup.mjs` när den skapar Access-applikationen. Lämna tomma; utan dem är installationsguiden avstängd. |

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

`MAIL_CRED_KEY` krypterar de sparade e-postinloggningarna; skapa den med `openssl rand -base64 32`, spara en kopia och byt den aldrig. `TURNSTILE_SECRET` är widgetens hemliga nyckel. För e-post sätter du antingen `RESEND_API_KEY` eller `SYSTEM_SMTP_PASSWORD`. `OAUTH_GOOGLE_CLIENT_SECRET` och `OAUTH_MICROSOFT_CLIENT_SECRET` sätts på samma sätt om du använder dem.

Att driftsätta från din dator skapar ingen Access-applikation, så installationsguiden är avstängd. Registrera dig i appen och gör ditt konto till administratör:

```sh
npx wrangler d1 execute quill --remote --command "UPDATE accounts SET is_admin = 1 WHERE email = 'du@example.com'"
```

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
3. Under Settings → Builds → Variables lägger du till `PUBLIC_HOST` (adressen folk ska besöka, till exempel `brev.example.com`) och `ADMIN_EMAIL` (din egen adress; den enda som släpps in till `/admin` och installationsguiden). Lägg till `NODE_VERSION` = `26` så att testerna körs på samma Node-version som CI. Övriga namn från tabellen ovan behövs bara om du använder dem: `SYSTEM_FROM_ADDRESS`, `TURNSTILE_SITE_KEY`, `TURNSTILE_HOSTNAMES`, `SYSTEM_SMTP_*`, `FEEDBACK_NOTIFY_EMAIL`, `OAUTH_*_CLIENT_ID`, `THEME_*`, `SITE_FAMILY`, `DONATION_HTML`. Inget av värdena är hemligt.
4. Under Settings → Builds → API token väljer du en egen **användartoken** (My Profile → API Tokens; kontoägda tokens fungerar inte med Workers Builds) med Workers Scripts: Edit, Workers KV Storage: Edit, Workers R2 Storage: Edit, Queues: Edit, D1: Edit, Access: Apps and Policies: Edit, Access: Organizations, Identity Providers, and Groups: Read, Workers Builds Configuration: Edit och, för den egna domänen, Workers Routes: Edit (zon). Den token som Cloudflare skapar själv saknar D1 och Queues, så bygget stannar vid första resursen.
5. Under Settings → Builds → Branch control slår du på Enable Preview Builds, så att varje pull request får ett testbygge. Ge previews en egen byggtoken med bara läsbehörighet, eftersom koden i en preview kommer från den pushade grenen.
6. Aktivera R2 en gång i kontrollpanelen (R2). Det går inte att göra via API:t.

**Det här sker av sig självt**

- Inställningarna för själva Workern, till exempel databas, kö, schema, loggar, spårning och felrapporter (Observability), Preview-inställningarna och den egna domänen, står i `wrangler.jsonc` överst i repot. Varje driftsättning och varje Preview tillämpar den filen, så du klickar aldrig ihop dem i kontrollpanelen, och en kopia av repot beter sig exakt som originalet. Varje inställning i filen har en kort kommentar och en länk till Cloudflares manual. Vill du ändra något redigerar du filen och låter ändringen landa på `main`; en ändring som görs för hand i kontrollpanelen skrivs över av nästa driftsättning.
- `package.json` och `package-lock.json` överst innehåller bara ett startsteg: på en annan gren än `main` kör Workers Builds det för att installera appens paket, så att en Preview kan byggas utan något kommando inskrivet i kontrollpanelen.
- Blocket `previews` gäller Worker Previews (testkopior av Workern för en gren). En Preview har ingen databas, bucket eller kö och kan inte röra produktionsdata. Den byggs och startar ändå, vilket är vad statuskontrollen "Workers Builds: quill" på en pull request verifierar. Den har egna loggar och spår under fliken Observability.
- På varje gren utom `main` (pull requests och mergekön) gör skriptet bara en torrkörning: det läser, bygger med `wrangler deploy --dry-run` och skapar, migrerar och driftsätter inget. Bygget misslyckas om torrkörningen misslyckas, så Cloudflare kan vara en obligatorisk statuskontroll (se `docs/agents/repository-automation.md`).
- Vid varje bygge gör skriptet att build-kommandot och deploy-kommandot (`node tools/setup.mjs`) är detsamma för produktion och previews, via Builds API (se nedan). Steg 2 och 5 behövs alltså bara första gången; därefter håller skriptet kommandona i linje.

Det Deploy command gör (`tools/setup.mjs`; Workers Builds ger token som `CLOUDFLARE_API_TOKEN`):

1. Hittar kontot via API:t (sätt `CLOUDFLARE_ACCOUNT_ID` om token ser flera konton och inget av dem ännu har Workern).
2. Slår upp varje resurs på namn och återanvänder den: D1-databasen `D1_DATABASE_NAME` (standard `quill`), KV-namnrymden med titeln `quill-SESSIONS` (titeln som `wrangler kv namespace create SESSIONS` ger), R2-bucketen `quill-attachments` och kön `quill-send-jobs`. De två sista namnen är fasta med avsikt: de är konventioner i appen, skrivna i `wrangler.jsonc`, inte värden som hör till ett konto, och ett test kontrollerar att skriptet och konfigurationen stämmer överens. Bara det som saknas skapas. Inget raderas, byter namn, töms eller skapas om.
3. Hittar eller skapar Cloudflare Access-applikationen `quill-setup`, som bara släpper in `ADMIN_EMAIL` till `/admin`, `/setup` och `/api/setup/*`, och skriver dess teamdomän och audience-tagg till Workerns variabler (`ACCESS_TEAM_DOMAIN`, `ACCESS_AUD`). Saknas Zero Trust eller `ADMIN_EMAIL`, eller har en befintlig `quill-setup` en policy som inte är en tillåtelselista med `ADMIN_EMAIL` hoppas steget över med ett meddelande och installationsguiden och Access-inloggningen till `/admin` förblir avstängda. Saknas sökvägar för `/admin` eller guiden i en befintlig `quill-setup` med en korrekt policy, läggs de till (det kräver Access-behörighet att skriva). Saknar token Access-behörigheter, eller når inte Access-API:t, hoppas steget över med ett meddelande och Workern behåller sina `ACCESS_TEAM_DOMAIN` och `ACCESS_AUD`; guiden och Access-inloggningen till `/admin` är avstängda bara om den inte har några. Driftsättningen fortsätter i alla fall.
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

När den första administratören finns svarar guiden bara en inloggad administratör som också passerar Access. Kör den igen på `/setup` för att ändra e-postinställningarna. Docker och en driftsättning från din dator har ingen Access-applikation, så guiden är avstängd där; använd `ADMIN_EMAIL` och `ADMIN_PASSWORD` i Docker som beskrivet ovan.

Det gamla Deploy-arbetsflödet använde dessa hemligheter i repot, som nu är oanvända och kan raderas när du vill: `CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_ACCOUNT_ID`, `PUBLIC_HOST`, `SYSTEM_FROM_ADDRESS`, `TURNSTILE_SITE_KEY`, `TURNSTILE_HOSTNAMES`, `D1_DATABASE_NAME`, `D1_DATABASE_ID`, `KV_SESSIONS_ID`, `SYSTEM_SMTP_HOST`, `SYSTEM_SMTP_PORT`, `SYSTEM_SMTP_USER`, `FEEDBACK_NOTIFY_EMAIL`, `OAUTH_GOOGLE_CLIENT_ID`, `OAUTH_MICROSOFT_CLIENT_ID`, `THEME_KEY_PREFIX`, `THEME_COOKIE_DOMAIN`, `SITE_FAMILY` och `DONATION_HTML`. Kopiera först de icke-hemliga till byggvariablerna.

## Utveckla

```sh
cd app
npm ci
npm test
npm run validate    # hela kontrollen före driftsättning
```

Prova lokalt utan Docker genom att rendera en kopia med dina värden och starta den:

```sh
node tools/render.mjs .cloudflare.env build
```

Hemligheter, till exempel `MAIL_CRED_KEY`, läggs inte i värdefilen utan sätts med `wrangler secret put` eller som miljövariabler i containern. Databasen skapas av filerna i `infra/migrations`.

`docker/entrypoint.sh` renderar och startar appen från miljövariabler i en container, med data i `/data`. Första administratören skapas en gång från `ADMIN_EMAIL` och `ADMIN_PASSWORD` (minst 12 tecken). Sätt båda som container-hemligheter. Bootstrap skapar bara ett nytt konto om adressen inte redan finns; ett befintligt konto upphöjs aldrig automatiskt till administratör.

```sh
(cd build/app && npx wrangler d1 migrations apply DB --local --config ../wrangler.jsonc && npx wrangler dev --config ../wrangler.jsonc)
```

Kontaktverktygen:

```sh
cd kontakter
pip install -r requirements-dev.txt requests pypdf dnspython
python -m pytest -q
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
| `ci.yml` | merge queue | `npm ci` och `npm run validate` i `app/`, torrkörning av `tools/deploy.sh`, verktygstesterna och `tools/check-addresses.mjs`, samt Python-testerna i `kontakter/`; täckningen (c8 och pytest-cov) laddas upp som Cobertura till GitHub Code Quality |
| `pr-ci.yml` | när en pull request markeras redo, och vid push till Dependabots grenar | samma jobb som `ci.yml`, så att rulesetets krävda kontroller också rapporterar på pull requestens huvud; täckningsuppladdningen hoppas över för forks och Dependabot |
| `pages.yml` | `main`, manuell körning | bygger dokumentationen och publicerar den på GitHub Pages från `main`; byggs inte på pull requests |
| `security.yml` | merge queue, varje vecka | Semgrep och Trivy (filsystemsskanning) med SARIF-uppladdning till kodskanningen; pull requests från forks laddar inte upp SARIF utan får en textsammanfattning i jobbloggen |
| `pr-security.yml` | när en pull request markeras redo, och vid push till Dependabots grenar | samma jobb och SARIF-kategorier som `security.yml`; forks och Dependabot laddar inte upp SARIF utan får en textsammanfattning i jobbloggen |
| `claude.yml` | kommentarer, granskningar och nya ärenden | Claude Code svarar på förfrågningar i ärenden och pull requests |

Åtgärderna är fästa vid commit-SHA. Merge sker via GitHubs egen merge queue. Tilldelning, säkerhetslarm och beroendeverktyg beskrivs i `docs/agents/repository-automation.md`.

English: see [docs/eng/README.md](docs/eng/README.md).

## Sponsorer och stöd för öppen källkod

<p align="center">
  <a href="https://coderabbit.link/er-kam">
    <picture>
      <source media="(prefers-color-scheme: dark)" srcset="docs/assets/sponsors/company-dark.svg">
      <img src="docs/assets/sponsors/company-light.svg" width="800" alt="Företagssponsor: CodeRabbit">
    </picture>
  </a>
</p>

<p align="center">
  <a href="https://deepsource.com/pricing/">
    <picture>
      <source media="(prefers-color-scheme: dark)" srcset="docs/assets/sponsors/deepsource-dark.svg">
      <img src="docs/assets/sponsors/deepsource-light.svg" width="800" alt="Stöd för öppen källkod: DeepSource">
    </picture>
  </a>
</p>

<p align="center">
  <a href="https://developers.openai.com/community/codex-for-oss">
    <picture>
      <source media="(prefers-color-scheme: dark)" srcset="docs/assets/sponsors/openai-dark.svg">
      <img src="docs/assets/sponsors/openai-light.svg" width="800" alt="Stöd för öppen källkod: OpenAI / Codex">
    </picture>
  </a>
</p>

<p align="center">
  <a href="https://claude.com/contact-sales/claude-for-oss">
    <picture>
      <source media="(prefers-color-scheme: dark)" srcset="docs/assets/sponsors/anthropic-dark.svg">
      <img src="docs/assets/sponsors/anthropic-light.svg" width="800" alt="Stöd för öppen källkod: Anthropic / Claude">
    </picture>
  </a>
</p>

<p align="center">
  <a href="https://semgrep.dev/pricing/">
    <picture>
      <source media="(prefers-color-scheme: dark)" srcset="docs/assets/sponsors/semgrep-dark.svg">
      <img src="docs/assets/sponsors/semgrep-light.svg" width="800" alt="Stöd för öppen källkod: Semgrep">
    </picture>
  </a>
</p>

<p align="center">
  <a href="https://socket.dev/use-case/open-source-security">
    <picture>
      <source media="(prefers-color-scheme: dark)" srcset="docs/assets/sponsors/socket-dark.svg">
      <img src="docs/assets/sponsors/socket-light.svg" width="800" alt="Stöd för öppen källkod: Socket">
    </picture>
  </a>
</p>

<p align="center">
  <a href="https://www.sonarsource.com/open-source/">
    <picture>
      <source media="(prefers-color-scheme: dark)" srcset="docs/assets/sponsors/sonarsource-dark.svg">
      <img src="docs/assets/sponsors/sonarsource-light.svg" width="800" alt="Stöd för öppen källkod: SonarSource">
    </picture>
  </a>
</p>

<p align="center">
  <a href="https://github.com/apps/renovate">
    <picture>
      <source media="(prefers-color-scheme: dark)" srcset="docs/assets/sponsors/renovate-dark.svg">
      <img src="docs/assets/sponsors/renovate-light.svg" width="800" alt="Stöd för öppen källkod: Renovate">
    </picture>
  </a>
</p>

<p align="center">
  <a href="https://www.cloudflare.com/lp/project-alexandria/">
    <picture>
      <source media="(prefers-color-scheme: dark)" srcset="docs/assets/sponsors/cloudflare-dark.svg">
      <img src="docs/assets/sponsors/cloudflare-light.svg" width="800" alt="Stöd för öppen källkod: Cloudflare">
    </picture>
  </a>
</p>

<p align="center">
  <a href="https://www.docker.com/community/open-source/-application/">
    <picture>
      <source media="(prefers-color-scheme: dark)" srcset="docs/assets/sponsors/docker-dark.svg">
      <img src="docs/assets/sponsors/docker-light.svg" width="800" alt="Stöd för öppen källkod: Docker">
    </picture>
  </a>
</p>

<p align="center">
  <a href="https://github.com/">
    <picture>
      <source media="(prefers-color-scheme: dark)" srcset="docs/assets/sponsors/github-dark.svg">
      <img src="docs/assets/sponsors/github-light.svg" width="800" alt="Stöd för öppen källkod: GitHub">
    </picture>
  </a>
</p>

<p align="center">
  <a href="https://slack.com/pricing">
    <picture>
      <source media="(prefers-color-scheme: dark)" srcset="docs/assets/sponsors/slack-dark.svg">
      <img src="docs/assets/sponsors/slack-light.svg" width="800" alt="Stöd för öppen källkod: Slack">
    </picture>
  </a>
</p>

<p align="center"><sub>Gratisplaner och tillgång till program för öppen källkod innebär inte direkt ekonomisk sponsring eller stöd för projektet.</sub></p>

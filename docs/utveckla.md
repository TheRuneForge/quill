# Utveckla

Kör appens kontroller från repots rot:

```fish
cd app
and npm ci
and npm test
and npm run validate    # hela kontrollen före driftsättning
and cd ..
```

En ny klon innehåller inte `.cloudflare.env`. Skapa din lokala värdefil och fyll i värdena som behövs för din Cloudflare-konfiguration:

```fish
cp cloudflare.example.env .cloudflare.env
```

Git ignorerar filen. Lägg inte hemligheter som `MAIL_CRED_KEY`, `TURNSTILE_SECRET`, SMTP-lösenord eller API-nycklar i den; använd Worker-hemligheter för driftsatta Workers och Wranglers lokala hemlighetshantering vid lokal utveckling.

Rendera från repots rot (inte från `app/`):

```fish
node tools/render.mjs .cloudflare.env build
```

Vid lokal utveckling läser Wrangler `.dev.vars` från katalogen där den renderade `wrangler.jsonc` ligger, alltså `build/`. Behåll en stabil lokal nyckel utanför den genererade katalogen och kopiera in den efter rendering:

```fish
set local_vars "$HOME/.config/quill/dev.vars"
install -d -m 700 "$HOME/.config/quill"
or exit 1
if not test -f "$local_vars"
    umask 077
    printf 'MAIL_CRED_KEY=%s\n' (openssl rand -base64 32) > "$local_vars"
end
chmod 600 "$local_vars"
and install -m 600 "$local_vars" build/.dev.vars
```

Behåll samma `MAIL_CRED_KEY` mellan lokala körningar. En ny rendering ersätter `build/` och tar bort `build/.dev.vars`; kör därför det sista `install`-kommandot igen efter varje rendering.

Renderaren tar avsiktligt inte med `node_modules`. Installera därför beroendena i den genererade appkatalogen efter varje rendering innan du kör Wrangler:

```fish
cd build/app
and npm ci --ignore-scripts
and cd ../..
```

Starta den lokala Workern och kör dess lokala D1-migreringar:

```fish
cd build/app
and npx wrangler d1 migrations apply DB --local --persist-to ../../.wrangler --config ../wrangler.jsonc
and npx wrangler dev --persist-to ../../.wrangler --config ../wrangler.jsonc
```

Stoppa den lokala servern med Ctrl+C och kör sedan `cd ../..` för att återgå till repots rot.

Båda Wrangler-kommandona använder samma Git-ignorerade `.wrangler/`-katalog i repots rot, utanför `build/`. Lokal D1- och KV-data finns därför kvar även när du renderar katalogen på nytt.

Databasschemat skapas och uppdateras av filerna i `infra/migrations`.

`docker/entrypoint.sh` renderar och startar appen från miljövariabler i en container, med data i `/data`. Den första administratören skapas en gång från `ADMIN_EMAIL` och `ADMIN_PASSWORD` (minst 12 tecken), som ska anges som container-hemligheter. Bootstrap skapar bara ett nytt konto om adressen inte redan finns; ett befintligt konto upphöjs aldrig automatiskt till administratör.

Kontaktverktygen:

```fish
cd kontakter
and python3 -m venv .venv
and .venv/bin/python -m pip install -r requirements-dev.txt requests pypdf dnspython playwright
and .venv/bin/python -m pytest -q
```

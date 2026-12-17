# Utveckla

Kör appens kontroller från repots rot:

```sh
cd app
npm ci
npm test
npm run validate    # hela kontrollen före driftsättning
cd ..
```

En ny klon innehåller inte `.cloudflare.env`. Skapa din lokala värdefil och fyll i värdena som behövs för din Cloudflare-konfiguration:

```sh
cp cloudflare.example.env .cloudflare.env
```

Git ignorerar filen. Lägg inte hemligheter som `MAIL_CRED_KEY`, `TURNSTILE_SECRET`, SMTP-lösenord eller API-nycklar i den; använd Worker-hemligheter för driftsatta Workers och Wranglers lokala hemlighetshantering vid lokal utveckling.

Rendera från repots rot (inte från `app/`):

```sh
node tools/render.mjs .cloudflare.env build
```

Vid lokal utveckling läser Wrangler `.dev.vars` från katalogen där den renderade `wrangler.jsonc` ligger, alltså `build/`. Behåll en stabil lokal nyckel utanför den genererade katalogen och kopiera in den efter rendering:

```sh
install -d -m 700 "$HOME/.config/quill"
if [ ! -f "$HOME/.config/quill/dev.vars" ]; then
  (umask 077; printf 'MAIL_CRED_KEY=%s\n' "$(openssl rand -base64 32)" > "$HOME/.config/quill/dev.vars")
fi
install -m 600 "$HOME/.config/quill/dev.vars" build/.dev.vars
```

Behåll samma `MAIL_CRED_KEY` mellan lokala körningar. En ny rendering ersätter `build/` och tar bort `build/.dev.vars`; kör därför det sista `install`-kommandot igen efter varje rendering.

Starta den lokala Workern och kör dess lokala D1-migreringar:

```sh
(cd build/app && npx wrangler d1 migrations apply DB --local --persist-to ../../.wrangler --config ../wrangler.jsonc && npx wrangler dev --persist-to ../../.wrangler --config ../wrangler.jsonc)
```

Båda Wrangler-kommandona använder samma Git-ignorerade `.wrangler/`-katalog i repots rot, utanför `build/`. Lokal D1- och KV-data finns därför kvar även när du renderar katalogen på nytt.

Databasschemat skapas och uppdateras av filerna i `infra/migrations`.

`docker/entrypoint.sh` renderar och startar appen från miljövariabler i en container, med data i `/data`. Den första administratören skapas en gång från `ADMIN_EMAIL` och `ADMIN_PASSWORD` (minst 12 tecken), som ska anges som container-hemligheter. Bootstrap skapar bara ett nytt konto om adressen inte redan finns; ett befintligt konto upphöjs aldrig automatiskt till administratör.

Kontaktverktygen:

```sh
cd kontakter
python3 -m venv .venv
.venv/bin/python -m pip install -r requirements-dev.txt requests pypdf dnspython playwright
.venv/bin/python -m pytest -q
```

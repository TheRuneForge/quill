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

Starta den lokala Workern och kör dess lokala D1-migreringar:

```sh
(cd build/app && npx wrangler d1 migrations apply DB --local --config ../wrangler.jsonc && npx wrangler dev --config ../wrangler.jsonc)
```

Databasschemat skapas och uppdateras av filerna i `infra/migrations`.

`docker/entrypoint.sh` renderar och startar appen från miljövariabler i en container, med data i `/data`. Den första administratören skapas en gång från `ADMIN_EMAIL` och `ADMIN_PASSWORD` (minst 12 tecken), som ska anges som container-hemligheter. Bootstrap skapar bara ett nytt konto om adressen inte redan finns; ett befintligt konto upphöjs aldrig automatiskt till administratör.

Kontaktverktygen:

```sh
cd kontakter
pip install -r requirements-dev.txt requests pypdf dnspython
python -m pytest -q
```

# Utveckla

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

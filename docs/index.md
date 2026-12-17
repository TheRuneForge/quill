# Quill

Ett webbverktyg för att skriva brev till politiker, myndigheter och redaktioner från sitt eget e-postkonto. Brev skickas via SMTP eller Microsoft Graph. Resend kan användas för verifierings- och lösenordsmejl. Mailkontots inloggningsuppgifter krypteras; mottagarnas namn och adresser lagras som vanliga värden i D1 och är inte applikationskrypterade.

Appen är en Cloudflare Worker (i `app/`) med D1, KV, R2, köer och Durable Objects. Alla inställningar är platshållare av typen `__NAMN__`, så ingen miljöspecifik uppgift ligger i koden: dina egna värden ligger i en fil som git ignorerar, eller i byggvariabler hos Cloudflare. I `kontakter/` finns Python-verktyg som underhåller kontaktregistret.

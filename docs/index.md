# Quill

Ett webbverktyg för att skriva brev till politiker, myndigheter och redaktioner från sitt eget e-postkonto. Brev skickas via SMTP, Microsoft Graph eller Resend, och uppgifter om mottagare och inloggningar krypteras.

Appen är en Cloudflare Worker (i `app/`) med D1, KV, R2, köer och Durable Objects. Alla inställningar är platshållare av typen `__NAMN__`, så ingen miljöspecifik uppgift ligger i koden: dina egna värden ligger i en fil som git ignorerar, eller i byggvariabler hos Cloudflare. I `kontakter/` finns Python-verktyg som underhåller kontaktregistret.

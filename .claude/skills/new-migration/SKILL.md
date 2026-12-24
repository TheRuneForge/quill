---
name: new-migration
description: Skapa nästa D1-migrering i infra/migrations.
disable-model-invocation: true
---

1. Lista `infra/migrations` och välj nästa nummer, utfyllt med nollor till fyra siffror, följt av `_namn_i_snake_case.sql`.
2. Skriv SQL som säkert kan köras igen och följer stilen i befintliga filer. Redigera aldrig en tillämpad migrering.
3. Verifiera med `cd app && npx wrangler d1 migrations apply DB --local`.
4. Lägg till eller uppdatera tester som täcker det nya schemat.

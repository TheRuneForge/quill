---
name: validate
description: Kör hela kvalitetsgrinden (appens validering, skripttester, tester för kontaktverktygen) före en push.
disable-model-invocation: true
---

Kör från repositoryts rot och rapportera bara fel:

1. `cd app && npm run validate`
2. `node --test tools/*.test.mjs scripts/*.test.mjs`
3. `cd kontakter && python -m pytest tests`

Pusha inte om något steg misslyckas.

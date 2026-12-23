import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

// letter-editor.js ersätter granskningssteget i app-send.js och måste ha samma
// spärrar mot att ett brev skickas två gånger.
test("the live send button cannot mail the recipients twice", () => {
  const source = readFileSync(new URL("../public/letter-editor.js", import.meta.url), "utf8");
  assert.match(source, /await draftSendKey\(payload\)[\s\S]{0,200}idempotencyKey: key/);
  assert.match(source, /if \(sendButton\.disabled\) return;/);
  assert.match(source, /sendButton\.disabled = true;/);
  // Ett annat utkast får inte skriva över nyckeln för ett obekräftat försök.
  assert.match(source, /if \(!keys\[digest\]\) \{/);
  assert.doesNotMatch(source, /removeItem\("draft:sendKey/);
  assert.match(source, /state\.oneTimeRecipients\?\.clear\(\);/);
});

test("a pending second factor is shown after an external sign-in", () => {
  const boot = readFileSync(new URL("../public/app-admin.js", import.meta.url), "utf8");
  assert.match(boot, /api\("\/api\/oauth-totp"\)[\s\S]{0,120}renderAuth\(\);\s*askOAuthTotp\(\);/);
});

test("the send key follows the letter and recipients, not the account or order", () => {
  const source = readFileSync(new URL("../public/letter-editor.js", import.meta.url), "utf8");
  const identity = source.match(/const identity = \[[\s\S]*?\];/)?.[0] ?? "";
  assert.match(identity, /sorted\(payload\.areaNames\)/);
  assert.doesNotMatch(identity, /mailCredentialId|dailyLimit|switchAfterDays/);
  assert.match(source, /\["aborted", "cancelled"\]\.includes\(data\.status\)/);
  assert.match(source, /if \(!data\.reachedCount\) \{\s*forgetSendKey\(data\.digest\);/);
});

test("cancelling keeps the trace of recipients that may already be on their way", () => {
  for (const file of ["../src/send.ts", "../src/mail-credentials.ts"]) {
    const source = readFileSync(new URL(file, import.meta.url), "utf8");
    assert.doesNotMatch(source, /status = 'cancelled'[^"`]*queued_at = NULL/);
  }
});

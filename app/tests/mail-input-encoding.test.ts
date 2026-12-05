import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";

const stub = (name: string) => ({ url: new URL(name, import.meta.url).href, shortCircuit: true });
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === "cloudflare:sockets") return stub("./stub-cloudflare-sockets.mjs");
    try {
      return nextResolve(specifier, context);
    } catch (error) {
      if (specifier.startsWith(".") && !/\.[a-z]+$/i.test(specifier))
        return nextResolve(`${specifier}.ts`, context);
      throw error;
    }
  },
});

const { computeDailyCap } = await import("../src/mail-credentials.ts");

test("a share that is not a finite number is rejected, not stored as NaN", () => {
  for (const value of [Number.NaN, Number.POSITIVE_INFINITY, undefined as unknown as number])
    assert.throws(() => computeDailyCap("generic", value), /ett tal/);
});

test("a share is clamped to 1-100 percent of the ceiling", () => {
  const full = computeDailyCap("gmail", 100);
  assert.ok(full === null || full >= 1);
  if (full !== null) {
    assert.equal(computeDailyCap("gmail", 500), full);
    assert.ok((computeDailyCap("gmail", 0) ?? 0) >= 1);
  }
});

const { utf8ToBase64 } = await import("../../shared/smtp.ts");

test("SMTP login credentials are sent as UTF-8, also above Latin-1", () => {
  assert.equal(utf8ToBase64("user"), "dXNlcg==");
  assert.equal(utf8ToBase64("é"), "w6k=");
  assert.equal(utf8ToBase64("€"), "4oKs");
});

const { refreshMicrosoftToken, MicrosoftGrantError } = await import("../../shared/graph-mail.ts");

test("only an invalid_grant from Microsoft is permanent; client errors, throttling and outages are retried", async () => {
  const realFetch = globalThis.fetch;
  try {
    for (const [status, error, permanent] of [
      [400, "invalid_grant", true],
      [400, "invalid_client", false],
      [401, "invalid_client", false],
      [429, "", false],
      [503, "", false],
    ] as const) {
      globalThis.fetch = (async () =>
        new Response(JSON.stringify({ error }), { status })) as typeof fetch;
      await assert.rejects(refreshMicrosoftToken("id", "secret", "token"), (thrown: unknown) =>
        permanent ? thrown instanceof MicrosoftGrantError : !(thrown instanceof MicrosoftGrantError),
      );
    }
  } finally {
    globalThis.fetch = realFetch;
  }
});

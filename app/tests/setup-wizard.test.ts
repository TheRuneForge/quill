import assert from "node:assert/strict";
import test from "node:test";
import { registerHooks } from "node:module";
import type { Env } from "../src/db.ts";

// The wizard imports the SMTP client, which needs the Worker's socket binding.
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === "cloudflare:sockets")
      return { url: new URL("./stub-cloudflare-sockets.mjs", import.meta.url).href, shortCircuit: true };
    try {
      return nextResolve(specifier, context);
    } catch (error) {
      if (specifier.startsWith(".") && !/\.[a-z]+$/i.test(specifier))
        return nextResolve(`${specifier}.ts`, context);
      throw error;
    }
  },
});
const { handleSetup, resetSetupCaches, setupPending, storedEnvOverrides } = await import("../src/setup.ts");
const { toBase64 } = await import("../../shared/crypto.ts");

const url = (path: string) => new URL(`https://letters.example.com${path}`);
const CODE = "a-setup-code-only-the-owner-knows";
const MAIL_KEY = toBase64(crypto.getRandomValues(new Uint8Array(32)));

const later = <T>(work: () => T) => () => Promise.resolve().then(work);

function fakeEnv(extra: Partial<Env> = {}) {
  const state = { admin: false, users: false, inserts: 0, settings: new Map<string, string>(), attempts: 0 };
  const account = { id: "new-id", email: "boss@example.com", is_admin: 1, disabled: 0, security_version: 0 };
  const kv = new Map<string, string>();
  const statement = (sql: string) => {
    const bound = (...args: unknown[]) => ({
      first: later(() => {
        if (sql.includes("is_admin = 1")) return state.admin ? { found: 1 } : null;
        if (sql === "SELECT 1 AS found FROM accounts LIMIT 1") return state.users ? { found: 1 } : null;
        if (sql.startsWith("SELECT value FROM app_settings")) {
          const value = state.settings.get(args[0] as string);
          return value ? { value } : null;
        }
        if (sql.includes("LOWER(TRIM(email))")) return state.inserts ? account : null;
        if (sql.startsWith("SELECT * FROM accounts WHERE id")) return account;
        return null;
      }),
      run: later(() => {
        if (sql.startsWith("INSERT INTO accounts")) {
          state.inserts++;
          state.admin = true;
        }
        if (sql.startsWith("INSERT INTO app_settings")) state.settings.set(args[0] as string, args[1] as string);
        return { meta: { changes: 1 } };
      }),
      all: later(() => ({ results: [] })),
    });
    return { bind: bound, ...bound() };
  };
  const env = {
    SETUP_CODE: CODE,
    MAIL_CRED_KEY: MAIL_KEY,
    DB: { prepare: statement, batch: later(() => []) },
    SESSIONS: {
      get: (key: string) => Promise.resolve(kv.get(key) ?? null),
      put: (key: string, value: string) => {
        kv.set(key, value);
        return Promise.resolve();
      },
      delete: (key: string) => {
        kv.delete(key);
        return Promise.resolve();
      },
    },
    RATE_LIMITER: {
      idFromName: () => "id",
      get: () => ({ fetch: later(() => Response.json({ granted: ++state.attempts <= 10, allowed: state.attempts <= 10 })) }),
    },
    ASSETS: { fetch: later(() => new Response("<html></html>")) },
    ...extra,
  } as unknown as Env;
  return { env, state };
}

async function call(env: Env, path: string, body?: unknown, cookie = "") {
  const response = await handleSetup(
    new Request(url(path), {
      method: body ? "POST" : "GET",
      headers: cookie ? { Cookie: cookie } : {},
      body: body ? JSON.stringify(body) : undefined,
    }),
    env,
    url(path),
  );
  assert.ok(response);
  return response;
}

const admin = { code: CODE, email: "boss@example.com", password: crypto.randomUUID() };
const session = (response: Response) => response.headers.get("Set-Cookie")?.split(";")[0] ?? "";

test.beforeEach(() => resetSetupCaches());

test("other paths are not the wizard's", async () => {
  assert.equal(await handleSetup(new Request(url("/api/me")), {} as Env, url("/api/me")), null);
});

test("the wizard reveals nothing but whether a code exists before there is an administrator", async () => {
  const { env } = fakeEnv();
  assert.equal(await setupPending(env), true);
  assert.deepEqual(await (await call(env, "/api/setup/status")).json(), { hasAdmin: false, codeConfigured: true });
  assert.equal((await call(env, "/setup")).status, 200);
});

test("the first administrator needs the setup code", async () => {
  const { env, state } = fakeEnv();
  for (const code of [undefined, "", "wrong-setup-code-123456"]) {
    const response = await call(env, "/api/setup/admin", { ...admin, code });
    assert.equal(response.status, 400, String(code));
  }
  assert.equal(state.inserts, 0);
  assert.equal((await call(env, "/api/setup/mail", { kind: "smtp" })).status, 403);
});

test("without a long enough SETUP_CODE nobody can claim the installation", async () => {
  for (const SETUP_CODE of [undefined, "", "short"]) {
    resetSetupCaches();
    const { env, state } = fakeEnv({ SETUP_CODE });
    assert.equal((await call(env, "/api/setup/admin", { ...admin, code: SETUP_CODE })).status, 400);
    assert.equal(state.inserts, 0);
  }
});

test("the code creates one administrator, saves the address and then stops working", async () => {
  const { env, state } = fakeEnv();
  const created = await call(env, "/api/setup/admin", admin);
  assert.equal(created.status, 200);
  assert.equal(state.inserts, 1);
  assert.equal((await storedEnvOverrides(env)).PUBLIC_HOST, "letters.example.com");
  assert.equal((await call(env, "/api/setup/admin", admin)).status, 403, "the code alone gives nothing afterwards");
  assert.equal((await call(env, "/setup")).status, 302);
  assert.equal((await call(env, "/api/setup/admin", admin, session(created))).status, 404);
});

test("an administrator can update settings; empty fields keep them and secrets stay private", async () => {
  const { env } = fakeEnv();
  const cookie = session(await call(env, "/api/setup/admin", admin));
  const save = (body: unknown) => call(env, "/api/setup/settings", body, cookie);
  assert.equal((await save({ turnstileSiteKey: "site-key", turnstileSecret: "secret-key" })).status, 200);
  assert.equal((await save({ publicHost: "brev.example.com" })).status, 200);
  const values = await storedEnvOverrides(env);
  assert.equal(values.PUBLIC_HOST, "brev.example.com");
  assert.equal(values.TURNSTILE_SECRET, "secret-key");
  assert.equal(values.TURNSTILE_HOSTNAMES, "brev.example.com");
  const status = await (await call(env, "/api/setup/status", undefined, cookie)).text();
  assert.match(status, /"turnstile":true/);
  assert.doesNotMatch(status, /secret-key/);
  assert.equal((await save({ publicHost: "https://evil.example/x" })).status, 400);
});

test("values from the environment win over the wizard", async () => {
  const { env } = fakeEnv({ PUBLIC_HOST: "env.example.com", TURNSTILE_SECRET: "env-secret" });
  const cookie = session(await call(env, "/api/setup/admin", admin));
  await call(env, "/api/setup/settings", { publicHost: "other.example.com", turnstileSiteKey: "k", turnstileSecret: "s" }, cookie);
  const values = await storedEnvOverrides(env);
  assert.equal(typeof values.PUBLIC_HOST, "undefined");
  assert.equal(typeof values.TURNSTILE_SECRET, "undefined");
});

test("the container's Turnstile off switch can be replaced from the wizard", async () => {
  const { env } = fakeEnv({ TURNSTILE_SECRET: "off" });
  const cookie = session(await call(env, "/api/setup/admin", admin));
  await call(env, "/api/setup/settings", { turnstileSiteKey: "k", turnstileSecret: "s" }, cookie);
  assert.equal((await storedEnvOverrides(env)).TURNSTILE_SECRET, "s");
});

test("Microsoft mail linking uses the same redirect address in both steps", async (context) => {
  const { exchangeMicrosoftMailCode, getMicrosoftMailAuthorizeUrl } = await import("../../shared/graph-mail.ts");
  const expected = "https://brev.example.com/api/oauth-mail/microsoft/callback";
  const authorize = new URL(getMicrosoftMailAuthorizeUrl("id", "state", "https://brev.example.com"));
  assert.equal(authorize.searchParams.get("redirect_uri"), expected);
  let sent = "";
  context.mock.method(globalThis, "fetch", (_input: unknown, init?: RequestInit) => {
    sent ||= new URLSearchParams(init?.body as URLSearchParams).get("redirect_uri") ?? "";
    return Promise.resolve(new Response("nej", { status: 400 }));
  });
  await assert.rejects(exchangeMicrosoftMailCode("id", "secret", "code", "https://brev.example.com"));
  assert.equal(sent, expected);
});

test("an installation with users but no administrator keeps working", async () => {
  const { env, state } = fakeEnv();
  state.users = true;
  assert.equal(await setupPending(env), false);
});

test("saved values can be removed, and a site key alone complements an environment secret", async () => {
  const { env } = fakeEnv({ TURNSTILE_SECRET: "off" });
  const cookie = session(await call(env, "/api/setup/admin", admin));
  const save = (body: unknown) => call(env, "/api/setup/settings", body, cookie);
  await save({ turnstileSiteKey: "k", turnstileSecret: "s" });
  await save({ clearTurnstile: "1" });
  assert.equal(typeof (await storedEnvOverrides(env)).TURNSTILE_SECRET, "undefined");
  resetSetupCaches();
  const other = fakeEnv({ TURNSTILE_SECRET: "env-secret" }).env;
  const otherCookie = session(await call(other, "/api/setup/admin", admin));
  await call(other, "/api/setup/settings", { turnstileSiteKey: "site" }, otherCookie);
  assert.equal((await storedEnvOverrides(other)).TURNSTILE_SITE_KEY, "site");
});

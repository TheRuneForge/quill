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
const { resetAccessKeyCache } = await import("../src/access-jwt.ts");
const { deriveKey, encryptSecret, toBase64 } = await import("../../shared/crypto.ts");

const url = (path: string) => new URL(`https://letters.example.com${path}`);
const request = (path: string, method = "GET") => new Request(url(path), { method });
const configured = {
  ACCESS_TEAM_DOMAIN: "example.cloudflareaccess.com",
  ACCESS_AUD: "aud-tag-1",
} as unknown as Env;

test("other paths are not the wizard's", async () => {
  assert.equal(await handleSetup(request("/api/me"), {} as Env, url("/api/me")), null);
  assert.equal(await handleSetup(request("/"), {} as Env, url("/")), null);
});

test("the wizard does not exist without Access settings", async () => {
  for (const path of ["/setup", "/setup.js", "/api/setup/status", "/api/setup/admin"]) {
    const response = await handleSetup(request(path), {} as Env, url(path));
    assert.equal(response?.status, 404, path);
  }
});

test("a request without a valid Access token is refused before anything else runs", async () => {
  // The database is never touched: a missing token ends the request first.
  for (const path of ["/setup", "/setup.html", "/setup.js", "/api/setup/status", "/api/setup/mail"]) {
    const response = await handleSetup(request(path, path.includes("mail") ? "POST" : "GET"), configured, url(path));
    assert.equal(response?.status, 403, path);
  }
});

// --- with a valid Access token and a small fake database -------------------------------

const pair = (await crypto.subtle.generateKey(
  { name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" },
  true,
  ["sign", "verify"],
)) as CryptoKeyPair;
const jwk = (await crypto.subtle.exportKey("jwk", pair.publicKey)) as JsonWebKey;
const b64url = (value: string | Uint8Array) =>
  toBase64(typeof value === "string" ? new TextEncoder().encode(value) : value)
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
async function accessToken() {
  const head = b64url(JSON.stringify({ alg: "RS256", kid: "k1" }));
  const body = b64url(
    JSON.stringify({
      aud: ["aud-tag-1"],
      iss: "https://example.cloudflareaccess.com",
      exp: Math.floor(Date.now() / 1000) + 600,
      email: "admin@example.com",
    }),
  );
  const sig = new Uint8Array(
    await crypto.subtle.sign("RSASSA-PKCS1-v1_5", pair.privateKey, new TextEncoder().encode(`${head}.${body}`)),
  );
  return `${head}.${body}.${b64url(sig)}`;
}

const MAIL_KEY = toBase64(crypto.getRandomValues(new Uint8Array(32)));

function fakeEnv(state: { admin: boolean; existing: boolean; stored?: string }) {
  const inserts: unknown[][] = [];
  const kv = new Map<string, string>();
  const account = { id: "new-id", email: "boss@example.com", is_admin: 1, disabled: 0 };
  const statement = (sql: string) => {
    const bound = (...args: unknown[]) => ({
      first: async () => {
        if (sql.includes("is_admin = 1")) return state.admin ? { found: 1 } : null;
        if (sql.includes("LOWER(TRIM(email))")) return state.existing || inserts.length ? account : null;
        if (sql.includes("FROM app_settings")) return state.stored ? { value: state.stored } : null;
        return null;
      },
      run: async () => {
        if (sql.includes("INSERT INTO accounts")) inserts.push(args);
        return { meta: { changes: state.admin ? 0 : 1 } };
      },
    });
    return { bind: bound, first: bound().first, run: bound().run };
  };
  const env = {
    ...configured,
    MAIL_CRED_KEY: MAIL_KEY,
    ADMIN_EMAIL: "admin@example.com",
    DB: { prepare: statement },
    SESSIONS: { get: async (k: string) => kv.get(k) ?? null, put: async (k: string, v: string) => void kv.set(k, v) },
  } as unknown as Env;
  return { env, inserts, kv };
}

async function call(env: Env, path: string, method: string, body?: unknown) {
  const req = new Request(url(path), {
    method,
    headers: { "Cf-Access-Jwt-Assertion": await accessToken(), "Content-Type": "application/json" },
    body: body ? JSON.stringify(body) : undefined,
  });
  return handleSetup(req, env, url(path));
}

test.beforeEach(() => {
  resetSetupCaches();
  resetAccessKeyCache();
  globalThis.fetch = (async () =>
    Response.json({ keys: [{ kid: "k1", kty: "RSA", n: jwk.n, e: jwk.e }] })) as typeof fetch;
});

test("the first administrator is created and signed in", async () => {
  const { env, inserts, kv } = fakeEnv({ admin: false, existing: false });
  const response = await call(env, "/api/setup/admin", "POST", {
    email: "Admin@Example.com",
    password: "a long enough password",
  });
  assert.equal(response?.status, 200);
  assert.equal(inserts.length, 1);
  assert.match(response?.headers.get("Set-Cookie") ?? "", /^session=[^;]+; HttpOnly; Secure/);
  assert.ok([...kv.keys()].some((key) => key.startsWith("session:")));
});

test("the administrator must be the person Access let in", async () => {
  const { env, inserts } = fakeEnv({ admin: false, existing: false });
  const response = await call(env, "/api/setup/admin", "POST", {
    email: "someone-else@example.com",
    password: "a long enough password",
  });
  assert.equal(response?.status, 400);
  assert.equal(inserts.length, 0);
});

test("an Access identity that is not in ADMIN_EMAIL cannot become the administrator", async () => {
  const { env, inserts } = fakeEnv({ admin: false, existing: false });
  (env as unknown as { ADMIN_EMAIL: string }).ADMIN_EMAIL = "owner@example.com";
  const response = await call(env, "/api/setup/admin", "POST", {
    email: "admin@example.com",
    password: "a long enough password",
  });
  assert.equal(response?.status, 400);
  assert.equal(inserts.length, 0);
});

test("mail settings need a signed-in administrator, even before one exists", async () => {
  const { env } = fakeEnv({ admin: false, existing: false });
  const response = await call(env, "/api/setup/mail", "POST", { kind: "resend", from: "a@example.com", resendApiKey: "re_x" });
  assert.equal(response?.status, 403);
});

test("an existing account is never promoted and a short password is refused", async () => {
  const taken = fakeEnv({ admin: false, existing: true });
  const refused = await call(taken.env, "/api/setup/admin", "POST", {
    email: "admin@example.com",
    password: "a long enough password",
  });
  assert.equal(refused?.status, 400);
  assert.equal(taken.inserts.length, 0);
  const short = fakeEnv({ admin: false, existing: false });
  assert.equal((await call(short.env, "/api/setup/admin", "POST", { email: "admin@example.com", password: "short" }))?.status, 400);
  assert.equal(short.inserts.length, 0);
});

test("once an administrator exists, Access alone is not enough", async () => {
  const { env } = fakeEnv({ admin: true, existing: false });
  assert.equal((await call(env, "/api/setup/status", "GET"))?.status, 403);
  assert.equal((await call(env, "/api/setup/admin", "POST", { email: "a@example.com", password: "a long enough password" }))?.status, 403);
});

test("saved mail settings fill in only what the build left empty", async () => {
  const stored = await encryptSecret(
    JSON.stringify({ kind: "smtp", from: "noreply@example.com", smtp: { host: "smtp.example.com", port: 465, user: "u", password: "p" } }),
    await deriveKey(MAIL_KEY, "app-settings"),
  );
  const base = fakeEnv({ admin: true, existing: false, stored }).env as unknown as Record<string, unknown>;
  // The build's default port must not be mixed with the saved host.
  resetSetupCaches();
  const filled = await storedEnvOverrides({ ...base, SYSTEM_SMTP_PORT: "587", SYSTEM_SMTP_HOST: "" } as unknown as Env);
  assert.deepEqual(
    [filled.SYSTEM_SMTP_HOST, filled.SYSTEM_SMTP_PORT, filled.SYSTEM_FROM_ADDRESS],
    ["smtp.example.com", "465", "noreply@example.com"],
  );
  // A provider set at build time wins as a whole.
  resetSetupCaches();
  const kept = await storedEnvOverrides({ ...base, RESEND_API_KEY: "re_build", SYSTEM_FROM_ADDRESS: "build@example.com" } as unknown as Env);
  assert.deepEqual(kept, {});
});

test("the front page only leads to the wizard when ADMIN_EMAIL can pass it", async () => {
  const { env } = fakeEnv({ admin: false, existing: false });
  assert.equal(await setupPending(env), true);
  assert.equal(await setupPending({ ...env, ADMIN_EMAIL: "" } as Env), false);
});

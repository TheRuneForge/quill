import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";

// Node does not resolve the Worker's extensionless imports or socket binding. The
// stubs are real plain modules: tsx cannot load data: URLs and does not load
// short-circuited .ts files on every Node version.
const stub = (name: string) => ({ url: new URL(name, import.meta.url).href, shortCircuit: true });
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === "cloudflare:sockets") return stub("./stub-cloudflare-sockets.mjs");
    if (specifier === "./rate-limiter") return stub("./stub-rate-limiter.mjs");
    try {
      return nextResolve(specifier, context);
    } catch (error) {
      if (specifier.startsWith(".") && !/\.[a-z]+$/i.test(specifier))
        return nextResolve(`${specifier}.ts`, context);
      throw error;
    }
  },
});

const { default: app } = await import("../src/secure-index.ts");
const {
  getSessionContext,
  setAccountDisabled,
  startTotpSetup,
  confirmTotpSetup,
  signup,
  resetPassword,
  setPassword,
} = await import("../src/auth.ts");
const { hashPassword } = await import("../../shared/crypto.ts");
const { generateTotpSecret } = await import("../../shared/totp.ts");
const totpSecret = generateTotpSecret();

function decodeBase32(text: string): Uint8Array {
  const bits = Array.from(text, (c) => "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567".indexOf(c).toString(2).padStart(5, "0")).join("");
  return Uint8Array.from({ length: Math.floor(bits.length / 8) }, (_, i) => Number.parseInt(bits.slice(i * 8, i * 8 + 8), 2));
}

async function fixture() {
  const oldPassword = crypto.randomUUID();
  const old = await hashPassword(oldPassword);
  const replacement = await hashPassword("new-password-123");
  const account: Record<string, unknown> = {
    id: "account-a",
    email: "person@example.com",
    password_hash: old.hash,
    password_salt: old.salt,
    password_set_by_user: 1,
    email_verified: 1,
    disabled: 0,
    totp_enabled: 0,
    totp_secret: null,
  };
  const values = new Map<string, string>();
  let onClear: (() => void) | undefined;
  const sessions = {
    async get(key: string) {
      return values.get(key) ?? null;
    },
    async put(key: string, value: string) {
      values.set(key, value);
    },
    async delete(key: string) {
      values.delete(key);
    },
  };
  const db = {
    withSession() {
      return this;
    },
    prepare(sql: string) {
      return {
        bind(value: string) {
          return {
            async first() {
              if (
                sql === "SELECT * FROM accounts WHERE email = ?" ||
                sql === "SELECT * FROM accounts WHERE LOWER(TRIM(email)) = LOWER(TRIM(?))"
              )
                return value === account.email ? { ...account } : null;
              if (sql === "SELECT * FROM accounts WHERE id = ?")
                return value === account.id ? { ...account } : null;
              if (sql.startsWith("SELECT account_id FROM oauth_identities"))
                return { account_id: "account-a" };
              throw new Error(`Unexpected query: ${sql}`);
            },
            async run() {
              if (sql.startsWith("UPDATE oauth_identities SET provider_email")) return {};
              throw new Error(`Unexpected update: ${sql}`);
            },
          };
        },
      };
    },
  };
  // Attempt limits live in a Durable Object; clearing them happens right after
  // a factor is verified, which is where a concurrent change is injected.
  const consumed = new Set<string>();
  const rateLimiter = {
    idFromName: (name: string) => name,
    get: (id: string) => ({
      async fetch(url: string, init?: { body?: string }) {
        if (url.endsWith("/clear-attempts") && onClear) {
          const change = onClear;
          onClear = undefined;
          change();
        }
        // Gränser med max 1 används som engångsspärrar.
        const single = init?.body !== undefined && JSON.parse(init.body).max === 1;
        const allowed = !(single && consumed.has(id));
        if (single) consumed.add(id);
        return Response.json({ allowed });
      },
    }),
  };
  const env = {
    DB: db,
    SESSIONS: sessions,
    RATE_LIMITER: rateLimiter,
    OAUTH_GOOGLE_CLIENT_ID: "test-client",
    OAUTH_GOOGLE_CLIENT_SECRET: "test-secret",
  } as unknown as import("../src/db.ts").Env;
  const context = { waitUntil() {} } as unknown as ExecutionContext;
  const request = (path: string, body: object, token?: string) =>
    app.fetch(
      new Request(`https://example.com${path}`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Origin: "https://example.com",
          ...(token ? { Cookie: `session=${token}` } : {}),
        },
        body: JSON.stringify(body),
      }),
      env,
      context,
    );
  const login = async () => {
    const response = await request("/api/login", { email: account.email, password: oldPassword });
    assert.equal(response.status, 200);
    const token = response.headers.get("Set-Cookie")?.match(/session=([^;]+)/)?.[1];
    assert.ok(token);
    return token;
  };
  return {
    account,
    values,
    context,
    env,
    request,
    login,
    oldPassword,
    changePassword() {
      account.password_hash = replacement.hash;
      account.password_salt = replacement.salt;
    },
    enableTotp() {
      account.totp_enabled = 1;
      account.totp_secret = totpSecret;
    },
    changeTotp() {
      account.totp_secret = generateTotpSecret();
    },
    onClear(change: () => void) {
      onClear = change;
    },
  };
}

test("OAuth session upgrade preserves account checks and credential revocation", async (t) => {
  const f = await fixture();
  t.mock.method(globalThis, "fetch", async (input) => {
    const url = String(input);
    if (url.includes("token")) return Response.json({ access_token: "test-token" });
    return Response.json({
      sub: "provider-user",
      email: "person@example.com",
      email_verified: true,
    });
  });
  const callback = async () => {
    f.values.set("oauthstate:state", "1");
    return app.fetch(
      new Request("https://example.com/api/oauth/google/callback?code=code&state=state", {
        headers: { Cookie: "oauth_state=state" },
      }),
      f.env,
      f.context,
    );
  };
  const response = await callback();
  assert.equal(response.status, 302);
  const token = response.headers.get("Set-Cookie")?.match(/session=([^;]+)/)?.[1];
  assert.ok(token);
  assert.ok(await getSessionContext(f.env, token));
  f.changePassword();
  assert.equal(await getSessionContext(f.env, token), null);
  f.account.disabled = 1;
  assert.equal((await callback()).status, 403);
  f.account.disabled = 0;
  f.account.id = "missing-account";
  assert.equal((await callback()).status, 403);
  assert.equal([...f.values.keys()].filter((key) => key.startsWith("session:")).length, 1);
});

async function totpCode(stepOffset = 0) {
  const counter = Math.floor(Date.now() / 30_000) + stepOffset;
  const bytes = new Uint8Array(8);
  new DataView(bytes.buffer).setBigUint64(0, BigInt(counter));
  const key = await crypto.subtle.importKey(
    "raw",
    decodeBase32(totpSecret),
    { name: "HMAC", hash: "SHA-1" },
    false,
    ["sign"],
  );
  const mac = new Uint8Array(await crypto.subtle.sign("HMAC", key, bytes));
  const offset = mac[19] & 15;
  return String((new DataView(mac.buffer).getUint32(offset) & 0x7fffffff) % 1_000_000).padStart(
    6,
    "0",
  );
}

test("verified TOTP replacement invalidates a concurrently refreshed session", async () => {
  const f = await fixture();
  const token = await f.login();
  f.enableTotp();
  const code = await totpCode();
  const response = await f.request("/api/login", {
    email: f.account.email,
    password: f.oldPassword,
    totpCode: code,
  });
  assert.equal(response.status, 200);
  const totpToken = response.headers.get("Set-Cookie")?.match(/session=([^;]+)/)?.[1];
  assert.ok(totpToken);
  assert.equal(await getSessionContext(f.env, token), null);
  assert.ok(await getSessionContext(f.env, totpToken));
  f.onClear(f.changeTotp);
  // Use the next step, not the previous one: crossing a 30-second boundary
  // between generation and verification then keeps the code inside the ±1 window.
  const refreshed = await f.request(
    "/api/reauth",
    { password: f.oldPassword, totpCode: await totpCode(1) },
    totpToken,
  );
  assert.equal(refreshed.status, 200);
  assert.equal(await getSessionContext(f.env, totpToken), null);
});

for (const change of ["changePassword", "enableTotp"] as const) {
  test(`login session is invalid if ${change} occurs after factor verification`, async () => {
    const f = await fixture();
    f.onClear(f[change]);
    const token = await f.login();
    assert.equal(await getSessionContext(f.env, token), null);
  });

  test(`reauthentication cannot refresh a session if ${change} occurs after factor verification`, async () => {
    const f = await fixture();
    const token = await f.login();
    assert.ok(await getSessionContext(f.env, token));
    f.onClear(f[change]);
    const response = await f.request("/api/reauth", { password: f.oldPassword }, token);
    assert.equal(response.status, 200);
    assert.equal(await getSessionContext(f.env, token), null);
  });
}

test("valid factors create and refresh sessions, while incorrect factors do not", async () => {
  const f = await fixture();
  const wrongLogin = await f.request("/api/login", {
    email: f.account.email,
    password: "incorrect",
  });
  assert.equal(wrongLogin.status, 400);
  const token = await f.login();
  assert.ok(await getSessionContext(f.env, token));
  const wrongReauth = await f.request("/api/reauth", { password: "incorrect" }, token);
  assert.equal(wrongReauth.status, 400);
  const response = await f.request("/api/reauth", { password: f.oldPassword }, token);
  assert.equal(response.status, 200);
  assert.ok(await getSessionContext(f.env, token));
  f.account.disabled = 1;
  assert.equal(await getSessionContext(f.env, token), null);
});

test("a session verified before a disable stays invalid after re-enabling", async () => {
  const f = await fixture();
  const token = await f.login();
  assert.ok(await getSessionContext(f.env, token));
  f.account.disabled = 1;
  f.account.security_version = 1;
  assert.equal(await getSessionContext(f.env, token), null);
  f.account.disabled = 0;
  f.account.security_version = 2;
  assert.equal(await getSessionContext(f.env, token), null);
});

test("disabling or enabling an account bumps its security version", async () => {
  const statements: string[] = [];
  const env = {
    DB: {
      prepare(sql: string) {
        if (!sql.startsWith("SELECT")) statements.push(sql);
        return { bind: () => ({ run: () => Promise.resolve({}), first: () => Promise.resolve(null) }) };
      },
      batch: () => Promise.resolve([]),
    },
  } as unknown as import("../src/db.ts").Env;
  await setAccountDisabled(env, "account-a", true);
  const disableStatements = statements.length;
  await setAccountDisabled(env, "account-a", false);
  // Disabling also aborts running send jobs; enabling only updates the account.
  assert.equal(disableStatements, 2);
  assert.match(statements[1], /UPDATE send_jobs SET status = 'aborted'/);
  assert.equal(statements.length, 3);
  for (const sql of [statements[0], statements[2]])
    assert.match(sql, /security_version = security_version \+ 1/);
});

test("sessions keep the account id under the legacy key and need both keys", async () => {
  const setup = await fixture();
  const token = await setup.login();
  assert.equal(setup.values.get(`session:${token}`), "account-a");
  assert.ok(await getSessionContext(setup.env, token));
  setup.values.delete(`session:${token}`);
  assert.equal(await getSessionContext(setup.env, token), null);
  const other = await setup.login();
  setup.values.delete(`sessionbind:${other}`);
  assert.equal(await getSessionContext(setup.env, other), null);
});

test("signup for a registered address looks like a fresh signup when system mail is on", async (t) => {
  const { signup } = await import("../src/auth.ts");
  const sent: string[] = [];
  t.mock.method(globalThis, "fetch", async (_url, init) => {
    sent.push(String(init?.body ?? ""));
    return Response.json({ id: "mail" });
  });
  const existing = { id: "account-a", email: "person@example.com", email_verified: 1 };
  const env = {
    RESEND_API_KEY: "key",
    RATE_LIMITER: {
      idFromName: (name: string) => name,
      get: () => ({ fetch: async () => Response.json({ allowed: true }) }),
    },
    DB: {
      prepare: () => ({ bind: () => ({ first: async () => existing, run: async () => ({}) }) }),
    },
  } as unknown as import("../src/db.ts").Env;
  const result = await signup(env, "Person@Example.com", "long-enough-password");
  assert.ok(result.accountId && result.accountId !== "account-a");
  assert.equal(result.verified, undefined);
  assert.equal(sent.length, 1);
  assert.match(sent[0], /Någon försökte skapa ett konto/);
  assert.doesNotMatch(sent[0], /\d{6}/);
  await assert.rejects(signup(env, "person@example.com", "short"), /minst 10 tecken/);
});

test("OAuth login without the matching browser cookie is rejected", async () => {
  const setup = await fixture();
  setup.values.set("oauthstate:state", "1");
  const response = await app.fetch(
    new Request("https://example.com/api/oauth/google/callback?code=code&state=state"),
    setup.env,
    setup.context,
  );
  assert.equal(response.status, 400);
});

test("intro text containing replacement patterns is inserted literally", async () => {
  const { personalizeLetter } = await import("../src/personalize-letter.ts");
  const html = personalizeLetter("<p>{GREETING}</p><p>Body</p>", "Anna", "a@example.com", "Pris $& och $' kr");
  assert.equal(html.match(/<p>Body<\/p>/g)?.length, 1);
  assert.ok(html.includes("Pris $&amp; och $&#39; kr") || html.includes("Pris $&amp; och $' kr"));
});

test("signup over an unverified address replaces the pending account", async (t) => {
  const { signup } = await import("../src/auth.ts");
  const statements: string[] = [];
  let batches = 0;
  t.mock.method(globalThis, "fetch", async () => Response.json({ id: "mail" }));
  const pending = { id: "pending-a", email: "person@example.com", email_verified: 0, is_admin: 0 };
  const stmt = (sql: string) => ({
    bind: () => ({
      first: async () => (sql.includes("FROM accounts") ? (batches ? null : pending) : null),
      all: async () => ({ results: [] }),
      run: async () => ({}),
    }),
  });
  const env = {
    RESEND_API_KEY: "key",
    ATTACHMENTS: { delete: async () => {} },
    RATE_LIMITER: {
      idFromName: (name: string) => name,
      get: () => ({ fetch: async () => Response.json({ allowed: true }) }),
    },
    DB: {
      prepare: (sql: string) => {
        statements.push(sql);
        return stmt(sql);
      },
      batch: async () => {
        batches++;
        return [];
      },
    },
  } as unknown as import("../src/db.ts").Env;
  const result = await signup(env, "person@example.com", "long-enough-password");
  assert.equal(batches, 1);
  assert.ok(statements.some((sql) => sql.includes("DELETE FROM accounts WHERE id = ?")));
  assert.ok(result.accountId && result.accountId !== "pending-a");
});

test("a TOTP code cannot be used twice", async () => {
  const setup = await fixture();
  setup.enableTotp();
  const code = await totpCode();
  const login = () =>
    setup.request("/api/login", { email: setup.account.email, password: setup.oldPassword, totpCode: code });
  assert.equal((await login()).status, 200);
  assert.equal((await login()).status, 400);
});

test("an external sign-in still requires the TOTP code", async (context) => {
  const setup = await fixture();
  setup.enableTotp();
  context.mock.method(globalThis, "fetch", (input: RequestInfo | URL) => {
    if (String(input).includes("token")) return Promise.resolve(Response.json({ access_token: "test-token" }));
    return Promise.resolve(
      Response.json({ sub: "provider-user", email: "person@example.com", email_verified: true }),
    );
  });
  setup.values.set("oauthstate:state", "1");
  const callback = await app.fetch(
    new Request("https://example.com/api/oauth/google/callback?code=code&state=state", {
      headers: { Cookie: "oauth_state=state" },
    }),
    setup.env,
    setup.context,
  );
  assert.equal(callback.status, 302);
  assert.equal([...setup.values.keys()].filter((key) => key.startsWith("session:")).length, 0);
  const pending = callback.headers.get("Set-Cookie")?.match(/oauth_totp=([^;]+)/)?.[1];
  assert.ok(pending);
  const status = await app.fetch(
    new Request("https://example.com/api/oauth-totp", { headers: { Cookie: `oauth_totp=${pending}` } }),
    setup.env,
    setup.context,
  );
  assert.deepEqual(await status.json(), { pending: true });
  const submit = (code: string) =>
    app.fetch(
      new Request("https://example.com/api/oauth-totp", {
        method: "POST",
        headers: { Origin: "https://example.com", Cookie: `oauth_totp=${pending}` },
        body: JSON.stringify({ totpCode: code }),
      }),
      setup.env,
      setup.context,
    );
  assert.equal((await submit("000000x")).status, 400);
  const accepted = await submit(await totpCode());
  assert.equal(accepted.status, 200);
  const token = accepted.headers.get("Set-Cookie")?.match(/(?:^|, )session=([^;]+)/)?.[1];
  assert.ok(token && (await getSessionContext(setup.env, token)));
  assert.equal((await submit(await totpCode(1))).status, 400, "the pending key is single use");
});

test("a pending external sign-in yields one session even when submitted twice at once", async (context) => {
  const setup = await fixture();
  setup.enableTotp();
  context.mock.method(globalThis, "fetch", (input: RequestInfo | URL) => {
    if (String(input).includes("token")) return Promise.resolve(Response.json({ access_token: "test-token" }));
    return Promise.resolve(
      Response.json({ sub: "provider-user", email: "person@example.com", email_verified: true }),
    );
  });
  setup.values.set("oauthstate:state", "1");
  const callback = await app.fetch(
    new Request("https://example.com/api/oauth/google/callback?code=code&state=state", {
      headers: { Cookie: "oauth_state=state" },
    }),
    setup.env,
    setup.context,
  );
  assert.equal(callback.status, 302);
  assert.equal([...setup.values.keys()].filter((key) => key.startsWith("session:")).length, 0);
  const pending = callback.headers.get("Set-Cookie")?.match(/oauth_totp=([^;]+)/)?.[1];
  assert.ok(pending);
  const submit = (code: string) =>
    app.fetch(
      new Request("https://example.com/api/oauth-totp", {
        method: "POST",
        headers: { Origin: "https://example.com", Cookie: `oauth_totp=${pending}` },
        body: JSON.stringify({ totpCode: code }),
      }),
      setup.env,
      setup.context,
    );
  const results = await Promise.all([submit(await totpCode()), submit(await totpCode(1))]);
  assert.deepEqual(results.map((r) => r.status).sort(), [200, 400]);
});

test("an active TOTP secret cannot be replaced", async () => {
  const setup = await fixture();
  const token = await setup.login();
  setup.enableTotp();
  await assert.rejects(startTotpSetup(setup.env, "account-a"), /Stäng av 2FA/);
  await assert.rejects(confirmTotpSetup(setup.env, "account-a", "000000"), /Stäng av 2FA/);
  assert.ok(token);
});

test("a number cannot be used as a password", async () => {
  const setup = await fixture();
  await assert.rejects(signup(setup.env, "new@example.com", 1 as unknown as string), /minst 10/);
  await assert.rejects(resetPassword(setup.env, "token", 1 as unknown as string), /minst 10/);
  await assert.rejects(setPassword(setup.env, "account-a", 1 as unknown as string), /minst 10/);
});

test("the last administrator cannot be disabled", async () => {
  const env = {
    DB: {
      prepare: (sql: string) => ({
        bind: () => ({
          first: () => Promise.resolve(sql.startsWith("SELECT is_admin") ? { is_admin: 1 } : { n: 0 }),
        }),
      }),
      batch: () => Promise.reject(new Error("nothing may be written")),
    },
  } as unknown as import("../src/db.ts").Env;
  await assert.rejects(setAccountDisabled(env, "account-a", true), /sista admin-kontot/);
});

test("the admin page is served from the front page", async () => {
  const setup = await fixture();
  let served = "";
  const env = {
    ...setup.env,
    ASSETS: {
      fetch: (request: Request) => {
        served = new URL(request.url).pathname;
        return Promise.resolve(new Response("<html></html>"));
      },
    },
  } as unknown as import("../src/db.ts").Env;
  const { default: inner } = await import("../src/index.ts");
  await inner.fetch(new Request("https://example.com/admin"), env, setup.context);
  assert.equal(served, "/");
});

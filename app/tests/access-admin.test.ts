import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";

// Node does not resolve the Worker's extensionless imports or socket binding.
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

const { signInAccessAdmin, accessConfigured, resetAccessCertCacheForTests } = await import("../src/access-admin.ts");
const { default: entry } = await import("../src/access-index.ts");
const { default: app } = await import("../src/secure-index.ts");
const { getSessionContext, sessionRemainingSeconds, setPassword, writeSession } = await import("../src/auth.ts");
const { hashPassword, verifyPassword } = await import("../../shared/crypto.ts");
type Env = import("../src/db.ts").Env;

const TEAM = "team-name.cloudflareaccess.com";
const AUD = "a".repeat(64);
const ADMIN = "owner@example.com";
const KID = "test-key";

const pair = await crypto.subtle.generateKey(
  { name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" },
  true,
  ["sign", "verify"],
);
const publicJwk = { ...(await crypto.subtle.exportKey("jwk", pair.publicKey)), kid: KID };

const b64url = (value: string | Uint8Array) =>
  Buffer.from(typeof value === "string" ? value : value).toString("base64url");

async function assertion(claims: Record<string, unknown> = {}, signWith: CryptoKey = pair.privateKey) {
  const now = Math.floor(Date.now() / 1000);
  const header = b64url(JSON.stringify({ alg: "RS256", kid: KID }));
  const payload = b64url(
    JSON.stringify({ iss: `https://${TEAM}`, aud: [AUD], type: "app", email: ADMIN, sub: "s", iat: now - 5, exp: now + 600, ...claims }),
  );
  const signature = await crypto.subtle.sign("RSASSA-PKCS1-v1_5", signWith, new TextEncoder().encode(`${header}.${payload}`));
  return `${header}.${payload}.${b64url(new Uint8Array(signature))}`;
}

// The Access signing keys come from the team domain; nothing else is fetched.
const realFetch = globalThis.fetch;
globalThis.fetch = (async (input: RequestInfo | URL) => {
  if (String(input) === `https://${TEAM}/cdn-cgi/access/certs`) return Response.json({ keys: [publicJwk] });
  throw new Error(`Unexpected fetch: ${String(input)}`);
}) as typeof fetch;
test.after(() => {
  globalThis.fetch = realFetch;
});

// A real SQLite database with the real migrations, behind the D1 calls the code uses.
function database() {
  const sqlite = new DatabaseSync(":memory:");
  const directory = new URL("../../infra/migrations/", import.meta.url);
  for (const file of readdirSync(directory).sort()) sqlite.exec(readFileSync(new URL(file, directory), "utf8"));
  const statement = (sql: string, args: unknown[] = []) => ({
    bind: (...values: unknown[]) => statement(sql, values),
    async first() {
      return (sqlite.prepare(sql).get(...(args as never[])) as Record<string, unknown> | undefined) ?? null;
    },
    async run() {
      sqlite.prepare(sql).run(...(args as never[]));
      return {};
    },
    async all() {
      return { results: sqlite.prepare(sql).all(...(args as never[])) };
    },
  });
  return {
    sqlite,
    db: {
      prepare: (sql: string) => statement(sql),
      async batch(statements: { all(): Promise<unknown> }[]) {
        sqlite.exec("BEGIN");
        try {
          const results = [];
          for (const item of statements) results.push(await item.all());
          sqlite.exec("COMMIT");
          return results;
        } catch (error) {
          sqlite.exec("ROLLBACK");
          throw error;
        }
      },
      withSession() {
        return this;
      },
    },
  };
}

function setup(extra: Record<string, unknown> = {}) {
  const { sqlite, db } = database();
  const store = new Map<string, string>();
  const env = {
    DB: db,
    SESSIONS: {
      get: async (key: string) => store.get(key) ?? null,
      put: async (key: string, value: string) => void store.set(key, value),
      delete: async (key: string) => void store.delete(key),
    },
    ADMIN_EMAIL: ADMIN,
    ACCESS_TEAM_DOMAIN: TEAM,
    ACCESS_AUD: AUD,
    ...extra,
  } as unknown as Env;
  return { sqlite, env };
}

const visit = async (headers: Record<string, string> = {}, claims?: Record<string, unknown>, key?: CryptoKey) =>
  new Request("https://letters.example.com/admin", {
    headers: { "cf-access-jwt-assertion": await assertion(claims, key), ...headers },
  });

const accounts = (sqlite: DatabaseSync) =>
  sqlite.prepare("SELECT id, email, is_admin, email_verified, password_hash FROM accounts").all() as {
    id: string;
    email: string;
    is_admin: number;
    email_verified: number;
    password_hash: string;
  }[];

test("a verified Access assertion for the admin address creates the admin and signs it in", async () => {
  resetAccessCertCacheForTests();
  const { sqlite, env } = setup();
  const token = await signInAccessAdmin(await visit(), env);
  assert.ok(token);
  const [account] = accounts(sqlite);
  assert.equal(account.email, ADMIN);
  assert.equal(account.is_admin, 1);
  assert.equal(account.email_verified, 1);
  const context = await getSessionContext(env, token);
  assert.equal(context?.account?.id, account.id);
});

test("nothing is created for an assertion that does not verify", async () => {
  resetAccessCertCacheForTests();
  const other = await crypto.subtle.generateKey(
    { name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" },
    true,
    ["sign", "verify"],
  );
  const now = Math.floor(Date.now() / 1000);
  const cases: [string, Request][] = [
    ["wrong audience", await visit({}, { aud: ["b".repeat(64)] })],
    ["wrong issuer", await visit({}, { iss: "https://other.cloudflareaccess.com" })],
    ["expired", await visit({}, { iat: now - 7200, exp: now - 3600 })],
    ["signed with another key", await visit({}, undefined, other.privateKey)],
    ["not an admin address", await visit({}, { email: "someone@example.com" })],
    ["no assertion", new Request("https://letters.example.com/admin")],
    ["not a JWT", new Request("https://letters.example.com/admin", { headers: { "cf-access-jwt-assertion": "a.b" } })],
  ];
  for (const [name, request] of cases) {
    const { sqlite, env } = setup();
    assert.equal(await signInAccessAdmin(request, env), null, name);
    assert.equal(accounts(sqlite).length, 0, name);
  }
});

test("without Access settings or an admin address nobody is signed in", async () => {
  resetAccessCertCacheForTests();
  for (const extra of [
    { ACCESS_AUD: "" },
    { ACCESS_TEAM_DOMAIN: undefined },
    { ADMIN_EMAIL: "" },
    { ADMIN_EMAIL: "not-an-address" },
  ]) {
    const { sqlite, env } = setup(extra);
    assert.equal(await signInAccessAdmin(await visit(), env), null, JSON.stringify(extra));
    assert.equal(accounts(sqlite).length, 0);
  }
});

test("an address in a comma-separated ADMIN_EMAIL may claim the admin account", async () => {
  resetAccessCertCacheForTests();
  const { sqlite, env } = setup({ ADMIN_EMAIL: "first@example.com, Owner@Example.com" });
  assert.ok(await signInAccessAdmin(await visit(), env));
  assert.equal(accounts(sqlite)[0].email, ADMIN);
});

test("an account registered earlier for the address is removed with its data, not promoted", async () => {
  resetAccessCertCacheForTests();
  const { sqlite, env } = setup();
  const squatter = await hashPassword("squatter-password-1");
  sqlite
    .prepare(
      `INSERT INTO accounts (id, email, password_hash, password_salt, password_set_by_user, email_verified, is_admin, created_at)
       VALUES ('squat', ?, ?, ?, 1, 1, 0, 1)`,
    )
    .run(ADMIN, squatter.hash, squatter.salt);
  // What the squatter attached: a linked sign-in and an API key.
  sqlite.prepare("INSERT INTO oauth_identities (provider, provider_user_id, account_id, provider_email, created_at) VALUES ('google', 'g1', 'squat', ?, 1)").run(ADMIN);
  const oldToken = crypto.randomUUID();
  await writeSession(env, oldToken, sqlite.prepare("SELECT * FROM accounts WHERE id = 'squat'").get() as Record<string, unknown>);
  assert.ok(await getSessionContext(env, oldToken));

  const token = await signInAccessAdmin(await visit(), env);
  assert.ok(token);
  const rows = accounts(sqlite);
  assert.equal(rows.length, 1);
  assert.notEqual(rows[0].id, "squat");
  assert.equal(rows[0].is_admin, 1);
  assert.equal((sqlite.prepare("SELECT COUNT(*) AS n FROM oauth_identities").get() as { n: number }).n, 0);
  assert.equal(await getSessionContext(env, oldToken), null);
  assert.equal((await getSessionContext(env, token))?.account?.id, rows[0].id);
});

test("once an administrator exists, an ordinary account with the address is left alone", async () => {
  resetAccessCertCacheForTests();
  const { sqlite, env } = setup();
  sqlite.prepare("INSERT INTO accounts (id, email, password_hash, password_salt, email_verified, is_admin, created_at) VALUES ('other', 'other@example.com', 'h', 's', 1, 1, 1)").run();
  sqlite.prepare("INSERT INTO accounts (id, email, password_hash, password_salt, email_verified, is_admin, created_at) VALUES ('user', ?, 'h', 's', 1, 0, 1)").run(ADMIN);
  assert.equal(await signInAccessAdmin(await visit(), env), null);
  const row = sqlite.prepare("SELECT is_admin FROM accounts WHERE id = 'user'").get() as { is_admin: number };
  assert.equal(row.is_admin, 0);
});

test("the session lasts as long as an Access session", async () => {
  resetAccessCertCacheForTests();
  const { env } = setup();
  const ttls: number[] = [];
  const put = env.SESSIONS.put.bind(env.SESSIONS);
  (env.SESSIONS as { put: unknown }).put = async (key: string, value: string, options?: { expirationTtl?: number }) => {
    ttls.push(options?.expirationTtl ?? -1);
    return put(key, value, options as never);
  };
  assert.ok(await signInAccessAdmin(await visit(), env));
  assert.ok(ttls.length >= 2 && ttls.every((ttl) => ttl === 24 * 60 * 60), String(ttls));
});

test("a token that is not a user assertion is refused", async () => {
  resetAccessCertCacheForTests();
  for (const claims of [{ type: "service" }, { sub: "" }]) {
    const { sqlite, env } = setup();
    assert.equal(await signInAccessAdmin(await visit({}, claims), env), null, JSON.stringify(claims));
    assert.equal(accounts(sqlite).length, 0);
  }
});

test("an existing administrator keeps their own password and is just signed in", async () => {
  resetAccessCertCacheForTests();
  const { sqlite, env } = setup();
  const own = await hashPassword("owners-own-password-1");
  sqlite
    .prepare(
      `INSERT INTO accounts (id, email, password_hash, password_salt, password_set_by_user, email_verified, is_admin, created_at)
       VALUES ('adm', ?, ?, ?, 1, 1, 1, 1)`,
    )
    .run(ADMIN, own.hash, own.salt);
  const token = await signInAccessAdmin(await visit(), env);
  assert.ok(token);
  const row = sqlite.prepare("SELECT password_hash, password_set_by_user FROM accounts WHERE id = 'adm'").get() as Record<string, unknown>;
  assert.equal(row.password_hash, own.hash);
  assert.equal(row.password_set_by_user, 1);
});

test("a disabled account is never signed in or re-enabled", async () => {
  resetAccessCertCacheForTests();
  const { sqlite, env } = setup();
  sqlite
    .prepare(
      `INSERT INTO accounts (id, email, password_hash, password_salt, email_verified, is_admin, disabled, created_at)
       VALUES ('off', ?, 'h', 's', 1, 1, 1, 1)`,
    )
    .run(ADMIN);
  assert.equal(await signInAccessAdmin(await visit(), env), null);
  assert.equal((sqlite.prepare("SELECT disabled FROM accounts WHERE id = 'off'").get() as { disabled: number }).disabled, 1);
});

test("an administrator who is already signed in gets no new session", async () => {
  resetAccessCertCacheForTests();
  const { env } = setup();
  const token = await signInAccessAdmin(await visit(), env);
  assert.ok(token);
  assert.equal(await signInAccessAdmin(await visit({ Cookie: `session=${token}` }), env), null);
});

test("two first visits at once leave a single administrator", async () => {
  resetAccessCertCacheForTests();
  const { sqlite, env } = setup();
  const tokens = await Promise.all([signInAccessAdmin(await visit(), env), signInAccessAdmin(await visit(), env)]);
  assert.ok(tokens.every(Boolean));
  assert.equal(accounts(sqlite).length, 1);
});

test("the Worker entry answers the admin page with a session cookie and a redirect", async () => {
  resetAccessCertCacheForTests();
  const { env } = setup();
  const context = { waitUntil() {} } as unknown as ExecutionContext;
  const response = await entry.fetch(await visit(), env, context);
  assert.equal(response.status, 302);
  assert.equal(response.headers.get("Location"), "/admin");
  assert.match(response.headers.get("Set-Cookie") ?? "", /^session=[^;]+; HttpOnly; Secure; SameSite=Lax; Path=\/; Max-Age=86400$/);
  assert.equal(response.headers.get("Cache-Control"), "no-store");
});

test("an administrator with 2FA is asked for the code instead of being signed in", async () => {
  resetAccessCertCacheForTests();
  const { sqlite, env } = setup();
  sqlite
    .prepare(
      `INSERT INTO accounts (id, email, password_hash, password_salt, email_verified, is_admin, totp_enabled, created_at)
       VALUES ('boss', ?, 'h', 's', 1, 1, 1, 1)`,
    )
    .run(ADMIN);
  const context = { waitUntil() {} } as unknown as ExecutionContext;
  const response = await entry.fetch(await visit(), env, context);
  assert.equal(response.status, 302);
  assert.equal(response.headers.get("Location"), "/");
  const cookie = response.headers.get("Set-Cookie") ?? "";
  assert.match(cookie, /^oauth_totp=[^;]+; HttpOnly; Secure; SameSite=Lax; Path=\/api\/oauth-totp/);
  // Ingen ny session, och en eventuell gammal rensas.
  assert.doesNotMatch(cookie, /session=[^;]/);
  assert.match(cookie, /session=; [^,]*Max-Age=0/);
});

test("the admin API and other methods never mint a session", async () => {
  resetAccessCertCacheForTests();
  const { sqlite, env } = setup();
  const context = { waitUntil() {} } as unknown as ExecutionContext;
  for (const [method, path] of [["POST", "/admin"], ["GET", "/admin/api/stats"], ["GET", "/"]]) {
    const request = new Request(`https://letters.example.com${path}`, {
      method,
      headers: { "cf-access-jwt-assertion": await assertion() },
    });
    // The inner app is not set up here; whatever it answers, no session is minted.
    const response = await entry.fetch(request, env, context).catch(() => null);
    assert.equal(response?.headers.get("Set-Cookie") ?? null, null, `${method} ${path}`);
  }
  assert.equal(accounts(sqlite).length, 0);
});

test("accessConfigured accepts the ACCESS_* names written by tools/setup.mjs", () => {
  assert.equal(accessConfigured({ ACCESS_TEAM_DOMAIN: TEAM, ACCESS_AUD: AUD }), true);
  assert.equal(accessConfigured({ ACCESS_TEAM_DOMAIN: TEAM }), false);
});

test("password change revokes only the owner's keys and preserves only the current session until its original expiry", async (t) => {
  const newPassword = crypto.randomUUID();
  t.mock.timers.enable({ apis: ["Date"], now: 1_800_000_000_000 });
  const { sqlite, env } = setup();
  t.after(() => sqlite.close());
  sqlite.exec(`
    INSERT INTO accounts (id, email, password_hash, password_salt, email_verified, created_at)
    VALUES ('owner', 'owner@example.com', 'h', 's', 1, 1),
           ('other', 'other@example.com', 'h', 's', 1, 1);
    INSERT INTO api_keys (id, account_id, key_hash, name, created_at)
    VALUES ('owner-key', 'owner', 'h1', 'Owner key', 1),
           ('other-key', 'other', 'h2', 'Other key', 1);
  `);
  const readOwner = () => sqlite.prepare("SELECT * FROM accounts WHERE id = 'owner'").get()!;
  const authenticatedAt = Date.now() - 1000;
  const put = t.mock.method(env.SESSIONS, "put");
  await writeSession(env, "current", readOwner(), authenticatedAt, 7);
  await writeSession(env, "other", readOwner(), authenticatedAt, 60);
  assert.equal(await sessionRemainingSeconds(env, "current"), 7);
  assert.deepEqual(put.mock.calls.slice(0, 2).map(({ arguments: args }) => args[2]), [
    { expirationTtl: 60 }, { expirationTtl: 60 },
  ]);

  // Pretend a read immediately after the write sees the previous account snapshot.
  const staleOwner = readOwner();
  const prepare = env.DB.prepare.bind(env.DB);
  let passwordWritten = false;
  const batch = env.DB.batch.bind(env.DB);
  t.mock.method(env.DB, "batch", async (statements: D1PreparedStatement[]) => {
    const result = await batch(statements);
    passwordWritten = true;
    return result;
  });
  const staleRead = t.mock.method(env.DB, "prepare", (sql: string) => {
    if (passwordWritten && sql === "SELECT * FROM accounts WHERE id = ?") {
      return { bind: () => ({ first: async () => staleOwner }) };
    }
    return prepare(sql);
  });
  const response = await app.fetch(new Request("https://example.com/api/set-password", {
    method: "POST",
    headers: { Cookie: "session=current", Origin: "https://example.com", "Content-Type": "application/json" },
    body: JSON.stringify({ newPassword }),
  }), env, { waitUntil() {} } as unknown as ExecutionContext);
  staleRead.mock.restore();
  assert.equal(response.status, 200, await response.text());
  const owner = readOwner();
  assert.equal(owner.password_set_by_user, 1);
  assert.ok(await verifyPassword(newPassword, String(owner.password_hash), String(owner.password_salt)));
  assert.deepEqual(sqlite.prepare("SELECT id FROM api_keys ORDER BY id").all().map((key) => key.id), ["other-key"]);
  assert.equal(await getSessionContext(env, "other"), null);
  assert.equal((await getSessionContext(env, "current"))?.authenticatedAt, authenticatedAt);

  t.mock.timers.tick(6999);
  assert.equal(await sessionRemainingSeconds(env, "current"), 1);
  assert.ok(await getSessionContext(env, "current"));
  t.mock.timers.tick(1);
  assert.equal(await sessionRemainingSeconds(env, "current"), 0);
  assert.equal(await getSessionContext(env, "current"), null);
  assert.equal(await env.SESSIONS.get("session:current"), "owner", "KV can retain an expired session");
});

test("a missing session binding has no time left, while legacy bindings retain their fallback", async () => {
  const { sqlite, env } = setup();
  try {
    assert.equal(await sessionRemainingSeconds(env, "missing"), 0);
    await env.SESSIONS.put("sessionbind:legacy", JSON.stringify({ accountId: "owner" }));
    assert.equal(await sessionRemainingSeconds(env, "legacy"), 24 * 60 * 60);
  } finally {
    sqlite.close();
  }
});

test("updating a missing account cannot report a successful password change", async (t) => {
  const { sqlite, env } = setup();
  t.after(() => sqlite.close());
  await assert.rejects(setPassword(env, "missing", "new-password-123"), /Konto saknas/);
});

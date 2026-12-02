import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";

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

const { handleFirstAdmin } = await import("../src/first-admin.ts");
const { default: entry } = await import("../src/access-index.ts");
const { getSessionContext, signup } = await import("../src/auth.ts");
const { reservedForFirstAdmin } = await import("../src/db.ts");
const { verifyPassword } = await import("../../shared/crypto.ts");
type Env = import("../src/db.ts").Env;

const ORIGIN = "https://__PUBLIC_HOST__";
const OWNER = "owner@example.com";
const PASSWORD = "Abcdefghijkmnpqrstuvwx23";

// A real SQLite database with the real migrations behind the D1 calls the code uses.
function setup(extra: Record<string, unknown> = {}) {
  const sqlite = new DatabaseSync(":memory:");
  const directory = new URL("../../infra/migrations/", import.meta.url);
  for (const file of readdirSync(directory).sort()) sqlite.exec(readFileSync(new URL(file, directory), "utf8"));
  const statement = (sql: string, args: unknown[] = []) => ({
    bind: (...values: unknown[]) => statement(sql, values),
    async first() {
      return (sqlite.prepare(sql).get(...(args as never[])) as Record<string, unknown> | undefined) ?? null;
    },
    async run() {
      const result = sqlite.prepare(sql).run(...(args as never[]));
      return { meta: { changes: Number(result.changes) } };
    },
    async all() {
      return { results: sqlite.prepare(sql).all(...(args as never[])) };
    },
  });
  const store = new Map<string, string>();
  const env = {
    DB: {
      prepare: (sql: string) => statement(sql),
      async batch(statements: { run(): Promise<unknown> }[]) {
        for (const item of statements) await item.run();
        return [];
      },
      withSession() {
        return this;
      },
    },
    ATTACHMENTS: { delete: async () => {} },
    SESSIONS: {
      get: async (key: string) => store.get(key) ?? null,
      put: async (key: string, value: string) => void store.set(key, value),
      delete: async (key: string) => void store.delete(key),
    },
    ASSETS: { fetch: async () => new Response('<input value="{{admin_email}}">') },
    ADMIN_EMAIL: OWNER,
    ...extra,
  } as unknown as Env;
  return { sqlite, env };
}

const claim = (password: string | null = PASSWORD, origin: string | null = ORIGIN, headers: Record<string, string> = {}) => {
  const body = new URLSearchParams(password === null ? {} : { password }).toString();
  return new Request(`${ORIGIN}/setup`, {
    method: "POST",
    body,
    headers: {
      "Content-Type": "application/x-www-form-urlencoded",
      "Content-Length": String(new TextEncoder().encode(body).length),
      ...(origin ? { Origin: origin } : {}),
      ...headers,
    },
  });
};
const count = (sqlite: DatabaseSync, where = "1=1") =>
  (sqlite.prepare(`SELECT COUNT(*) AS n FROM accounts WHERE ${where}`).get() as { n: number }).n;

test("the setup page shows the owner's address while no administrator exists", async () => {
  const { env } = setup({ ADMIN_EMAIL: "a<b>@example.com, other@example.com" });
  assert.equal(await handleFirstAdmin(new Request(`${ORIGIN}/api/me`), env), null);
  const { env: valid } = setup();
  const response = (await handleFirstAdmin(new Request(`${ORIGIN}/setup`), valid))!;
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("Cache-Control"), "no-store");
  assert.match(await response.text(), /value="owner@example\.com"/);
});

test("posting the form creates the administrator with that password and signs it in", async () => {
  const { sqlite, env } = setup();
  const response = (await handleFirstAdmin(claim(), env))!;
  assert.equal(response.status, 303);
  assert.equal(response.headers.get("Location"), `${ORIGIN}/admin`);
  const row = sqlite.prepare("SELECT * FROM accounts").get() as Record<string, unknown>;
  assert.equal(row.email, OWNER);
  assert.equal(row.is_admin, 1);
  assert.equal(row.email_verified, 1);
  assert.equal(row.password_set_by_user, 1);
  assert.equal(await verifyPassword(PASSWORD, row.password_hash as string, row.password_salt as string), true);
  const token = /session=([^;]+)/.exec(response.headers.get("Set-Cookie") ?? "")?.[1];
  assert.equal((await getSessionContext(env, token!))?.account?.id, row.id);
});

test("the page closes for good after the first claim", async () => {
  const { sqlite, env } = setup();
  await handleFirstAdmin(claim(), env);
  for (const request of [new Request(`${ORIGIN}/setup`), claim("Another-password-1234")]) {
    const response = (await handleFirstAdmin(request, env))!;
    assert.equal(response.status, 302);
    assert.equal(response.headers.get("Location"), `${ORIGIN}/`);
  }
  const row = sqlite.prepare("SELECT password_hash, password_salt FROM accounts").get() as Record<string, string>;
  assert.equal(await verifyPassword(PASSWORD, row.password_hash, row.password_salt), true);
  assert.equal(count(sqlite), 1);
});

test("a post from another origin, or a bad password, creates nothing", async () => {
  const { sqlite, env } = setup();
  assert.equal((await handleFirstAdmin(claim(PASSWORD, "https://evil.example"), env))!.status, 403);
  assert.equal((await handleFirstAdmin(claim(PASSWORD, null), env))!.status, 403);
  assert.equal((await handleFirstAdmin(claim("short"), env))!.status, 400);
  assert.equal((await handleFirstAdmin(claim("x".repeat(201)), env))!.status, 400);
  assert.equal((await handleFirstAdmin(claim(null), env))!.status, 413);
  assert.equal(count(sqlite), 0);
});

test("without an owner address the page is closed", async () => {
  const { sqlite, env } = setup({ ADMIN_EMAIL: "" });
  const response = (await handleFirstAdmin(claim(), env))!;
  assert.equal(response.status, 302);
  assert.equal(count(sqlite), 0);
});

test("an account that already uses the address is refused and left untouched", async () => {
  for (const stored of [OWNER, " Owner@Example.com "]) {
    const { sqlite, env } = setup();
    sqlite
      .prepare("INSERT INTO accounts (id, email, password_hash, password_salt, email_verified, is_admin, created_at) VALUES ('user', ?, 'h', 's', 1, 0, 1)")
      .run(stored);
    sqlite.prepare("INSERT INTO oauth_identities (provider, provider_user_id, account_id, provider_email, created_at) VALUES ('google', 'g1', 'user', 'x', 1)").run();
    const response = (await handleFirstAdmin(claim(), env))!;
    assert.equal(response.status, 409);
    assert.equal(count(sqlite, "id = 'user'"), 1);
    assert.equal(count(sqlite, "is_admin = 1"), 0);
    assert.equal((sqlite.prepare("SELECT COUNT(*) AS n FROM oauth_identities").get() as { n: number }).n, 1);
  }
});

test("an administrator that exists is never replaced by a second claim", async () => {
  const { sqlite, env } = setup();
  assert.equal((await handleFirstAdmin(claim(), env))!.status, 303);
  const before = sqlite.prepare("SELECT id FROM accounts").get() as { id: string };
  assert.equal((await handleFirstAdmin(claim("Second-password-9999"), env))!.status, 302);
  assert.equal((sqlite.prepare("SELECT id FROM accounts").get() as { id: string }).id, before.id);
});

test("the answers carry the app's security headers", async () => {
  const { env } = setup();
  for (const response of [
    (await handleFirstAdmin(new Request(`${ORIGIN}/setup`), env))!,
    (await handleFirstAdmin(claim(), env))!,
  ]) {
    assert.match(response.headers.get("Content-Security-Policy") ?? "", /frame-ancestors 'none'/);
    assert.equal(response.headers.get("X-Frame-Options"), "DENY");
    assert.equal(response.headers.get("X-Content-Type-Options"), "nosniff");
  }
});

test("a cross-site request, a wrong type or an oversized body creates nothing", async () => {
  const { sqlite, env } = setup();
  assert.equal((await handleFirstAdmin(claim(PASSWORD, ORIGIN, { "Sec-Fetch-Site": "cross-site" }), env))!.status, 403);
  assert.equal((await handleFirstAdmin(claim(PASSWORD, ORIGIN, { "Content-Type": "application/json" }), env))!.status, 415);
  assert.equal((await handleFirstAdmin(claim("x".repeat(5000)), env))!.status, 413);
  assert.equal((await handleFirstAdmin(claim(PASSWORD, ORIGIN, { "Content-Length": "0" }), env))!.status, 413);
  assert.equal(count(sqlite), 0);
});

test("an address with replacement characters is shown as it is", async () => {
  const { env } = setup({ ADMIN_EMAIL: "a$&b@example.com" });
  const response = (await handleFirstAdmin(new Request(`${ORIGIN}/setup`), env))!;
  assert.match(await response.text(), /value="a\$&amp;b@example\.com"/);
});

test("two claims at once create a single administrator", async () => {
  const { sqlite, env } = setup();
  const [a, b] = await Promise.all([handleFirstAdmin(claim(), env), handleFirstAdmin(claim("Second-password-9999"), env)]);
  assert.equal(count(sqlite), 1);
  assert.deepEqual([a!.status, b!.status].sort(), [302, 303]);
  assert.equal(count(sqlite, "is_admin = 1"), 1);
});

test("the Worker entry serves /setup before anything else", async () => {
  const { env } = setup();
  const context = { waitUntil() {} } as unknown as ExecutionContext;
  const response = await entry.fetch(new Request(`${ORIGIN}/setup`), env, context);
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("X-Robots-Tag"), "noindex, nofollow");
});

test("until the administrator exists, the front page and /admin lead to the setup page", async () => {
  const { env } = setup();
  const context = { waitUntil() {} } as unknown as ExecutionContext;
  for (const path of ["/", "/admin", "/admin/"]) {
    const response = await entry.fetch(new Request(`${ORIGIN}${path}`), env, context);
    assert.equal(response.status, 302, path);
    assert.equal(response.headers.get("Location"), `${ORIGIN}/setup`, path);
  }
  await handleFirstAdmin(claim(), env);
  const after = await entry.fetch(new Request(`${ORIGIN}/`), env, context).catch(() => null);
  assert.notEqual(after?.headers.get("Location") ?? null, `${ORIGIN}/setup`);
});

test("nobody can register the owner's address before the administrator exists", async () => {
  const { sqlite, env } = setup({ ADMIN_EMAIL: "Owner@Example.com, second@example.com" });
  assert.equal(await reservedForFirstAdmin(env, " owner@example.com "), true);
  assert.equal(await reservedForFirstAdmin(env, "second@example.com"), true);
  assert.equal(await reservedForFirstAdmin(env, "someone@example.com"), false);
  await assert.rejects(signup(env, "owner@example.com", "a-long-enough-password"), /reserverad/);
  assert.equal(count(sqlite), 0);
});

test("once the administrator exists the address is no longer reserved", async () => {
  const { env } = setup();
  await handleFirstAdmin(claim(), env);
  assert.equal(await reservedForFirstAdmin(env, OWNER), false);
});

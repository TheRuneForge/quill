// tools/setup.mjs against a mocked Cloudflare API: nothing here reaches the network.
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { ACCESS_APP, ADMIN_PATHS, BUILD_COMMAND, BUCKET, DEPLOY_COMMAND, KV_TITLE, QUEUE, WORKER, createClient, main } from "./setup.mjs";

const root = join(import.meta.dirname, "..");
const TOKEN = "tok_" + "a1B2c3D4".repeat(5);
const ACCOUNT = "a".repeat(32);
const DB = { name: "quill", uuid: "11111111-1111-1111-1111-111111111111" };
const NS = { title: KV_TITLE, id: "b".repeat(32) };
const env = (extra = {}) => ({ CLOUDFLARE_API_TOKEN: TOKEN, PUBLIC_HOST: "letters.example.com", ...extra });

// A fake account. `state` holds what exists; every call is recorded.
function cloudflare(state = {}) {
  const s = { databases: [], namespaces: [], buckets: [], queues: [], bindings: null, accounts: [{ id: ACCOUNT, name: "x" }], members: null, organization: null, apps: [], fail: {}, ...state };
  const calls = [];
  const reply = (result, status = 200, errors = []) =>
    new Response(JSON.stringify({ success: status < 400, result, errors }), { status });
  const fetchImpl = async (url, init = {}) => {
    const method = init.method ?? "GET";
    const path = new URL(url).pathname.replace("/client/v4", "");
    calls.push({ method, path, body: init.body, auth: init.headers?.Authorization });
    for (const [needle, status] of Object.entries(s.fail)) if (path.includes(needle)) return reply(null, status, [{ code: 9109, message: "denied" }]);
    const page = Number(new URL(url).searchParams.get("page") ?? 1);
    const paged = (items) => items.slice((page - 1) * 100, page * 100);
    if (path === "/accounts") return reply(paged(s.accounts));
    if (path.endsWith("/d1/database")) {
      if (method === "POST") {
        const db = { name: JSON.parse(init.body).name, uuid: "22222222-2222-2222-2222-222222222222" };
        s.databases.push(db);
        return reply(db);
      }
      return reply(paged(s.databases));
    }
    if (path.endsWith("/storage/kv/namespaces")) {
      if (method === "POST") {
        const ns = { title: JSON.parse(init.body).title, id: "c".repeat(32) };
        s.namespaces.push(ns);
        return reply(ns);
      }
      return reply(paged(s.namespaces));
    }
    if (path.endsWith("/r2/buckets")) {
      // The list is cursor-paged and never contains the bucket on its first page.
      if (method === "POST") s.buckets.push({ name: JSON.parse(init.body).name });
      return reply(method === "POST" ? {} : { buckets: [] });
    }
    if (path.includes("/r2/buckets/")) {
      const found = s.buckets.some((b) => path.endsWith(`/${b.name}`));
      return found ? reply({ name: BUCKET }) : reply(null, 404, [{ code: 10006, message: "no such bucket" }]);
    }
    if (path.endsWith("/queues")) {
      if (method === "POST") s.queues.push({ queue_name: JSON.parse(init.body).queue_name });
      return reply(method === "POST" ? {} : paged(s.queues));
    }
    if (path.endsWith(`/workers/scripts/${WORKER}/settings`)) {
      return s.bindings ? reply({ bindings: s.bindings }) : reply(null, 404, [{ code: 10007, message: "not found" }]);
    }
    if (path.endsWith("/members")) return s.members ? reply(paged(s.members)) : reply(null, 404);
    if (path.endsWith("/access/organizations")) return s.organization ? reply(s.organization) : reply(null, 404);
    if (path.endsWith("/access/apps")) {
      if (method === "POST") {
        const app = { ...JSON.parse(init.body), aud: "d".repeat(64) };
        // The API reports the destinations back, not the old self_hosted_domains.
        s.apps.push(app);
        return reply(app);
      }
      return reply(paged(s.apps));
    }
    return reply(null, 404);
  };
  return { fetchImpl, calls, state: s };
}

async function run(account, environment = env(), argv = []) {
  const before = account.calls.length;
  const out = [];
  const deployed = [];
  let error;
  let status;
  try {
    status = await main({
      argv,
      env: environment,
      fetchImpl: account.fetchImpl,
      deploy: async (e) => (deployed.push(e), 0),
      say: (m) => out.push(m),
    });
  } catch (e) {
    error = e;
  }
  return { out: out.join("\n"), deployed, error, status, writes: account.calls.slice(before).filter((c) => c.method !== "GET") };
}

test("creates what is missing, exactly once, and hands the IDs to the deploy", async () => {
  const account = cloudflare();
  const r = await run(account);
  assert.equal(r.error, undefined);
  assert.deepEqual(r.writes.map((w) => `${w.method} ${w.path.replace(ACCOUNT, "A")}`).sort(), [
    "POST /accounts/A/d1/database",
    "POST /accounts/A/queues",
    "POST /accounts/A/r2/buckets",
    "POST /accounts/A/storage/kv/namespaces",
  ]);
  assert.deepEqual(JSON.parse(r.writes.find((w) => w.path.endsWith("/queues")).body), { queue_name: QUEUE });
  assert.deepEqual(JSON.parse(r.writes.find((w) => w.path.endsWith("/r2/buckets")).body), { name: BUCKET });
  assert.equal(r.deployed.length, 1);
  assert.equal(r.deployed[0].D1_DATABASE_ID, "22222222-2222-2222-2222-222222222222");
  assert.equal(r.deployed[0].KV_SESSIONS_ID, "c".repeat(32));
  assert.equal(r.deployed[0].CLOUDFLARE_ACCOUNT_ID, ACCOUNT);
  // A second run finds all of it and creates nothing.
  const again = await run(account);
  assert.deepEqual(again.writes, []);
  assert.equal(again.deployed.length, 1);
});

test("reuses existing resources and creates nothing", async () => {
  const account = cloudflare({ databases: [DB], namespaces: [NS], buckets: [{ name: BUCKET }], queues: [{ queue_name: QUEUE }] });
  const r = await run(account);
  assert.equal(r.error, undefined);
  assert.deepEqual(r.writes, []);
  assert.equal(r.deployed[0].D1_DATABASE_ID, DB.uuid);
  assert.equal(r.deployed[0].KV_SESSIONS_ID, NS.id);
  assert.match(r.out, /exists/);
});

test("looks resources up by exact name, not by similar ones", async () => {
  const account = cloudflare({ databases: [{ name: "quill-old", uuid: DB.uuid }], buckets: [{ name: `${BUCKET}-2` }] });
  const r = await run(account);
  assert.equal(r.writes.filter((w) => w.path.endsWith("/d1/database")).length, 1);
  assert.equal(r.writes.filter((w) => w.path.endsWith("/r2/buckets")).length, 1);
});

test("D1_DATABASE_NAME selects the database to reuse", async () => {
  const account = cloudflare({ databases: [DB, { name: "letters", uuid: "33333333-3333-3333-3333-333333333333" }], namespaces: [NS], buckets: [{ name: BUCKET }], queues: [{ queue_name: QUEUE }] });
  const r = await run(account, env({ D1_DATABASE_NAME: "letters" }));
  assert.equal(r.deployed[0].D1_DATABASE_ID, "33333333-3333-3333-3333-333333333333");
  assert.deepEqual(r.writes, []);
});

test("--check reads only and never deploys", async () => {
  const account = cloudflare({ databases: [DB] });
  const r = await run(account, env(), ["--check"]);
  assert.equal(r.error, undefined);
  assert.deepEqual(r.writes, []);
  assert.deepEqual(r.deployed, []);
  assert.match(r.out, /Would reuse D1 database/);
  assert.match(r.out, /Would create KV namespace/);
  assert.match(r.out, /Would create queue "quill-send-jobs"/);
  assert.match(r.out, /Nothing was changed/);
});

test("a read-only client refuses writes outright", async () => {
  const account = cloudflare();
  const api = createClient({ token: TOKEN, fetchImpl: account.fetchImpl, readOnly: true });
  await assert.rejects(api("POST", ["accounts", ACCOUNT, "queues"], { body: {} }), /Read-only/);
  assert.equal(account.calls.length, 0);
});

test("never prints the token", async () => {
  const account = cloudflare({ fail: { "/queues": 403 } });
  const r = await run(account);
  assert.match(r.error.message, /HTTP 403/);
  assert.ok(!(r.out + r.error.message).includes(TOKEN));
  assert.ok(account.calls.every((c) => c.auth === `Bearer ${TOKEN}`));
});

test("rejects malformed input before any request", async () => {
  for (const bad of [
    { CLOUDFLARE_API_TOKEN: "" },
    { CLOUDFLARE_API_TOKEN: "short token!" },
    { PUBLIC_HOST: "" },
    { PUBLIC_HOST: "https://letters.example.com/" },
    { CLOUDFLARE_ACCOUNT_ID: "xyz" },
    { D1_DATABASE_NAME: "bad name; drop" },
    { D1_DATABASE_ID: "not-a-uuid" },
    { KV_SESSIONS_ID: "nope" },
  ]) {
    const account = cloudflare();
    const r = await run(account, env(bad));
    assert.ok(r.error, JSON.stringify(bad));
    assert.equal(account.calls.length, 0, JSON.stringify(bad));
  }
});

test("refuses API paths outside the account", async () => {
  const api = createClient({ token: TOKEN, fetchImpl: async () => assert.fail("must not be called") });
  await assert.rejects(api("GET", ["zones"]), /Refusing/);
  await assert.rejects(api("GET", ["accounts", ACCOUNT, "..", "zones"]), /Refusing/);
  await assert.rejects(api("GET", ["accounts", "a/b"]), /Refusing/);
});

test("an API error stops the run before anything is deployed", async () => {
  const account = cloudflare({ fail: { "/d1/database": 500 } });
  const r = await run(account);
  assert.match(r.error.message, /HTTP 500: denied \[code: 9109\]/);
  assert.deepEqual(r.deployed, []);
  assert.deepEqual(r.writes, []);
});

test("does not guess between several accounts", async () => {
  const account = cloudflare({ accounts: [{ id: ACCOUNT }, { id: "d".repeat(32) }] });
  const r = await run(account);
  assert.match(r.error.message, /Could not identify/);
  assert.deepEqual(r.writes, []);
  const chosen = await run(cloudflare({ accounts: [{ id: ACCOUNT }, { id: "d".repeat(32) }] }), env({ CLOUDFLARE_ACCOUNT_ID: "d".repeat(32) }));
  assert.equal(chosen.deployed[0].CLOUDFLARE_ACCOUNT_ID, "d".repeat(32));
});

test("never creates a database when the deployed Worker already uses another", async () => {
  const account = cloudflare({ bindings: [{ name: "DB", type: "d1", id: "44444444-4444-4444-4444-444444444444" }, { name: "SESSIONS", type: "kv_namespace", namespace_id: NS.id }], namespaces: [NS] });
  const r = await run(account);
  assert.match(r.error.message, /Nothing was created/);
  assert.deepEqual(r.writes, []);
  assert.deepEqual(r.deployed, []);
});

test("refuses a database that differs from the Worker's current one", async () => {
  const account = cloudflare({ databases: [DB], namespaces: [NS], bindings: [{ name: "DB", id: "44444444-4444-4444-4444-444444444444" }] });
  const r = await run(account);
  assert.match(r.error.message, /different D1 database/);
  assert.deepEqual(r.writes, []);
});

test("pins reuse an installation whose resources have other names", async () => {
  const other = { name: "prod-letters", uuid: "55555555-5555-5555-5555-555555555555" };
  const ns = { title: "prod-sessions", id: "e".repeat(32) };
  const account = cloudflare({
    databases: [other], namespaces: [ns], buckets: [{ name: BUCKET }], queues: [{ queue_name: QUEUE }],
    bindings: [{ name: "DB", id: other.uuid }, { name: "SESSIONS", namespace_id: ns.id }],
  });
  const r = await run(account, env({ D1_DATABASE_ID: other.uuid, KV_SESSIONS_ID: ns.id }));
  assert.equal(r.error, undefined);
  assert.deepEqual(r.writes, []);
  assert.equal(r.deployed[0].D1_DATABASE_NAME, "prod-letters");
  const missing = await run(cloudflare(), env({ D1_DATABASE_ID: other.uuid }));
  assert.match(missing.error.message, /does not match/);
  assert.deepEqual(missing.writes, []);
});

test("refuses to deploy a preview branch", async () => {
  const account = cloudflare();
  const r = await run(account, env({ WORKERS_CI_BRANCH: "feature" }));
  assert.match(r.error.message, /preview builds/);
  assert.equal(account.calls.length, 0);
  assert.equal((await run(cloudflare(), env({ WORKERS_CI_BRANCH: "main" }))).deployed.length, 1);
});

test("the fixed names match app/wrangler.jsonc and nothing else is hard-coded there", () => {
  const text = readFileSync(join(root, "app/wrangler.jsonc"), "utf8");
  const config = JSON.parse(text);
  assert.equal(config.name, WORKER);
  assert.equal(config.r2_buckets[0].bucket_name, BUCKET);
  assert.equal(config.queues.producers[0].queue, QUEUE);
  assert.equal(config.queues.consumers[0].queue, QUEUE);
  assert.equal(config.d1_databases[0].database_name, "__D1_DATABASE_NAME__");
  assert.equal(config.d1_databases[0].database_id, "__D1_DATABASE_ID__");
  assert.equal(config.kv_namespaces[0].id, "__KV_SESSIONS_ID__");
  assert.equal(config.routes[0].pattern, "__PUBLIC_HOST__");
  // The send queue is drained by the cron trigger, so it must stay.
  assert.deepEqual(config.triggers.crons, ["* * * * *"]);
  assert.doesNotMatch(text, /[0-9a-f]{32}/);
});

test("README and the engineering docs show the exact Workers Builds commands", () => {
  for (const file of ["README.md", "docs/eng/README.md"]) {
    const text = readFileSync(join(root, file), "utf8");
    assert.ok(text.includes(`Build command: \`${BUILD_COMMAND}\``), `${file}: build command`);
    assert.ok(text.includes(`Deploy command: \`${DEPLOY_COMMAND}\``), `${file}: deploy command`);
  }
});

test("no GitHub workflow deploys; Workers Builds does", () => {
  assert.ok(!existsSync(join(root, ".github/workflows/deploy.yml")));
});

test("finds resources and accounts that are not on the first page of a list", async () => {
  const filler = (n, make) => Array.from({ length: n }, (_, i) => make(i));
  const hex = (i) => i.toString(16).padStart(32, "0");
  const uuid = (i) => `00000000-0000-0000-0000-${i.toString(16).padStart(12, "0")}`;
  const account = cloudflare({
    accounts: [...filler(120, (i) => ({ id: hex(i + 1000) })), { id: ACCOUNT }],
    databases: [...filler(150, (i) => ({ name: `other-${i}`, uuid: uuid(i) })), DB],
    namespaces: [...filler(150, (i) => ({ title: `ns-${i}`, id: hex(i) })), NS],
    queues: [...filler(150, (i) => ({ queue_name: `q-${i}` })), { queue_name: QUEUE }],
    buckets: [{ name: BUCKET }],
  });
  const r = await run(account, env({ CLOUDFLARE_ACCOUNT_ID: ACCOUNT }));
  assert.equal(r.error, undefined);
  assert.deepEqual(r.writes, []);
  assert.equal(r.deployed[0].CLOUDFLARE_ACCOUNT_ID, ACCOUNT);
  assert.equal(r.deployed[0].D1_DATABASE_ID, DB.uuid);
  assert.equal(r.deployed[0].KV_SESSIONS_ID, NS.id);
});

test("an existing bucket is looked up by its exact name, and a lookup error is not 'missing'", async () => {
  const exists = await run(cloudflare({ databases: [DB], namespaces: [NS], buckets: [{ name: BUCKET }], queues: [{ queue_name: QUEUE }] }), env(), ["--check"]);
  assert.match(exists.out, /Would reuse R2 bucket/);
  const broken = await run(cloudflare({ databases: [DB], namespaces: [NS], fail: { "/r2/buckets": 500 } }));
  assert.match(broken.error.message, /HTTP 500/);
  assert.deepEqual(broken.writes, []);
});

test("forwards trimmed values and rejects ones that would break the rendered JSON", async () => {
  const ok = await run(cloudflare({ databases: [DB], namespaces: [NS], buckets: [{ name: BUCKET }], queues: [{ queue_name: QUEUE }] }),
    env({ PUBLIC_HOST: "  letters.example.com \n", TURNSTILE_HOSTNAMES: " letters.example.com " }));
  assert.equal(ok.deployed[0].PUBLIC_HOST, "letters.example.com");
  assert.equal(ok.deployed[0].TURNSTILE_HOSTNAMES, "letters.example.com");
  for (const bad of ['a"b', "a\\b", "a\nb", "a\u0007b"]) {
    for (const name of ["SYSTEM_FROM_ADDRESS", "FEEDBACK_NOTIFY_EMAIL", "SYSTEM_SMTP_HOST"]) {
      const account = cloudflare();
      const r = await run(account, env({ [name]: bad }));
      assert.match(r.error?.message ?? "", new RegExp(name), JSON.stringify([name, bad]));
      assert.equal(account.calls.length, 0);
    }
  }
});

// --- first administrator: found in the account, set before the deploy --------
const OWNER = { status: "accepted", user: { email: "Owner@Example.com" }, roles: [{ name: "Super Administrator - All Privileges" }] };
const GUEST = { status: "accepted", user: { email: "guest@example.com" }, roles: [{ name: "Workers Platform Admin" }] };
const INVITED = { status: "pending", user: { email: "invited@example.com" }, roles: [{ name: "Super Administrator - All Privileges" }] };
const TEAM = "team-name.cloudflareaccess.com";
const full = (extra = {}) => cloudflare({ databases: [DB], namespaces: [NS], buckets: [{ name: BUCKET }], queues: [{ queue_name: QUEUE }], members: [GUEST, INVITED, OWNER], organization: { auth_domain: TEAM }, ...extra });

test("the admin address is the Super Administrator, not an invited or limited member", async () => {
  const account = full();
  const r = await run(account);
  assert.equal(r.error, undefined);
  assert.equal(r.deployed[0].ADMIN_EMAIL, "owner@example.com");
  assert.equal(r.deployed[0].CF_ACCESS_TEAM_DOMAIN, TEAM);
  assert.equal(r.deployed[0].CF_ACCESS_AUD, "d".repeat(64));
  const post = JSON.parse(r.writes.find((w) => w.path.endsWith("/access/apps")).body);
  assert.equal(post.name, ACCESS_APP);
  assert.deepEqual(post.destinations.map((d) => d.uri), ADMIN_PATHS.map((path) => `letters.example.com${path}`));
  assert.deepEqual(post.policies[0].include, [{ email: { email: "owner@example.com" } }]);
});

test("a second deploy finds the Access application and writes nothing", async () => {
  const account = full();
  await run(account);
  const again = await run(account);
  assert.deepEqual(again.writes, []);
  assert.equal(again.deployed[0].CF_ACCESS_AUD, "d".repeat(64));
  assert.equal(again.deployed[0].ADMIN_EMAIL, "owner@example.com");
  assert.match(again.out, /exists \(reused\)/);
});

test("values given as build variables are kept and nothing is looked up for them", async () => {
  const account = full();
  const r = await run(account, env({ ADMIN_EMAIL: "me@example.com", CF_ACCESS_TEAM_DOMAIN: "mine.cloudflareaccess.com", CF_ACCESS_AUD: "e".repeat(64) }));
  assert.deepEqual(r.writes, []);
  assert.equal(r.deployed[0].ADMIN_EMAIL, "me@example.com");
  assert.equal(r.deployed[0].CF_ACCESS_TEAM_DOMAIN, "mine.cloudflareaccess.com");
  assert.equal(r.deployed[0].CF_ACCESS_AUD, "e".repeat(64));
  assert.ok(!account.calls.some((c) => c.path.endsWith("/members") || c.path.includes("/access/")));
});

test("a token without the Access permissions still deploys, and says what is missing", async () => {
  const account = full({ fail: { "/members": 403 } });
  const r = await run(account);
  assert.equal(r.error, undefined);
  assert.equal(r.deployed.length, 1);
  assert.equal(r.deployed[0].CF_ACCESS_AUD, "");
  assert.match(r.out, /Admin access skipped: the Build token lacks/);
  assert.deepEqual(r.writes, []);
});

test("an account without a Super Administrator creates no Access application", async () => {
  const r = await run(full({ members: [GUEST, INVITED] }));
  assert.deepEqual(r.writes, []);
  assert.equal(r.deployed[0].ADMIN_EMAIL, "");
  assert.match(r.out, /no usable Super Administrator/);
});

test("an invalid ADMIN_EMAIL creates no Access application", async () => {
  const r = await run(full(), env({ ADMIN_EMAIL: "not-an-address" }));
  assert.deepEqual(r.writes, []);
  assert.equal(r.deployed[0].CF_ACCESS_AUD, "");
  assert.match(r.out, /ADMIN_EMAIL must be/);
});

test("--check reports the Access application and writes nothing", async () => {
  const r = await run(full(), env(), ["--check"]);
  assert.deepEqual(r.writes, []);
  assert.match(r.out, /Would create Access application "Quill admin"/);
});

test("an address that could break the rendered config is never used", async () => {
  const evil = { status: "accepted", user: { email: 'a"b@example.com' }, roles: [{ name: "Super Administrator - All Privileges" }] };
  const placeholder = { status: "accepted", user: { email: "__PUBLIC_HOST__@example.com" }, roles: [{ name: "Super Administrator - All Privileges" }] };
  const r = await run(full({ members: [evil, placeholder] }));
  assert.deepEqual(r.writes, []);
  assert.equal(r.deployed[0].ADMIN_EMAIL, "");
  const given = await run(full(), env({ ADMIN_EMAIL: "@/etc/passwd" }));
  assert.equal(given.deployed[0].ADMIN_EMAIL, "");
  assert.deepEqual(given.writes, []);
});

test("an existing Access application is found by its destinations, in any letter case", async () => {
  const app = { name: "Mine", type: "self_hosted", aud: "f".repeat(64), destinations: [{ type: "public", uri: "Letters.Example.com/admin" }] };
  const r = await run(full({ apps: [app] }), env({ PUBLIC_HOST: "Letters.Example.com" }));
  assert.deepEqual(r.writes, []);
  assert.equal(r.deployed[0].CF_ACCESS_AUD, "f".repeat(64));
});

test("an application of another type is not adopted", async () => {
  const app = { name: "Wide", type: "bookmark", aud: "f".repeat(64), domain: "letters.example.com/admin" };
  const r = await run(full({ apps: [app] }));
  assert.equal(r.writes.filter((w) => w.path.endsWith("/access/apps")).length, 1);
  assert.equal(r.deployed[0].CF_ACCESS_AUD, "d".repeat(64));
});

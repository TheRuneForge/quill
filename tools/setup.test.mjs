// tools/setup.mjs against a mocked Cloudflare API: nothing here reaches the network.
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { ACCESS_APP, BUILD_COMMAND, BUCKET, DEPLOY_COMMAND, KV_TITLE, MAIL_KEY, PRODUCTION_BRANCH, QUEUE, WORKER, createClient, destinationCovers, main } from "./setup.mjs";

const root = join(import.meta.dirname, "..");
const TOKEN = `tok_${"a1B2c3D4".repeat(5)}`;
const ACCOUNT = "a".repeat(32);
const DB = { name: "quill", uuid: "11111111-1111-1111-1111-111111111111" };
const NS = { title: KV_TITLE, id: "b".repeat(32) };
const env = (extra = {}) => ({ CLOUDFLARE_API_TOKEN: TOKEN, PUBLIC_HOST: "letters.example.com", ...extra });

// A fake account. `state` holds what exists; every call is recorded.
function cloudflare(state = {}) {
  const fake = { scripts: [], builds: { previews_enabled: true, production_settings: {}, previews_base_config: {} }, databases: [], namespaces: [], buckets: [], queues: [], secrets: [{ name: MAIL_KEY }], team: null, apps: [], bindings: null, accounts: [{ id: ACCOUNT, name: "x" }], fail: {}, ...state };
  const calls = [];
  const reply = (result, status = 200, errors = []) =>
    new Response(JSON.stringify({ success: status < 400, result, errors }), { status });
  const storage = ({ path, method, init, paged }) => {
    if (path === "/accounts") return reply(paged(fake.accounts));
    if (path.endsWith("/d1/database")) {
      if (method === "POST") {
        const db = { name: JSON.parse(init.body).name, uuid: "22222222-2222-2222-2222-222222222222" };
        fake.databases.push(db);
        return reply(db);
      }
      return reply(paged(fake.databases));
    }
    if (path.endsWith("/storage/kv/namespaces")) {
      if (method === "POST") {
        const ns = { title: JSON.parse(init.body).title, id: "c".repeat(32) };
        fake.namespaces.push(ns);
        return reply(ns);
      }
      return reply(paged(fake.namespaces));
    }
    if (path.endsWith("/r2/buckets")) {
      // The list is cursor-paged and never contains the bucket on its first page.
      if (method === "POST") fake.buckets.push({ name: JSON.parse(init.body).name });
      return reply(method === "POST" ? {} : { buckets: [] });
    }
    if (path.includes("/r2/buckets/")) {
      const found = fake.buckets.some((b) => path.endsWith(`/${b.name}`));
      return found ? reply({ name: BUCKET }) : reply(null, 404, [{ code: 10006, message: "no such bucket" }]);
    }
    if (path.endsWith("/queues")) {
      if (method === "POST") fake.queues.push({ queue_name: JSON.parse(init.body).queue_name });
      return reply(method === "POST" ? {} : paged(fake.queues));
    }
    return null;
  };
  const workers = ({ path, method, init, paged }) => {
    if (path.endsWith(`/workers/scripts/${WORKER}/settings`)) {
      return fake.bindings ? reply({ bindings: fake.bindings }) : reply(null, 404, [{ code: 10007, message: "not found" }]);
    }
    if (path.endsWith("/workers/scripts")) return reply(paged(fake.scripts ?? []));
    if (path.endsWith("/previews")) return reply((fake.previews ?? []).map((p) => ({ ...p, settings: undefined })));
    if (/\/previews\/[^/]+$/.test(path) && method === "GET") {
      const preview = (fake.previews ?? []).find((p) => path.endsWith(`/${p.preview_id}`));
      return preview ? reply(preview) : reply(null, 404, [{ code: 1, message: "not found" }]);
    }
    if (path.includes("/previews/") && method === "PATCH") {
      const preview = (fake.previews ?? []).find((p) => path.endsWith(`/${p.preview_id}`));
      preview.settings = { ...preview.settings, ...JSON.parse(init.body).settings };
      return reply(preview);
    }
    if (path.includes("/builds/workers/")) {
      if (method === "PATCH") {
        const patch = JSON.parse(init.body);
        for (const [section, values] of Object.entries(patch)) fake.builds[section] = { ...fake.builds[section], ...values };
        return reply(fake.builds);
      }
      return reply(fake.builds);
    }
    if (path.endsWith(`/workers/scripts/${WORKER}/secrets`)) {
      if (method === "PUT") {
        fake.secrets.push({ name: JSON.parse(init.body).name });
        return reply({});
      }
      return reply(fake.secrets);
    }
    return null;
  };
  const access = ({ path, method, init, paged }) => {
    if (path.endsWith("/access/organizations")) return fake.team ? reply({ auth_domain: fake.team }) : reply(null, 404);
    if (path.includes("/access/apps/") && path.endsWith("/policies")) return reply(fake.apps.find((a) => path.includes(`/${a.id}/`))?.policies ?? []);
    if (/\/access\/apps\/[^/]+$/.test(path) && method === "PUT") {
      if (fake.failAccessPut) return reply(null, 403, [{ code: 10000, message: "Authentication error" }]);
      const index = fake.apps.findIndex((a) => path.endsWith(`/${a.id}`));
      // The PUT body lists policy ids; the policies of the application stay as they were.
      fake.apps[index] = { ...fake.apps[index], ...JSON.parse(init.body), policies: fake.apps[index].policies };
      return reply(fake.apps[index]);
    }
    if (path.endsWith("/access/apps")) {
      if (method === "POST") {
        const app = { ...JSON.parse(init.body), id: "app1", aud: "audtag1" };
        fake.apps.push(app);
        return reply(app);
      }
      return reply(paged(fake.apps));
    }
    return null;
  };
  const fetchImpl = (url, init = {}) => {
    const method = init.method ?? "GET";
    const path = new URL(url).pathname.replace("/client/v4", "");
    calls.push({ method, path, search: new URL(url).search, body: init.body, auth: init.headers?.Authorization });
    for (const [needle, status] of Object.entries(fake.fail)) if (path.includes(needle)) return reply(null, status, [{ code: 9109, message: "denied" }]);
    const page = Number(new URL(url).searchParams.get("page") ?? 1);
    const paged = (items) => items.slice((page - 1) * 100, page * 100);
    const request = { path, method, init, paged };
    return Promise.resolve(storage(request) ?? workers(request) ?? access(request) ?? reply(null, 404));
  };
  return { fetchImpl, calls, state: fake };
}

async function run(account, environment = env(), argv = []) {
  const before = account.calls.length;
  const out = [];
  const deployed = [];
  const outcome = {};
  try {
    outcome.status = await main({
      argv,
      env: environment,
      fetchImpl: account.fetchImpl,
      deploy: (e) => {
        deployed.push(e);
        return Promise.resolve(0);
      },
      say: (m) => out.push(m),
    });
  } catch (e) {
    outcome.error = e;
  }
  return { out: out.join("\n"), deployed, ...outcome, writes: account.calls.slice(before).filter((c) => c.method !== "GET") };
}

test("creates what is missing, exactly once, and hands the IDs to the deploy", async () => {
  const account = cloudflare();
  const result = await run(account);
  assert.ifError(result.error);
  assert.deepEqual(result.writes.map((w) => `${w.method} ${w.path.replace(ACCOUNT, "A")}`).sort(), [
    "POST /accounts/A/d1/database",
    "POST /accounts/A/queues",
    "POST /accounts/A/r2/buckets",
    "POST /accounts/A/storage/kv/namespaces",
  ]);
  assert.deepEqual(JSON.parse(result.writes.find((w) => w.path.endsWith("/queues")).body), { queue_name: QUEUE });
  assert.deepEqual(JSON.parse(result.writes.find((w) => w.path.endsWith("/r2/buckets")).body), { name: BUCKET });
  assert.equal(result.deployed.length, 1);
  assert.equal(result.deployed[0].D1_DATABASE_ID, "22222222-2222-2222-2222-222222222222");
  assert.equal(result.deployed[0].KV_SESSIONS_ID, "c".repeat(32));
  assert.equal(result.deployed[0].CLOUDFLARE_ACCOUNT_ID, ACCOUNT);
  // A second run finds all of it and creates nothing.
  const again = await run(account);
  assert.deepEqual(again.writes, []);
  assert.equal(again.deployed.length, 1);
});

test("reuses existing resources and creates nothing", async () => {
  const account = cloudflare({ databases: [DB], namespaces: [NS], buckets: [{ name: BUCKET }], queues: [{ queue_name: QUEUE }] });
  const result = await run(account);
  assert.ifError(result.error);
  assert.deepEqual(result.writes, []);
  assert.equal(result.deployed[0].D1_DATABASE_ID, DB.uuid);
  assert.equal(result.deployed[0].KV_SESSIONS_ID, NS.id);
  assert.match(result.out, /exists/);
});

test("looks resources up by exact name, not by similar ones", async () => {
  const account = cloudflare({ databases: [{ name: "quill-old", uuid: DB.uuid }], buckets: [{ name: `${BUCKET}-2` }] });
  const result = await run(account);
  assert.equal(result.writes.filter((w) => w.path.endsWith("/d1/database")).length, 1);
  assert.equal(result.writes.filter((w) => w.path.endsWith("/r2/buckets")).length, 1);
});

test("D1_DATABASE_NAME selects the database to reuse", async () => {
  const account = cloudflare({ databases: [DB, { name: "letters", uuid: "33333333-3333-3333-3333-333333333333" }], namespaces: [NS], buckets: [{ name: BUCKET }], queues: [{ queue_name: QUEUE }] });
  const result = await run(account, env({ D1_DATABASE_NAME: "letters" }));
  assert.equal(result.deployed[0].D1_DATABASE_ID, "33333333-3333-3333-3333-333333333333");
  assert.deepEqual(result.writes, []);
});

test("--check reads only and never deploys", async () => {
  const account = cloudflare({ databases: [DB] });
  const result = await run(account, env(), ["--check"]);
  assert.ifError(result.error);
  assert.deepEqual(result.writes, []);
  assert.deepEqual(result.deployed, []);
  assert.match(result.out, /Would reuse D1 database/);
  assert.match(result.out, /Would create KV namespace/);
  assert.match(result.out, /Would create queue "quill-send-jobs"/);
  assert.match(result.out, /Nothing was changed/);
});

test("a read-only client refuses writes outright", async () => {
  const account = cloudflare();
  const api = createClient({ token: TOKEN, fetchImpl: account.fetchImpl, readOnly: true });
  await assert.rejects(api("POST", ["accounts", ACCOUNT, "queues"], { body: {} }), /Read-only/);
  assert.equal(account.calls.length, 0);
});

test("never prints the token", async () => {
  const account = cloudflare({ fail: { "/queues": 403 } });
  const result = await run(account);
  assert.match(result.error.message, /HTTP 403/);
  assert.ok(!(result.out + result.error.message).includes(TOKEN));
  assert.ok(account.calls.every((c) => c.auth === `Bearer ${TOKEN}`));
});

test("rejects malformed input before any request", async () => {
  for (const bad of [
    { CLOUDFLARE_API_TOKEN: "" },
    { CLOUDFLARE_API_TOKEN: "x y".repeat(4) },
    { PUBLIC_HOST: "https://letters.example.com/" },
    { CLOUDFLARE_ACCOUNT_ID: "xyz" },
    { D1_DATABASE_NAME: "bad name; drop" },
    { D1_DATABASE_ID: "not-a-uuid" },
    { KV_SESSIONS_ID: "nope" },
  ]) {
    const account = cloudflare();
    const result = await run(account, env(bad));
    assert.ok(result.error, JSON.stringify(bad));
    assert.equal(account.calls.length, 0, JSON.stringify(bad));
  }
});

test("refuses API paths outside the account", async () => {
  const api = createClient({ token: TOKEN, fetchImpl: () => Promise.reject(new Error("must not be called")) });
  await assert.rejects(api("GET", ["zones"]), /Refusing/);
  await assert.rejects(api("GET", ["accounts", ACCOUNT, "..", "zones"]), /Refusing/);
  await assert.rejects(api("GET", ["accounts", "a/b"]), /Refusing/);
});

test("an API error stops the run before anything is deployed", async () => {
  const account = cloudflare({ fail: { "/d1/database": 500 } });
  const result = await run(account);
  assert.match(result.error.message, /HTTP 500: denied \[code: 9109\]/);
  assert.deepEqual(result.deployed, []);
  assert.deepEqual(result.writes, []);
});

test("does not guess between several accounts", async () => {
  const account = cloudflare({ accounts: [{ id: ACCOUNT }, { id: "d".repeat(32) }] });
  const result = await run(account);
  assert.match(result.error.message, /Could not identify/);
  assert.deepEqual(result.writes, []);
  const chosen = await run(cloudflare({ accounts: [{ id: ACCOUNT }, { id: "d".repeat(32) }] }), env({ CLOUDFLARE_ACCOUNT_ID: "d".repeat(32) }));
  assert.equal(chosen.deployed[0].CLOUDFLARE_ACCOUNT_ID, "d".repeat(32));
});

test("never creates a database when the deployed Worker already uses another", async () => {
  const account = cloudflare({ bindings: [{ name: "DB", type: "d1", id: "44444444-4444-4444-4444-444444444444" }, { name: "SESSIONS", type: "kv_namespace", namespace_id: NS.id }], namespaces: [NS] });
  const result = await run(account);
  assert.match(result.error.message, /Nothing was created/);
  assert.deepEqual(result.writes, []);
  assert.deepEqual(result.deployed, []);
});

test("refuses a database that differs from the Worker's current one", async () => {
  const account = cloudflare({ databases: [DB], namespaces: [NS], bindings: [{ name: "DB", id: "44444444-4444-4444-4444-444444444444" }] });
  const result = await run(account);
  assert.match(result.error.message, /different D1 database/);
  assert.deepEqual(result.writes, []);
});

test("pins reuse an installation whose resources have other names", async () => {
  const other = { name: "prod-letters", uuid: "55555555-5555-5555-5555-555555555555" };
  const ns = { title: "prod-sessions", id: "e".repeat(32) };
  const account = cloudflare({
    databases: [other], namespaces: [ns], buckets: [{ name: BUCKET }], queues: [{ queue_name: QUEUE }],
    bindings: [{ name: "DB", id: other.uuid }, { name: "SESSIONS", namespace_id: ns.id }],
  });
  const result = await run(account, env({ D1_DATABASE_ID: other.uuid, KV_SESSIONS_ID: ns.id }));
  assert.ifError(result.error);
  assert.deepEqual(result.writes, []);
  assert.equal(result.deployed[0].D1_DATABASE_NAME, "prod-letters");
  const missing = await run(cloudflare(), env({ D1_DATABASE_ID: other.uuid }));
  assert.match(missing.error.message, /does not match/);
  assert.deepEqual(missing.writes, []);
});

test("another branch is built as a dry run and changes nothing", async () => {
  for (const branch of ["feature", "gh-readonly-queue/main/pr-5-abc"]) {
    const account = cloudflare();
    const args = [];
    const out = [];
    const status = await main({
      argv: [],
      env: env({ WORKERS_CI_BRANCH: branch }),
      fetchImpl: account.fetchImpl,
      deploy: (e, extra) => {
      args.push(extra);
      return Promise.resolve(0);
    },
      say: (m) => out.push(m),
    });
    assert.equal(status, 0);
    assert.deepEqual(args, [["--dry-run"]]);
    assert.ok(account.calls.every((c) => c.method === "GET"), "only reads");
    assert.match(out.join("\n"), /dry run only/);
  }
  // The code of a preview build never gets the token, and a failing lookup does not fail it.
  const failing = cloudflare({ fail: { "/d1/": 500 } });
  const seen = [];
  const out = [];
  const status = await main({
    argv: [],
    env: env({ WORKERS_CI_BRANCH: "feature" }),
    fetchImpl: failing.fetchImpl,
    deploy: (e) => {
      seen.push(e);
      return Promise.resolve(0);
    },
    say: (m) => out.push(m),
  });
  assert.equal(status, 0);
  assert.equal(seen[0].CLOUDFLARE_API_TOKEN, "");
  assert.match(out.join("\n"), /lookup skipped/);
  const prod = await run(cloudflare(), env({ WORKERS_CI_BRANCH: "main" }));
  assert.equal(prod.deployed.length, 1);
});

test("a dry run on a branch passes the failure of the build on", async () => {
  const status = await main({
    argv: [],
    env: env({ WORKERS_CI_BRANCH: "feature" }),
    fetchImpl: cloudflare().fetchImpl,
    deploy: () => Promise.resolve(1),
    say: () => undefined,
  });
  assert.equal(status, 1);
});

test("the fixed names match wrangler.jsonc and nothing else is hard-coded there", () => {
  const text = readFileSync(join(root, "wrangler.jsonc"), "utf8");
  // Comments sit on lines of their own, so dropping those lines leaves plain JSON.
  const config = JSON.parse(text.split("\n").filter((line) => !line.trim().startsWith("//")).join("\n"));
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
  const result = await run(account, env({ CLOUDFLARE_ACCOUNT_ID: ACCOUNT }));
  assert.ifError(result.error);
  assert.deepEqual(result.writes, []);
  assert.equal(result.deployed[0].CLOUDFLARE_ACCOUNT_ID, ACCOUNT);
  assert.equal(result.deployed[0].D1_DATABASE_ID, DB.uuid);
  assert.equal(result.deployed[0].KV_SESSIONS_ID, NS.id);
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
      const result = await run(account, env({ [name]: bad }));
      assert.match(result.error?.message ?? "", new RegExp(name), JSON.stringify([name, bad]));
      assert.equal(account.calls.length, 0);
    }
  }
});

test("creates the Access application for the setup wizard and hands its values to the deploy", async () => {
  const account = cloudflare({ team: "team.cloudflareaccess.com" });
  const result = await run(account, env({ ADMIN_EMAIL: "Admin@Example.com" }));
  assert.ifError(result.error);
  const post = result.writes.find((w) => w.path.endsWith("/access/apps"));
  const app = JSON.parse(post.body);
  assert.equal(app.name, ACCESS_APP);
  assert.deepEqual(app.policies[0].include, [{ email: { email: "admin@example.com" } }]);
  assert.ok(app.destinations.some((d) => d.uri === "letters.example.com/admin"), "the administrator sign-in is behind Access too");
  assert.ok(app.destinations.every((d) => d.uri.startsWith("letters.example.com/")));
  assert.equal(result.deployed[0].ACCESS_AUD, "audtag1");
  assert.equal(result.deployed[0].ACCESS_TEAM_DOMAIN, "team.cloudflareaccess.com");
  // A second run reuses the application.
  const again = await run(account, env({ ADMIN_EMAIL: "admin@example.com" }));
  assert.equal(again.writes.length, 0);
  assert.equal(again.deployed[0].ACCESS_AUD, "audtag1");
});

test("without Access or an e-mail address the wizard stays off and the deploy goes on", async () => {
  const none = await run(cloudflare());
  assert.equal(none.status, 0);
  assert.ok(!none.deployed[0].ACCESS_AUD);
  assert.match(none.out, /Access: skipped|stays off/);
  const noEmail = await run(cloudflare({ team: "team.cloudflareaccess.com" }));
  assert.equal(noEmail.writes.some((w) => w.path.endsWith("/access/apps")), false);
  assert.match(noEmail.out, /ADMIN_EMAIL/);
  assert.equal(noEmail.status, 0);
});

test("creates MAIL_CRED_KEY once after the deploy and never replaces it", async () => {
  const account = cloudflare({ secrets: [] });
  const result = await run(account);
  const put = result.writes.find((w) => w.method === "PUT");
  const body = JSON.parse(put.body);
  assert.equal(body.name, MAIL_KEY);
  assert.equal(body.type, "secret_text");
  assert.equal(Buffer.from(body.text, "base64").length, 32);
  assert.doesNotMatch(result.out, new RegExp(body.text.replace(/[+/=]/g, ".")));
  const again = await run(account);
  assert.equal(again.writes.some((w) => w.method === "PUT"), false);
});

test("--check creates no Access application and no secret", async () => {
  const account = cloudflare({ team: "team.cloudflareaccess.com", secrets: [] });
  const result = await run(account, env({ ADMIN_EMAIL: "admin@example.com" }), ["--check"]);
  assert.deepEqual(result.writes, []);
  assert.match(result.out, /Would create Access application/);
  assert.match(result.out, /Would create secret MAIL_CRED_KEY/);
});

test("an existing Access application with a broader policy is not trusted", async () => {
  const account = cloudflare({
    team: "team.cloudflareaccess.com",
    apps: [{ name: ACCESS_APP, id: "app9", aud: "audtag9", policies: [{ decision: "allow", include: [{ everyone: {} }] }] }],
  });
  const result = await run(account, env({ ADMIN_EMAIL: "admin@example.com" }));
  assert.equal(result.status, 0);
  assert.ok(!result.deployed[0].ACCESS_AUD);
  assert.match(result.out, /not an allowlist/);
});

test("a build that cannot reach Access keeps the Access variables the Worker already has", async () => {
  const account = cloudflare({
    bindings: [
      { name: "ACCESS_TEAM_DOMAIN", type: "plain_text", text: "team.cloudflareaccess.com" },
      { name: "ACCESS_AUD", type: "plain_text", text: "audtag1" },
    ],
  });
  const result = await run(account, env({ ADMIN_EMAIL: "admin@example.com" }));
  assert.equal(result.status, 0);
  assert.equal(result.deployed[0].ACCESS_AUD, "audtag1");
  assert.equal(result.deployed[0].ACCESS_TEAM_DOMAIN, "team.cloudflareaccess.com");
});

const TAG = "d".repeat(32);

test("keeps the Workers Builds commands in line, changing only what differs", async () => {
  const account = cloudflare({
    scripts: [{ id: WORKER, tag: TAG }],
    builds: {
      previews_enabled: true,
      production_settings: { build_command: BUILD_COMMAND, deploy_command: "npx wrangler deploy" },
      previews_base_config: { build_command: "npm run build", deploy_command: "npx wrangler preview" },
    },
  });
  const result = await run(account);
  const patch = result.writes.find((w) => w.method === "PATCH");
  assert.deepEqual(JSON.parse(patch.body), {
    production_settings: { deploy_command: DEPLOY_COMMAND },
    previews_base_config: { build_command: BUILD_COMMAND, deploy_command: DEPLOY_COMMAND },
  });
  assert.match(patch.path, new RegExp(`/builds/workers/${TAG}$`));
  assert.doesNotMatch(patch.body, /previews_enabled/);
  const again = await run(account);
  assert.equal(again.writes.some((w) => w.method === "PATCH"), false);
  assert.match(again.out, /as expected/);
});

test("says so when previews are off, and a missing permission never stops the deploy", async () => {
  const off = await run(cloudflare({ scripts: [{ id: WORKER, tag: TAG }], builds: { previews_enabled: false, production_settings: { build_command: BUILD_COMMAND, deploy_command: DEPLOY_COMMAND }, previews_base_config: { build_command: BUILD_COMMAND, deploy_command: DEPLOY_COMMAND } } }));
  assert.match(off.out, /Preview builds are off/);
  const denied = await run(cloudflare({ scripts: [{ id: WORKER, tag: TAG }], fail: { "/builds/": 403 } }));
  assert.equal(denied.status, 0);
  assert.match(denied.out, /Workers Builds Configuration: Edit/);
  const check = await run(cloudflare({ scripts: [{ id: WORKER, tag: TAG }] }), env(), ["--check"]);
  assert.equal(check.writes.length, 0);
  assert.match(check.out, /Would update build commands/);
});

test("a deliberate Access refusal is not undone by the variables the Worker already has", async () => {
  const account = cloudflare({
    team: "team.cloudflareaccess.com",
    apps: [{ name: ACCESS_APP, id: "app9", aud: "audtag9", policies: [{ decision: "allow", include: [{ everyone: {} }] }] }],
    bindings: [
      { name: "ACCESS_TEAM_DOMAIN", type: "plain_text", text: "team.cloudflareaccess.com" },
      { name: "ACCESS_AUD", type: "plain_text", text: "oldaud" },
    ],
  });
  const result = await run(account, env({ ADMIN_EMAIL: "admin@example.com" }));
  assert.ok(!result.deployed[0].ACCESS_AUD);
});

test("existing previews are brought in line too", async () => {
  const account = cloudflare({
    scripts: [{ id: WORKER, tag: TAG }],
    previews: [{ preview_id: "pv1", settings: { build_command: "npm run build", deploy_command: "npx wrangler preview" } }],
    builds: { previews_enabled: true, production_settings: { build_command: BUILD_COMMAND, deploy_command: DEPLOY_COMMAND }, previews_base_config: { build_command: BUILD_COMMAND, deploy_command: DEPLOY_COMMAND } },
  });
  const result = await run(account);
  const patch = result.writes.find((w) => w.path.endsWith("/previews/pv1"));
  assert.deepEqual(JSON.parse(patch.body), { settings: { build_command: BUILD_COMMAND, deploy_command: DEPLOY_COMMAND } });
  // A changed base is sent with patch_existing_previews.
  const base = cloudflare({ scripts: [{ id: WORKER, tag: TAG }] });
  const changed = await run(base);
  assert.match(base.calls.find((c) => c.method === "PATCH").search, /patch_existing_previews=true/);
  assert.equal(changed.status, 0);
});

test("an Access application whose destinations cover the wizard paths by host or wildcard is reused", async () => {
  const policies = [{ id: "pol1", decision: "allow", include: [{ email: { email: "admin@example.com" } }] }];
  for (const uri of ["letters.example.com", "letters.example.com/*"]) {
    const app = { name: ACCESS_APP, id: "app3", aud: "audtag3", policies, destinations: [{ type: "public", uri }] };
    const result = await run(cloudflare({ team: "team.cloudflareaccess.com", apps: [app] }), env({ ADMIN_EMAIL: "admin@example.com" }));
    assert.equal(result.deployed[0].ACCESS_AUD, "audtag3", uri);
  }
});

test("an Access application whose policies have no ids is not extended and the wizard stays off", async () => {
  const policies = [{ decision: "allow", include: [{ email: { email: "admin@example.com" } }] }];
  const partial = { name: ACCESS_APP, id: "app4", aud: "audtag4", policies, destinations: [{ type: "public", uri: "letters.example.com/setup*" }] };
  const result = await run(cloudflare({ team: "team.cloudflareaccess.com", apps: [partial] }), env({ ADMIN_EMAIL: "admin@example.com" }));
  assert.match(result.out, /have no ids, so the missing paths are not added/);
  assert.ok(!result.deployed[0].ACCESS_AUD);
  assert.ok(!result.writes.some((w) => w.path.includes("/access/apps/")));
});

test("destinationCovers matches by address, host or wildcard and nothing else", () => {
  const host = "letters.example.com";
  const uri = "letters.example.com/api/setup/*";
  const cases = [
    ["letters.example.com/api/setup/*", true],
    ["Letters.Example.com", true],
    ["letters.example.com/", true],
    ["letters.example.com/*", true],
    ["letters.example.com/api/*", true],
    ["*.example.com/*", true],
    ["letters.*.com/api/*", true],
    ["letters.example.com/api/setup/*x", false],
    ["letters.example.com/api/setup/*/*", false],
    ["*letters.example.com/api/setup/*", true],
    ["letters*letters.example.com/*", false],
    ["letters.example.com/setup*", false],
    ["old.example.com/*", false],
    ["*", false],
    ["", false],
  ];
  for (const [destination, expected] of cases) assert.equal(destinationCovers(destination, uri, host), expected, destination);
  assert.equal(destinationCovers("anything", uri, ""), false);
});

test("a preview whose settings cannot be read is reported and does not stop the others", async () => {
  const account = cloudflare({
    scripts: [{ id: WORKER, tag: TAG }],
    previews: [{ preview_id: "gone" }, { preview_id: "pv2", settings: { build_command: "npm run build", deploy_command: "npx wrangler preview" } }],
    builds: { previews_enabled: true, production_settings: { build_command: BUILD_COMMAND, deploy_command: DEPLOY_COMMAND }, previews_base_config: { build_command: BUILD_COMMAND, deploy_command: DEPLOY_COMMAND } },
  });
  const result = await run(account);
  assert.match(result.out, /could not read the build commands of preview gone/);
  assert.ok(result.writes.find((w) => w.path.endsWith("/previews/pv2")));
});

test("an existing Access application gets the missing paths added and is then reused", async () => {
  const policies = [{ id: "pol1", decision: "allow", include: [{ email: { email: "admin@example.com" } }] }];
  const old = { name: ACCESS_APP, id: "app2", aud: "audtag2", policies, destinations: [{ type: "public", uri: "letters.example.com/setup" }], allowed_idps: ["idp1"], auto_redirect_to_identity: true };
  const account = cloudflare({ team: "team.cloudflareaccess.com", apps: [old] });
  const result = await run(account, env({ ADMIN_EMAIL: "admin@example.com" }));
  assert.equal(result.deployed[0].ACCESS_AUD, "audtag2");
  const put = result.writes.find((w) => w.method === "PUT" && w.path.endsWith("/access/apps/app2"));
  const uris = JSON.parse(put.body).destinations.map((d) => d.uri);
  assert.ok(uris.includes("letters.example.com/admin") && uris.includes("letters.example.com/setup"));
  assert.equal(uris.length, new Set(uris).size);
  assert.ok(!("aud" in JSON.parse(put.body)) && !("id" in JSON.parse(put.body)));
  assert.deepEqual(JSON.parse(put.body).policies, ["pol1"]);
  assert.deepEqual(JSON.parse(put.body).allowed_idps, ["idp1"]);
  assert.equal(JSON.parse(put.body).auto_redirect_to_identity, true);
  assert.match(result.out, /Added letters\.example\.com\/admin/);
  // The next run finds every path covered: no write, same application.
  const again = await run(account, env({ ADMIN_EMAIL: "admin@example.com" }));
  assert.equal(again.deployed[0].ACCESS_AUD, "audtag2");
  assert.ok(!again.writes.some((w) => w.path.includes("/access/apps/")));
});

test("when the Access application cannot be extended the Worker keeps the Access variables it already has", async () => {
  const policies = [{ id: "pol1", decision: "allow", include: [{ email: { email: "admin@example.com" } }] }];
  const old = { name: ACCESS_APP, id: "app7", aud: "audtag7", policies, destinations: [{ type: "public", uri: "letters.example.com/setup" }] };
  const kept = [
    { name: "ACCESS_TEAM_DOMAIN", type: "plain_text", text: "team.cloudflareaccess.com" },
    { name: "ACCESS_AUD", type: "plain_text", text: "keptaud7" },
  ];
  const account = cloudflare({ team: "team.cloudflareaccess.com", apps: [old], failAccessPut: true, bindings: kept });
  const result = await run(account, env({ ADMIN_EMAIL: "admin@example.com" }));
  assert.ifError(result.error);
  assert.equal(result.deployed.length, 1);
  assert.equal(result.deployed[0].ACCESS_AUD, "keptaud7");
  assert.ok(result.writes.some((w) => w.method === "PUT" && /\/access\/apps\/app[67]$/.test(w.path)), "the extension must have been attempted");
  assert.match(result.out, /Access: skipped/);
  assert.deepEqual(account.state.apps[0].destinations, old.destinations);
});

test("an Access application with a wider policy is never changed", async () => {
  const wide = { name: ACCESS_APP, id: "app3", aud: "audtag3", policies: [{ decision: "allow", include: [{ everyone: {} }] }], destinations: [] };
  const result = await run(cloudflare({ team: "team.cloudflareaccess.com", apps: [wide] }), env({ ADMIN_EMAIL: "admin@example.com" }));
  assert.ok(!result.deployed[0].ACCESS_AUD);
  assert.ok(!result.writes.some((w) => w.path.includes("/access/apps/")));
});

test("only the paths a destination does not already cover are added", async () => {
  const policies = [{ id: "pol1", decision: "allow", include: [{ email: { email: "admin@example.com" } }] }];
  const old = { name: ACCESS_APP, id: "app5", aud: "audtag5", policies, destinations: [{ type: "public", uri: "letters.example.com/api/*" }] };
  const result = await run(cloudflare({ team: "team.cloudflareaccess.com", apps: [old] }), env({ ADMIN_EMAIL: "admin@example.com" }));
  const put = result.writes.find((w) => w.method === "PUT" && w.path.endsWith("/access/apps/app5"));
  const uris = JSON.parse(put.body).destinations.map((d) => d.uri);
  assert.deepEqual(uris, [
    "letters.example.com/api/*",
    "letters.example.com/admin",
    "letters.example.com/admin/*",
    "letters.example.com/setup",
    "letters.example.com/setup.html",
    "letters.example.com/setup.js",
  ]);
  assert.equal(result.deployed[0].ACCESS_AUD, "audtag5");
});

test("when the Access application cannot be extended the deploy goes on with the wizard off", async () => {
  const policies = [{ id: "pol1", decision: "allow", include: [{ email: { email: "admin@example.com" } }] }];
  const old = { name: ACCESS_APP, id: "app6", aud: "audtag6", policies, destinations: [{ type: "public", uri: "letters.example.com/setup" }] };
  const account = cloudflare({ team: "team.cloudflareaccess.com", apps: [old], failAccessPut: true });
  const result = await run(account, env({ ADMIN_EMAIL: "admin@example.com" }));
  assert.ifError(result.error);
  assert.equal(result.deployed.length, 1);
  assert.ok(!result.deployed[0].ACCESS_AUD);
  assert.ok(result.writes.some((w) => w.method === "PUT" && /\/access\/apps\/app[67]$/.test(w.path)), "the extension must have been attempted");
  assert.match(result.out, /Access: skipped/);
  assert.deepEqual(account.state.apps[0].destinations, old.destinations);
});

test("the root package only installs the app's packages on a branch other than main", () => {
  const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
  assert.equal(pkg.private, true);
  assert.deepEqual(Object.keys(pkg.scripts), ["postinstall"]);
  assert.ok(pkg.scripts.postinstall.includes(`WORKERS_CI_BRANCH!==${JSON.stringify(PRODUCTION_BRANCH).replace(/"/g, "'")}`), "the branch must be the production branch of setup.mjs");
  assert.match(pkg.scripts.postinstall, /'ci','--ignore-scripts','--prefix','app'/);
});

// Deploy command of Cloudflare Workers Builds (also usable from your computer).
//
//   node tools/setup.mjs            find or create the Cloudflare resources, then
//                                   render, migrate and deploy (tools/deploy.sh)
//   node tools/setup.mjs --check    only look: reports what would be reused or
//                                   created, and makes no change
//
// Every resource is looked up by name and reused. Only what does not exist is
// created; nothing is ever deleted, renamed, emptied or recreated. The IDs that
// are found go to tools/deploy.sh as D1_DATABASE_ID and KV_SESSIONS_ID, so
// tools/render.mjs fills them into the temporary copy that is migrated and
// deployed. Secrets are not handled here, and no token or value is printed.
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const WORKER = "quill";
// Fixed names, the same as in wrangler.jsonc. They are conventions of this
// app, not account-specific values: the script reuses them when they exist and
// creates them when they do not.
export const BUCKET = "quill-attachments";
export const QUEUE = "quill-send-jobs";
// The title `wrangler kv namespace create SESSIONS` gives (<worker>-<binding>).
export const KV_TITLE = "quill-SESSIONS";
export const DEFAULT_DATABASE = "quill";
export const PRODUCTION_BRANCH = "main";
// The Cloudflare Access application that protects the setup wizard and /admin.
export const ACCESS_APP = "quill-setup";
// Skickas inte tillbaka när Access-applikationen uppdateras.
const REPLACED_ACCESS_FIELDS = new Set(["id", "aud", "created_at", "updated_at", "uid", "policies", "domain", "self_hosted_domains"]);
export const MAIL_KEY = "MAIL_CRED_KEY";
const EMAIL = /^[^\s@"\\]+@[^\s@"\\]+\.[^\s@"\\]+$/;
const TEAM_DOMAIN = /^[a-z0-9][a-z0-9-]*\.cloudflareaccess\.com$/i;
// The Workers Builds commands (Settings -> Builds); the docs must show these.
export const BUILD_COMMAND = "npm ci --ignore-scripts --prefix app && npm test --prefix app";
export const DEPLOY_COMMAND = "node tools/setup.mjs";

const API = "https://api.cloudflare.com/client/v4";
const HEX32 = /^[0-9a-f]{32}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const HOST = /^(?=.{1,253}$)([a-z0-9]([a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,}$/i;
const SEGMENT = /^[A-Za-z0-9_-]+$/;

export class SetupError extends Error {}
const fail = (message) => {
  throw new SetupError(message);
};

// The only way to reach the Cloudflare API. The host is fixed and the path is
// given as segments under /accounts, each of which is checked and encoded, so
// no value can change where a request goes. A read-only client refuses
// everything but GET.
export function createClient({ token, fetchImpl = fetch, readOnly = false }) {
  return async function api(method, segments, { query = {}, body } = {}) {
    if (segments[0] !== "accounts" || !segments.every((segment) => SEGMENT.test(segment))) {
      fail(`Refusing to call /${segments.join("/")}`);
    }
    if (readOnly && method !== "GET") fail(`Read-only run: refusing ${method} /${segments.join("/")}`);
    const search = new URLSearchParams(query).toString();
    const path = segments.map(encodeURIComponent).join("/");
    const suffix = search ? "?" + search : "";
    const target = new URL(`${API}/${path}${suffix}`);
    if (target.origin !== new URL(API).origin || !target.pathname.startsWith("/client/v4/accounts")) {
      fail("Refusing to call a URL outside the Cloudflare API.");
    }
    const response = await fetchImpl(target, {
      method,
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const json = await response.json().catch(() => ({}));
    if (!response.ok || json.success === false) {
      const detail = (json.errors ?? []).map((e) => `${e.message} [code: ${e.code}]`).join("; ");
      const reason = detail ? ": " + detail : "";
      fail(`${method} /${segments.join("/")} -> HTTP ${response.status}${reason}`);
    }
    return json.result;
  };
}

// Lists every page of a collection, so an existing resource is never missed.
async function listAll(api, segments, query = {}, pick = (result) => result, page = 1) {
  const chunk = pick(await api("GET", segments, { query: { ...query, per_page: "100", page: String(page) } })) ?? [];
  if (chunk.length < 100 || page >= 100) return chunk;
  const rest = await listAll(api, segments, query, pick, page + 1);
  // An endpoint that ignores `page` would return the same items again.
  return JSON.stringify(rest[0]) === JSON.stringify(chunk[0]) ? chunk : [...chunk, ...rest];
}

const clean = (env, name) => (env[name] ?? "").trim();

// Checks every input before anything is sent.
// The values that tools/render.mjs writes into wrangler.jsonc, trimmed. A
// quote, backslash, newline or other control character would break the JSON
// (or end a string early), so such a value is rejected rather than rendered.
export function renderedValues(env) {
  const config = readFileSync(resolve(fileURLToPath(import.meta.url), "../../wrangler.jsonc"), "utf8");
  const values = new Map();
  for (const [, name] of config.matchAll(/__([A-Z][A-Z0-9_]*)__/g)) {
    const value = clean(env, name);
    if (/[\p{Cc}"\\]/u.test(value)) fail(`${name} must not contain quotes, backslashes, line breaks or control characters.`);
    values.set(name, value);
  }
  return Object.fromEntries(values);
}

export function readSettings(env) {
  const token = clean(env, "CLOUDFLARE_API_TOKEN");
  if (!token) fail("CLOUDFLARE_API_TOKEN is missing. Workers Builds provides it as the Build token.");
  if (!/^[A-Za-z0-9_-]{20,}$/.test(token)) fail("CLOUDFLARE_API_TOKEN looks malformed.");
  const host = clean(env, "PUBLIC_HOST");
  // Without a domain the Worker is served on workers.dev until one is set.
  if (host && !HOST.test(host)) fail("PUBLIC_HOST must be a plain hostname such as letters.example.com, or empty.");
  const account = clean(env, "CLOUDFLARE_ACCOUNT_ID");
  if (account && !HEX32.test(account)) fail("CLOUDFLARE_ACCOUNT_ID must be 32 hex characters.");
  const dbName = clean(env, "D1_DATABASE_NAME") || DEFAULT_DATABASE;
  if (!/^[a-z0-9][a-z0-9_-]{0,62}$/i.test(dbName)) fail("D1_DATABASE_NAME may only contain letters, digits, _ and -.");
  // Optional pins for an installation whose resources have other names.
  const dbId = clean(env, "D1_DATABASE_ID");
  if (dbId && !UUID.test(dbId)) fail("D1_DATABASE_ID must be a UUID.");
  const kvId = clean(env, "KV_SESSIONS_ID");
  if (kvId && !HEX32.test(kvId)) fail("KV_SESSIONS_ID must be 32 hex characters.");
  const branch = clean(env, "WORKERS_CI_BRANCH");
  return { branch, token, account, dbName, dbId, kvId, values: renderedValues(env), accessEmails: accessEmails(env) };
}

async function holdsWorker(api, candidate) {
  try {
    const scripts = await api("GET", ["accounts", candidate.id, "workers", "scripts"]);
    return scripts.some((script) => script.id === WORKER);
  } catch {
    return false; // A scoped token may not be allowed to list an unrelated account.
  }
}

async function findAccount(api, wanted) {
  const accounts = await listAll(api, ["accounts"]);
  if (wanted) {
    const known = accounts.find((a) => a.id === wanted);
    return known ? known.id : fail("The token cannot see the account in CLOUDFLARE_ACCOUNT_ID.");
  }
  if (accounts.length === 1) return accounts[0].id;
  // Several accounts: pick the one that already holds this Worker.
  const holds = await Promise.all(accounts.map((candidate) => holdsWorker(api, candidate)));
  const matches = accounts.filter((_, index) => holds[index]);
  return matches.length === 1 ? matches[0].id : fail(`Could not identify the Cloudflare account for Worker "${WORKER}". Set CLOUDFLARE_ACCOUNT_ID.`);
}

// IDs the deployed Worker is bound to now; empty when it was never deployed.
async function currentBindings(api, account) {
  try {
    const settings = await api("GET", ["accounts", account, "workers", "scripts", WORKER, "settings"]);
    const bindings = settings?.bindings ?? [];
    return {
      d1: bindings.find((b) => b.name === "DB")?.id,
      kv: bindings.find((b) => b.name === "SESSIONS")?.namespace_id,
    };
  } catch (error) {
    if (/HTTP 404/.test(error.message)) return {};
    throw error;
  }
}

// Asks for the exact bucket: the bucket list is cursor-paged, so a name filter
// could leave the bucket on a later page. Only "not found" means missing.
async function bucketExists(api, account) {
  try {
    await api("GET", ["accounts", account, "r2", "buckets", BUCKET]);
    return true;
  } catch (error) {
    if (/HTTP 404|\[code: 10006\]/.test(error.message)) return false;
    throw error;
  }
}

// What exists now, found by name (or by pinned ID). Reads only.
async function lookUp(api, account, settings) {
  const databases = await listAll(api, ["accounts", account, "d1", "database"]);
  const database = settings.dbId
    ? databases.find((d) => d.uuid === settings.dbId)
    : databases.find((d) => d.name === settings.dbName);
  if (settings.dbId && !database) fail("D1_DATABASE_ID does not match any database in the account.");

  const namespaces = await listAll(api, ["accounts", account, "storage", "kv", "namespaces"]);
  const kv = settings.kvId
    ? namespaces.find((n) => n.id === settings.kvId)
    : namespaces.find((n) => n.title === KV_TITLE);
  if (settings.kvId && !kv) fail("KV_SESSIONS_ID does not match any namespace in the account.");

  const hasBucket = await bucketExists(api, account);
  const queues = await listAll(api, ["accounts", account, "queues"]);
  const hasQueue = queues.some((q) => q.queue_name === QUEUE);
  return { database, kv, hasBucket, hasQueue };
}

// The deployed Worker keeps its data: never point it at a different database
// or namespace than the one it already uses.
function checkBindings(bound, found, settings) {
  if (bound.d1 && !found.database) {
    fail(`The Worker uses a D1 database (${bound.d1}) that was not found under the name "${settings.dbName}". Set D1_DATABASE_NAME, or pin it with D1_DATABASE_ID. Nothing was created.`);
  }
  if (bound.d1 && bound.d1 !== found.database.uuid) {
    fail("The Worker is bound to a different D1 database than the one found. Nothing was changed.");
  }
  if (bound.kv && !found.kv) {
    fail(`The Worker uses a KV namespace (${bound.kv}) that was not found under the title "${KV_TITLE}". Pin it with KV_SESSIONS_ID. Nothing was created.`);
  }
  if (bound.kv && bound.kv !== found.kv.id) {
    fail("The Worker is bound to a different KV namespace than the one found. Nothing was changed.");
  }
}

// Creates only what is missing, each at most once.
async function createMissing(api, account, found, settings, say) {
  let { database, kv } = found;
  if (database) say("D1 database exists (reused)");
  else {
    database = await api("POST", ["accounts", account, "d1", "database"], { body: { name: settings.dbName } });
    say("Created D1 database");
  }
  if (kv) say("KV namespace exists (reused)");
  else {
    kv = await api("POST", ["accounts", account, "storage", "kv", "namespaces"], { body: { title: KV_TITLE } });
    say("Created KV namespace");
  }
  if (found.hasBucket) say(`R2 bucket "${BUCKET}" exists`);
  else {
    await api("POST", ["accounts", account, "r2", "buckets"], { body: { name: BUCKET } });
    say(`Created R2 bucket "${BUCKET}"`);
  }
  if (found.hasQueue) say(`Queue "${QUEUE}" exists`);
  else {
    await api("POST", ["accounts", account, "queues"], { body: { queue_name: QUEUE } });
    say(`Created queue "${QUEUE}"`);
  }
  if (!UUID.test(database?.uuid ?? "") || !HEX32.test(kv?.id ?? "")) fail("Cloudflare returned an unexpected resource ID.");
  return { database, kv };
}

function report(found, settings, say) {
  const verb = (exists) => (exists ? "reuse" : "create");
  say(`Would ${verb(found.database)} D1 database`);
  say(`Would ${verb(found.kv)} KV namespace`);
  say(`Would ${verb(found.hasBucket)} R2 bucket "${BUCKET}"`);
  say(`Would ${verb(found.hasQueue)} queue "${QUEUE}"`);
  say("Nothing was changed.");
}

// Looks everything up and decides what to create. Writes happen only when
// `create` is true; the plan itself never changes anything.
export async function resolveResources(api, settings, { create, say }) {
  const account = await findAccount(api, settings.account);
  say("Token works.");
  const found = await lookUp(api, account, settings);
  checkBindings(await currentBindings(api, account), found, settings);
  if (!create) {
    report(found, settings, say);
    return { account, database: found.database, kv: found.kv };
  }
  return { account, ...(await createMissing(api, account, found, settings, say)) };
}

// Who may open the wizard and /admin: ADMIN_EMAIL (comma separated), the same list the Worker uses.
export function accessEmails(env) {
  const raw = clean(env, "ADMIN_EMAIL");
  const emails = raw.split(",").map((email) => email.trim().toLowerCase()).filter(Boolean);
  return emails.filter((email) => EMAIL.test(email));
}

// The paths that Access has to protect: the wizard and the administrator sign-in.
export const wizardDestinations = (host) => [`${host}/admin`, `${host}/admin/*`, `${host}/setup`, `${host}/setup.html`, `${host}/setup.js`, `${host}/api/setup/*`].map((uri) => uri.toLowerCase());

// Finds or creates the Access application that guards /setup, and returns the
// two values the Worker needs to check Access tokens. Failing here never stops a
// deploy: without the values the wizard simply stays switched off.
export async function ensureAccess(api, account, settings, { create, say }) {
  if (settings.values.ACCESS_AUD && settings.values.ACCESS_TEAM_DOMAIN) {
    say("Access settings were given as build variables (used as they are)");
    return null;
  }
  if (!settings.values.PUBLIC_HOST) {
    say("Access: needs PUBLIC_HOST, so the Access sign-in to /admin stays off");
    return null;
  }
  try {
    const org = await api("GET", ["accounts", account, "access", "organizations"]);
    const team = String(org?.auth_domain ?? "");
    if (!TEAM_DOMAIN.test(team)) {
      say("Access: Zero Trust has no team domain yet, so the Access sign-in to /admin stays off");
      return null;
    }
    const apps = await listAll(api, ["accounts", account, "access", "apps"]);
    let app = apps.find((candidate) => candidate.name === ACCESS_APP);
    if (app) {
      // Whoever the existing application admits can claim the first administrator, so
      // it is used only when its policies are an allowlist of the expected addresses.
      const policies = await listAll(api, ["accounts", account, "access", "apps", app.id, "policies"]);
      const allowed = new Set(settings.accessEmails);
      const safe =
        allowed.size > 0 &&
        policies.length > 0 &&
        policies.every(
          (policy) =>
            policy.decision === "allow" &&
            (policy.include ?? []).length > 0 &&
            (policy.include ?? []).every((rule) => allowed.has(String(rule?.email?.email ?? "").toLowerCase())) &&
            (policy.exclude ?? []).length === 0 &&
            (policy.require ?? []).length === 0,
        );
      if (!safe) {
        say(`Access: application "${ACCESS_APP}" exists but its policy is not an allowlist of ADMIN_EMAIL, so the Access sign-in to /admin stays off`);
        return null;
      }
      const host = settings.values.PUBLIC_HOST ?? "";
      const destinations = (app.destinations ?? []).map((destination) => destination?.uri).filter((uri) => typeof uri === "string" && uri.trim() !== "");
      const missing = wizardDestinations(host).filter((uri) => !destinations.some((destination) => destinationCovers(destination, uri, host)));
      if (missing.length) {
        if (!create) {
          say(`Would add ${missing.join(", ")} to Access application "${ACCESS_APP}"`);
          return null;
        }
        // The policy was checked above, so only the paths are added; nothing else changes.
        // The PUT replaces the whole application, so everything the owner set on it is sent back.
        // The policies are the ones checked above; without their ids the PUT could drop them.
        if (!policies.every((policy) => policy.id)) {
          say(`Access: the policies of "${ACCESS_APP}" have no ids, so the missing paths are not added and the setup wizard stays off`);
          return null;
        }
        // The older single-host fields are left out, so they cannot override the destinations.
        const { id, aud } = app;
        const body = Object.fromEntries(Object.entries(app).filter(([key]) => !REPLACED_ACCESS_FIELDS.has(key)));
        body.destinations = [...(app.destinations ?? []), ...missing.map((uri) => ({ type: "public", uri }))];
        body.policies = policies.map((policy) => policy.id);
        const updated = await api("PUT", ["accounts", account, "access", "apps", id], { body });
        app = { ...updated, id, aud: updated?.aud ?? aud };
        say(`Added ${missing.join(", ")} to Access application "${ACCESS_APP}"`);
      } else {
        say(`Access application "${ACCESS_APP}" exists (reused)`);
      }
    } else if (!create) {
      say(`Would create Access application "${ACCESS_APP}"`);
      return null;
    } else {
      if (!settings.accessEmails.length) {
        say("Access: set ADMIN_EMAIL to protect /admin with Access; it stays off");
        return null;
      }
      const host = settings.values.PUBLIC_HOST ?? "";
      app = await api("POST", ["accounts", account, "access", "apps"], {
        body: {
          name: ACCESS_APP,
          type: "self_hosted",
          session_duration: "24h",
          destinations: wizardDestinations(host).map((uri) => ({ type: "public", uri })),
          policies: [
            {
              name: `${ACCESS_APP}-admins`,
              decision: "allow",
              include: settings.accessEmails.map((email) => ({ email: { email } })),
            },
          ],
        },
      });
      say(`Created Access application "${ACCESS_APP}"`);
    }
    if (!app?.aud || !/^[A-Za-z0-9]+$/.test(app.aud)) {
      say("Access: the application has no audience tag, so the Access sign-in to /admin stays off");
      return null;
    }
    return { ACCESS_TEAM_DOMAIN: team.toLowerCase(), ACCESS_AUD: app.aud };
  } catch (error) {
    say(`Access: skipped (${error.message}). The Access API could not be used.`);
    return { unavailable: true };
  }
}

// The Access variables the live Worker already has, so a build that cannot reach
// the Access API does not blank them and lock the administrator out of the wizard.
export async function currentAccess(api, account) {
  try {
    const settings = await api("GET", ["accounts", account, "workers", "scripts", WORKER, "settings"]);
    const value = (name) => (settings?.bindings ?? []).find((b) => b.name === name && b.type === "plain_text")?.text;
    const team = value("ACCESS_TEAM_DOMAIN");
    const aud = value("ACCESS_AUD");
    return team && aud && TEAM_DOMAIN.test(team) && /^[A-Za-z0-9]+$/.test(aud)
      ? { ACCESS_TEAM_DOMAIN: team, ACCESS_AUD: aud }
      : null;
  } catch {
    return null;
  }
}

// Utan regexp: /\/+$/ tar kvadratisk tid på långa rader av snedstreck.
function trimTrailingSlashes(text) {
  let end = text.length;
  while (end > 0 && text[end - 1] === "/") end -= 1;
  return text.slice(0, end);
}

// A destination covers a wizard address when it is the address, the bare host, or
// a wildcard pattern ("host/*", "host/api/*", "*.example.com/*") matching it whole.
// Matching ignores case and a trailing slash; a bare "*" and an empty host never count.
export function destinationCovers(destination, uri, host) {
  const normalise = (value) => trimTrailingSlashes(String(value ?? "").trim().toLowerCase());
  const pattern = normalise(destination);
  const wanted = normalise(uri);
  const bare = normalise(host);
  if (!pattern || !bare || pattern === "*") return false;
  if (pattern === wanted || pattern === bare) return true;
  if (!pattern.includes("*")) return false;
  return wildcardMatches(pattern, wanted);
}

// "*" matches any run of characters; everything else must match exactly. No regular
// expression is built from the pattern: the pieces between the stars are found in order.
function wildcardMatches(pattern, text) {
  const parts = pattern.split("*");
  const first = parts[0];
  const last = parts[parts.length - 1];
  if (text.length < first.length + last.length || !text.startsWith(first) || !text.endsWith(last)) return false;
  let at = first.length;
  const end = text.length - last.length;
  for (const part of parts.slice(1, -1)) {
    const found = text.indexOf(part, at);
    if (found === -1 || found + part.length > end) return false;
    at = found + part.length;
  }
  return true;
}

// Keeps the Workers Builds commands the way this repository needs them: the same
// build command everywhere and tools/setup.mjs as the deploy command, for the
// production branch and for previews (which only do a dry run). Only a command
// that differs is changed; whether previews are on stays the owner's choice.
export async function ensureBuildSettings(api, account, { create, say }) {
  try {
    const scripts = await listAll(api, ["accounts", account, "workers", "scripts"]);
    const tag = scripts.find((script) => script.id === WORKER)?.tag;
    if (!HEX32.test(tag ?? "")) {
      say("Build settings: the Worker has no tag yet (first deploy); they are checked on the next build");
      return;
    }
    const current = await api("GET", ["accounts", account, "builds", "workers", tag]);
    const wanted = { build_command: BUILD_COMMAND, deploy_command: DEPLOY_COMMAND };
    const patch = {};
    for (const section of ["production_settings", "previews_base_config"]) {
      const diff = Object.fromEntries(Object.entries(wanted).filter(([key, value]) => current?.[section]?.[key] !== value));
      if (Object.keys(diff).length) patch[section] = diff;
    }
    if (!Object.keys(patch).length) say("Build commands are as expected");
    else if (!create) say(`Would update build commands: ${Object.keys(patch).join(", ")}`);
    else {
      // A changed preview base also goes to the previews that already exist.
      await api("PATCH", ["accounts", account, "builds", "workers", tag], {
        body: patch,
        query: patch.previews_base_config ? { patch_existing_previews: "true" } : {},
      });
      say(`Updated build commands: ${Object.keys(patch).join(", ")}`);
    }
    // A preview made earlier keeps its own copy of the base: bring those in line too.
    const previews = await listAll(api, ["accounts", account, "builds", "workers", tag, "previews"]).catch(() => []);
    for (const preview of previews) {
      if (!preview?.preview_id || !SEGMENT.test(preview.preview_id)) continue;
      try {
        // The list has no build settings; they come from the single-preview endpoint.
        const detail = await api("GET", ["accounts", account, "builds", "workers", tag, "previews", preview.preview_id]);
        if (!detail?.settings) {
          say(`Build settings: could not read the build commands of preview ${preview.preview_id}`);
          continue;
        }
        const diff = Object.fromEntries(Object.entries(wanted).filter(([key, value]) => detail.settings[key] !== undefined && detail.settings[key] !== value));
        if (!Object.keys(diff).length) continue;
        if (!create) say(`Would update the build commands of preview ${preview.preview_id}`);
        else {
          await api("PATCH", ["accounts", account, "builds", "workers", tag, "previews", preview.preview_id], { body: { settings: diff } });
          say(`Updated the build commands of preview ${preview.preview_id}`);
        }
      } catch (error) {
        say(`Build settings: preview ${preview.preview_id} skipped (${error.message})`);
      }
    }
    if (current?.previews_enabled !== true) {
      say("Preview builds are off. Turn them on in the Cloudflare dashboard for the status check on pull requests.");
    }
  } catch (error) {
    say(`Build settings: skipped (${error.message}). The token needs Workers Builds Configuration: Edit.`);
  }
}

// Gives the deployed Worker its encryption key once. An existing key is never
// replaced or printed: it protects every stored mail password.
export async function ensureMailKey(api, account, { create, say }) {
  let names = [];
  try {
    const secrets = await api("GET", ["accounts", account, "workers", "scripts", WORKER, "secrets"]);
    names = (secrets ?? []).map((secret) => secret.name);
  } catch (error) {
    if (!/HTTP 404/.test(error.message)) throw error;
  }
  if (names.includes(MAIL_KEY)) {
    say(`Secret ${MAIL_KEY} exists (kept)`);
    return;
  }
  if (!create) {
    say(`Would create secret ${MAIL_KEY}`);
    return;
  }
  await api("PUT", ["accounts", account, "workers", "scripts", WORKER, "secrets"], {
    body: { name: MAIL_KEY, text: randomBytes(32).toString("base64"), type: "secret_text" },
  });
  say(`Created secret ${MAIL_KEY}`);
}

// Runs tools/deploy.sh with the resolved IDs. Values come from the environment
// (the Workers Builds build variables); render.mjs does the filling in.
function runDeploy(env, args = []) {
  const root = resolve(fileURLToPath(import.meta.url), "../..");
  return new Promise((done) => {
    const child = spawn("/bin/sh", ["tools/deploy.sh", "-", ...args], { cwd: root, env, stdio: "inherit" });
    child.on("error", () => done(1));
    child.on("close", (status) => done(status ?? 1));
  });
}

export async function main({ argv = process.argv.slice(2), env = process.env, fetchImpl = fetch, deploy = runDeploy, say = console.log } = {}) {
  const check = argv.includes("--check");
  const settings = readSettings(env);
  // Any branch but production (a pull request, the merge queue) is built and
  // checked but never deployed: the build must pass, and nothing changes.
  const preview = Boolean(settings.branch) && settings.branch !== PRODUCTION_BRANCH;
  if (preview) {
    say(`Branch "${settings.branch}": dry run only. Nothing is created, migrated or deployed.`);
    let found = {};
    try {
      found = await resolveResources(createClient({ token: settings.token, fetchImpl, readOnly: true }), settings, {
        create: false,
        say,
      });
    } catch (error) {
      // The check is about the build; a lookup problem is reported, not failed on.
      say(`Resource lookup skipped (${error.message}). The dry run uses stand-in IDs.`);
    }
    return deploy(
      {
        ...env,
        ...settings.values,
        // The dry run needs no credentials, so the code it runs never sees the token.
        CLOUDFLARE_API_TOKEN: "",
        CLOUDFLARE_ACCOUNT_ID: found.account ?? "",
        D1_DATABASE_NAME: found.database?.name ?? settings.dbName,
        // The dry run does not touch the database; a missing resource needs a stand-in ID.
        D1_DATABASE_ID: found.database?.uuid ?? "00000000-0000-0000-0000-000000000000",
        KV_SESSIONS_ID: found.kv?.id ?? "0".repeat(32),
      },
      ["--dry-run"],
    );
  }
  const api = createClient({ token: settings.token, fetchImpl, readOnly: check });
  const found = await resolveResources(api, settings, { create: !check, say });
  const ensured = await ensureAccess(api, found.account, settings, { create: !check, say });
  // Only an unreachable Access API keeps what the Worker has. A deliberate refusal
  // (unsafe policy, no ADMIN_EMAIL) leaves the variables empty and the wizard off.
  const access = ensured?.unavailable
    ? settings.values.ACCESS_AUD
      ? null
      : await currentAccess(api, found.account)
    : ensured;
  if (check) {
    await ensureMailKey(api, found.account, { create: false, say }).catch(() => undefined);
    await ensureBuildSettings(api, found.account, { create: false, say });
    return 0;
  }
  const status = await deploy({
    ...env,
    ...settings.values,
    ...(access ?? {}),
    CLOUDFLARE_ACCOUNT_ID: found.account,
    D1_DATABASE_NAME: found.database.name ?? settings.dbName,
    D1_DATABASE_ID: found.database.uuid,
    KV_SESSIONS_ID: found.kv.id,
  });
  if (status !== 0) return status;
  // The Worker exists now, so it can be given its key and its build settings.
  await ensureBuildSettings(api, found.account, { create: true, say });
  try {
    await ensureMailKey(api, found.account, { create: true, say });
  } catch (error) {
    say(`Warning: could not create ${MAIL_KEY} (${error.message}). Set it with wrangler secret put.`);
  }
  return 0;
}

if (import.meta.main) {
  try {
    process.exitCode = await main();
  } catch (error) {
    console.error(`Error: ${error.message}`);
    process.exitCode = 1;
  }
}

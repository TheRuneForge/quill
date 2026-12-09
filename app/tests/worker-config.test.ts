import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { readJsonc, wranglerConfigUrl } from "./jsonc.ts";

const wrangler = readJsonc(wranglerConfigUrl);
const containerEntry = readFileSync(new URL("../../docker/container-entry.ts", import.meta.url), "utf8");

test("production config keeps all runtime bindings", () => {
  assert.equal(wrangler.name, "quill");
  assert.equal(wrangler.observability?.enabled, true);
  assert.ok(wrangler.d1_databases?.some((binding) => binding.binding === "DB"));
  assert.ok(wrangler.kv_namespaces?.some((binding) => binding.binding === "SESSIONS"));
  assert.ok(wrangler.queues?.producers?.some((binding) => binding.binding === "SEND_QUEUE"));
  assert.ok(wrangler.queues?.consumers?.some((binding) => binding.queue === "quill-send-jobs"));
  assert.ok(wrangler.durable_objects?.bindings?.some((binding) => binding.name === "RATE_LIMITER"));
  assert.ok(wrangler.r2_buckets?.some((binding) => binding.binding === "ATTACHMENTS"));
  assert.ok(wrangler.routes?.some((route) => route.pattern === "__PUBLIC_HOST__"));
  assert.ok(wrangler.triggers?.crons?.length > 0);
});

test("the Access sign-in reads settings that the Worker config provides", () => {
  const source = readFileSync(new URL("../src/access-admin.ts", import.meta.url), "utf8");
  const read = new Set([...source.matchAll(/env\.(ACCESS_[A-Z_]+|ADMIN_EMAIL)/g)].map((match) => match[1]));
  assert.ok(read.has("ACCESS_AUD") && read.has("ACCESS_TEAM_DOMAIN") && read.has("ADMIN_EMAIL"));
  for (const name of read) assert.ok(name in (wrangler.vars ?? {}), `${name} is missing from vars in wrangler.jsonc`);
});

test("only the production custom domain is exposed", () => {
  assert.equal(wrangler.workers_dev, false);
  assert.equal(wrangler.preview_urls, false, "no workers.dev address for Previews or versions");
});

test("a Preview has its own observability and no production resources", () => {
  const preview = wrangler.previews;
  assert.ok(preview, "wrangler.jsonc needs a previews block");
  assert.equal(preview.cache?.enabled, false);
  for (const key of ["logs", "traces", "issues"]) assert.equal(preview.observability?.[key]?.enabled, true, key);
  assert.equal(preview.observability?.redact_query_string, true);
  for (const key of ["d1_databases", "kv_namespaces", "r2_buckets", "queues", "durable_objects", "routes", "vars", "send_email"]) {
    assert.equal(preview[key], undefined, `a Preview must not bind ${key}`);
  }
});

test("production logs, traces and Issues are on and query strings are redacted", () => {
  for (const key of ["logs", "traces", "issues"]) assert.equal(wrangler.observability?.[key]?.enabled, true, key);
  assert.equal(wrangler.observability?.redact_query_string, true);
  assert.equal(wrangler.cache?.enabled, false);
});

test("every top-level setting is explained by a comment line above it", () => {
  const lines = readFileSync(wranglerConfigUrl, "utf8").split("\n");
  // These carry no explanation of their own: the schema pointer, the name, the entry point and
  // the Durable Object migration, which sits under the comment of the Durable Object above it.
  const exempt = new Set(["$schema", "name", "main", "migrations"]);
  const bare = [];
  lines.forEach((line, i) => {
    const key = /^ {2}"([^"]+)":/.exec(line)?.[1];
    if (!key || exempt.has(key)) return;
    let j = i - 1;
    while (j >= 0 && lines[j].trim() === "") j--;
    if (!lines[j]?.trim().startsWith("//")) bare.push(key);
  });
  assert.deepEqual(bare, [], "these settings have no comment above them");
});

test("Docker bootstrap never adopts or elevates an existing account", () => {
  assert.match(containerEntry, /existing-account-requires-manual-review/);
  assert.match(containerEntry, /INSERT OR IGNORE INTO accounts/);
  assert.doesNotMatch(containerEntry, /UPDATE accounts/);
  assert.doesNotMatch(containerEntry, /SET is_admin = 1, email_verified = 1/);
});

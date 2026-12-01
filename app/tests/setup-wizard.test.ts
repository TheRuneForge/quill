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
const { handleSetup } = await import("../src/setup.ts");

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

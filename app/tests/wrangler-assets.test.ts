import assert from "node:assert/strict";
import { test } from "node:test";
import { readJsonc, wranglerConfigUrl } from "./jsonc.ts";

const config = readJsonc(wranglerConfigUrl);

test("root, API, and canonical admin requests run through the Worker", () => {
  assert.deepEqual(config.assets?.run_worker_first, [
    "/",
    "/api/*",
    "/admin",
    "/admin/*",
    "/setup",
    "/setup.html",
    "/setup.js",
  ]);
});

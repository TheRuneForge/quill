import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { toJunit } from "./node-test-junit-reporter.mjs";

const reporter = fileURLToPath(new URL("./node-test-junit-reporter.mjs", import.meta.url));
const resultsDir = fileURLToPath(new URL("../node-test-results/", import.meta.url));

// Runs a small test file under the reporter and returns the JUnit report it wrote.
function report(t, source, extraEnv = {}) {
  const dir = mkdtempSync(join(tmpdir(), "junit-reporter-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, "sample.test.mjs");
  writeFileSync(file, source);
  const { NODE_OPTIONS, NODE_TEST_CONTEXT, ...env } = process.env;
  mkdirSync(resultsDir, { recursive: true });
  const before = new Set(readdirSync(resultsDir));
  const run = spawnSync(
    process.execPath,
    ["--test", `--test-reporter=${reporter}`, "--test-reporter-destination=stdout", file],
    { encoding: "utf8", env: { ...env, ...extraEnv } },
  );
  // The report is named after the reporting process, so find the new file.
  const created = readdirSync(resultsDir).filter((name) => !before.has(name));
  t.after(() => created.forEach((name) => rmSync(join(resultsDir, name), { force: true })));
  assert.equal(created.length, 1, run.stderr);
  return { run, xml: readFileSync(join(resultsDir, created[0]), "utf8") };
}

test("every test case is inside a testsuite, as Mergify requires", (t) => {
  const { xml } = report(
    t,
    `import test, { describe, it } from "node:test";
test("top level", () => {});
describe("group", () => { it("nested", () => {}); it("skipped", { skip: true }, () => {}); });
test("fails <&>", () => { throw new Error('bad "value"'); });`,
  );
  const suites = [...xml.matchAll(/<testsuite [^>]*>([\s\S]*?)<\/testsuite>/g)];
  assert.equal(suites.length, 1);
  assert.equal([...xml.matchAll(/<testcase /g)].length, 4);
  assert.equal([...suites[0][1].matchAll(/<testcase /g)].length, 4);
  assert.match(xml, /<testsuite name="[^"]*sample\.test\.mjs" tests="4" failures="1" skipped="1"/);
  assert.match(xml, /name="group &gt; nested"/);
  assert.match(xml, /name="fails &lt;&amp;&gt;"/);
  assert.match(xml, /<failure message="bad &quot;value&quot;">/);
  assert.match(xml, /<skipped\/>/);
});

test("control characters never reach the XML", () => {
  const xml = toJunit([{ name: "a\u0000b", file: "f.test.mjs", time: "0.000000", skipped: false, failure: null }]);
  assert.ok(!xml.includes("\u0000"));
  assert.match(xml, /name="a�b"/);
});

test("the output location is fixed and ignores NODE_TEST_JUNIT_DIR", (t) => {
  const elsewhere = mkdtempSync(join(tmpdir(), "junit-elsewhere-"));
  t.after(() => rmSync(elsewhere, { recursive: true, force: true }));
  const { run } = report(t, `import test from "node:test"; test("ok", () => {});`, { NODE_TEST_JUNIT_DIR: elsewhere });
  assert.equal(run.status, 0, run.stderr);
  assert.deepEqual(readdirSync(elsewhere), []);
});

test("a failing suite hook is kept, subtest aggregates are not duplicated", (t) => {
  const { xml } = report(
    t,
    `import { describe, it, after } from "node:test";
describe("hooked", () => { after(() => { throw new Error("hook boom"); }); it("passes", () => {}); });
describe("aggregate", () => { it("child fails", () => { throw new Error("child boom"); }); });`,
  );
  assert.match(xml, /tests="3" failures="2"/);
  assert.match(xml, /<testcase name="hooked"[^>]*>\s*<failure message="hook boom">/);
  assert.match(xml, /<testcase name="aggregate &gt; child fails"[^>]*>\s*<failure message="child boom">/);
  assert.ok(!xml.includes('name="aggregate"'));
});

test("a failing TODO test is reported as skipped, not failed", (t) => {
  const { xml } = report(
    t,
    `import test from "node:test";
test("todo throws", { todo: true }, () => { throw new Error("later"); });
test("real failure", () => { throw new Error("now"); });`,
  );
  assert.match(xml, /tests="2" failures="1" skipped="1"/);
  assert.match(xml, /<testcase name="todo throws"[^>]*>\s*<skipped\/>/);
  assert.match(xml, /<testcase name="real failure"[^>]*>\s*<failure message="now">/);
});

test("a skip or todo directive with an empty reason still counts as skipped", (t) => {
  const { xml } = report(
    t,
    `import test from "node:test";
test("empty skip", { skip: "" }, () => {});
test("empty todo", { todo: "" }, () => { throw new Error("later"); });
test("plain", () => {});`,
  );
  assert.match(xml, /tests="3" failures="0" skipped="2"/);
  assert.match(xml, /<testcase name="empty skip"[^>]*>\s*<skipped\/>/);
  assert.match(xml, /<testcase name="empty todo"[^>]*>\s*<skipped\/>/);
  assert.match(xml, /<testcase name="plain"[^>]*\/>/);
});

test("a skipped suite is reported as one skipped test case", (t) => {
  const { xml } = report(
    t,
    `import { describe, it } from "node:test";
describe("skipped suite", { skip: true }, () => { it("never runs", () => {}); });
describe("normal suite", () => { it("runs", () => {}); });`,
  );
  assert.match(xml, /tests="2" failures="0" skipped="1"/);
  assert.match(xml, /<testcase name="skipped suite"[^>]*>\s*<skipped\/>/);
  assert.match(xml, /<testcase name="normal suite &gt; runs"[^>]*\/>/);
});

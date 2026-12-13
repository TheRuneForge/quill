import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import test from "node:test";

const script = fileURLToPath(new URL("./csp-hashes.mjs", import.meta.url));
const digest = (code) => "'sha256-" + createHash("sha256").update(code).digest("base64") + "'";

test("CSP hashes only complete inline script elements", (t) => {
  const root = mkdtempSync(join(tmpdir(), "quill-csp-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const html = join(root, "html");
  mkdirSync(html);
  const apostrophe = "window.ok=1";
  const closingText = 'const x="</script-not>";window.ok=2';
  const quotedAttribute = "window.ok=3";
  const greaterThanAttribute = "window.ok=4";
  const unquotedValueNamedSrc = "window.ok=5";
  const scriptLiteral = 'const template = "<script>"; window.ok=6;';
  const followingScript = "window.ok=7";
  const unquotedEqualsApostrophe = "window.ok=8";
  const afterCommentedOpener = "window.ok=9";
  writeFileSync(join(html, "index.html"), [
    "<script data-x=it's>" + apostrophe + "</script>",
    "<script data-x=a='>" + unquotedEqualsApostrophe + "</script>",
    '<!-- <script src="later.js"> -->',
    "<script>" + afterCommentedOpener + "</script>",
    "<script>" + closingText + "</script>",
    "<script-data>not an inline script</script-data>",
    "<SCRIPT src data-x>alert(1)</SCRIPT>",
    '<script src="external.js">not inline</script>',
    '<ScRiPt data-note="like src = external.js" data-src="example">' + quotedAttribute + "</sCrIpT >",
    '<script data-note="a>b">' + greaterThanAttribute + "</script>",
    "<SCRIPT SRC = external.js>also not inline</SCRIPT>",
    "<script data-x= src>" + unquotedValueNamedSrc + "</script>",
    "<script>" + scriptLiteral + "</script>",
    "<script>" + followingScript + "</script>",
  ].join("\n"));
  const result = spawnSync(process.execPath, [script, "html"], { cwd: root, encoding: "utf8" });
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(result.stdout.trim().split(/\s+/).sort(), [digest(apostrophe), digest(closingText), digest(quotedAttribute), digest(greaterThanAttribute), digest(unquotedValueNamedSrc), digest(scriptLiteral), digest(followingScript), digest(unquotedEqualsApostrophe), digest(afterCommentedOpener)].sort());
});

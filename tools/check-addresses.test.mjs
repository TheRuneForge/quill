import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const checker = fileURLToPath(new URL("./check-addresses.mjs", import.meta.url));

for (const [text, expected] of [
  [["user", "v1.2"].join("@"), 1],
  [["user", "v1.2.3"].join("@"), 1],
  [["user", "v1.2.com"].join("@"), 1],
  ["uses: actions/checkout@v7.0.1", 0],
  ["uses: owner/repo/subaction@v1.2", 0],
  ["`owner/repo@v1.2.3`", 0],
  ["[actions/checkout@v7.0.1](https://example.com/checkout)", 0],
  ["package@1.2.3", 0],
  ["scope@file.mjs", 0],
  ["user@example.com", 0],
  [["owner/repo", "v1.2.com"].join("@"), 1],
  [["mailto:name", ["quill-test", "invalidtld"].join(".")].join("@"), 1],
  [["Email:name", ["quill-test", "invalidtld"].join(".")].join("@"), 1],
  [["https://user:secret", "host.example.com/path"].join("@"), 0],
  [["https://user:secret", "realcompany.com/path"].join("@"), 0],
  [["https://user:12,secret", "realcompany.com/path"].join("@"), 0],
  [["https://example.com\\jane", "realcompany.com/path"].join("@"), 1],
  [["https://user:pa$wo", "host.example.com/path"].join("@"), 0],
  ["https://user:(secret)@realcompany.com/path", 0],
  [["postgres://user:pa=ss", "db.example.com"].join("@"), 0],
  [["postgres://user:p?s#w&d", "db.example.com"].join("@"), 0],
  [["http://localhost:3000,jane", ["quill-test", "invalidtld"].join(".")].join("@"), 1],
  [["http://localhost:8080&mail=jane", ["quill-test", "invalidtld"].join(".")].join("@"), 1],
  [["http://host:3000&mail=jane", ["quill-test", "invalidtld"].join(".")].join("@"), 1],
  [["http://localhost:3000;jane", ["quill-test", "invalidtld"].join(".")].join("@"), 1],
  [["https://user:pw@host.example/path?mail=jane", ["quill-test", "invalidtld"].join(".")].join("@"), 1],
  [["https://user:pw@host.example/#mail=jane", ["quill-test", "invalidtld"].join(".")].join("@"), 1],
  [["DATABASE_URL=postgres://user:pw", "db.example.com/x"].join("@"), 0],
  [["[a](https://user:pw", "host.example.com)"].join("@"), 0],
  [["http://localhost:3000?mail=jane", ["quill-test", "invalidtld"].join(".")].join("@"), 1],
  [["http://[::1]?mail=jane", ["quill-test", "invalidtld"].join(".")].join("@"), 1],
  [["//internal:note real.person", "gmail.com"].join("@"), 1],
  [[`{"u":"https://a.example/x","m":"person@${["quill-test", "invalidtld"].join(".")}"}`].join("@"), 1],
  ['{"u":"https://a.example","m":"person@' + ["quill-test", "invalidtld"].join(".") + '"}', 1],
  ["https://a.example person@" + ["quill-test", "invalidtld"].join("."), 1],
  [["https://user", "realcompany.com/path"].join("@"), 0],
  [["https://host.example/path/jane", ["quill-test", "invalidtld"].join(".")].join("@"), 1],
  [["redis://:secret", "host.example.com:6379"].join("@"), 0],
]) {
  test(`address check: ${text}`, () => {
    const cwd = mkdtempSync(join(tmpdir(), "quill-addresses-"));
    try {
      execFileSync("git", ["init", "--quiet"], { cwd });
      writeFileSync(join(cwd, "fixture.txt"), text);
      execFileSync("git", ["add", "fixture.txt"], { cwd });
      const result = spawnSync(process.execPath, [checker], { cwd, encoding: "utf8" });
      assert.equal(result.status, expected, result.stderr);
      if (expected === 1) assert.ok(result.stderr.includes("fixture.txt:1:"));
    } finally {
      rmSync(cwd, { recursive: true, force: true });
    }
  });
}

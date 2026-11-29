import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import test from "node:test";

const sourceScript = fileURLToPath(new URL("./render.mjs", import.meta.url));

// A values file reached through a symbolic link resolves "@file" references
// from the directory of the path that was supplied (as tools/deploy.sh does),
// not from the directory of the link target.
test("render resolves @file references from the supplied values-file path", (t) => {
  const base = mkdtempSync(join(tmpdir(), "quill-render-link-"));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const root = join(base, "repo");
  const linkDir = join(base, "link");
  const targetDir = join(base, "target");
  for (const dir of [join(root, "tools"), linkDir, targetDir]) mkdirSync(dir, { recursive: true });
  copyFileSync(sourceScript, join(root, "tools", "render.mjs"));
  writeFileSync(join(root, "cloudflare.example.env"), "TOKEN=\n");
  writeFileSync(join(root, "site.txt"), "token=__TOKEN__\n");
  writeFileSync(join(linkDir, "secret.txt"), "from-link-dir\n");
  writeFileSync(join(targetDir, "secret.txt"), "from-target-dir\n");
  writeFileSync(join(targetDir, "values.env"), "TOKEN=@secret.txt\n");
  symlinkSync(join(targetDir, "values.env"), join(linkDir, "values.env"));
  const output = join(base, "output");
  const result = spawnSync(process.execPath, [join(root, "tools", "render.mjs"), join(linkDir, "values.env"), output], {
    cwd: base,
    encoding: "utf8",
  });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(readFileSync(join(output, "site.txt"), "utf8"), "token=from-link-dir\n");
});

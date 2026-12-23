import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import test from "node:test";

const sourceScript = fileURLToPath(new URL("./render.mjs", import.meta.url));

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), "quill-render-fixture-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, "tools"), { recursive: true });
  copyFileSync(sourceScript, join(root, "tools", "render.mjs"));
  writeFileSync(join(root, "cloudflare.example.env"), "TOKEN=\n");
  writeFileSync(join(root, "site.txt"), "token=__TOKEN__\n");
  const prefix = basename(root);
  const values = join(dirname(root), `${prefix}-values.env`);
  const secret = join(dirname(root), `${prefix}-secret.txt`);
  const output = join(dirname(root), `${prefix}-output`);
  t.after(() => {
    rmSync(values, { force: true });
    rmSync(secret, { force: true });
    rmSync(output, { recursive: true, force: true });
  });
  writeFileSync(secret, "secret-value\n");
  return { root, values, secret, output };
}

function run(root, values, output) {
  return spawnSync(process.execPath, [join(root, "tools", "render.mjs"), values, output], {
    cwd: root,
    encoding: "utf8",
  });
}

test("render reads an explicitly referenced values file inside an approved root", (t) => {
  const { root, values, secret, output } = fixture(t);
  writeFileSync(values, `TOKEN=@${secret}\n`);
  const result = run(root, values, output);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(readFileSync(join(output, "site.txt"), "utf8"), "token=secret-value\n");
});

test("render rejects a referenced file outside approved roots before replacing output", (t) => {
  const { root, values, output } = fixture(t);
  writeFileSync(values, "TOKEN=@../../etc/passwd\n");
  mkdirSync(output, { recursive: true });
  const sentinel = join(output, "keep.txt");
  writeFileSync(sentinel, "keep");

  const result = run(root, values, output);
  assert.notEqual(result.status, 0);
  assert.equal(readFileSync(sentinel, "utf8"), "keep");
});

test("render rejects a values file outside approved roots", (t) => {
  const { root, output } = fixture(t);
  const result = run(root, "/etc/passwd", output);
  assert.notEqual(result.status, 0);
  assert.equal(existsSync(output), false);
});

test("render resolves relative @file references from the supplied values-file path", (t) => {
  const { root, output } = fixture(t);
  const base = mkdtempSync(join(tmpdir(), "quill-render-link-"));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const linkDir = join(base, "link");
  const targetDir = join(base, "target");
  mkdirSync(linkDir);
  mkdirSync(targetDir);
  writeFileSync(join(linkDir, "secret.txt"), "from-link-dir\n");
  writeFileSync(join(targetDir, "secret.txt"), "from-target-dir\n");
  writeFileSync(join(targetDir, "values.env"), "TOKEN=@secret.txt\n");
  symlinkSync(join(targetDir, "values.env"), join(linkDir, "values.env"));
  const result = run(root, join(linkDir, "values.env"), output);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(readFileSync(join(output, "site.txt"), "utf8"), "token=from-link-dir\n");
});

test("render never treats /run/secrets as a place to write", (t) => {
  const { root, values, output } = fixture(t);
  writeFileSync(values, "TOKEN=x\n");
  for (const target of ["/run/secrets/service", "/run/secrets"]) {
    const result = run(root, values, target);
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /Output path must be inside the repo, the working directory, the temp directory or \/srv\./);
    assert.doesNotMatch(result.stderr, /run\/secrets\/?\./);
  }
  assert.equal(existsSync(output), false);
});

test("render rejects an overlay directory under /run/secrets", (t) => {
  const { root, values, output } = fixture(t);
  writeFileSync(values, "TOKEN=x\n");
  const result = spawnSync(process.execPath, [join(root, "tools", "render.mjs"), values, output, "/run/secrets/overlay"], {
    cwd: root,
    encoding: "utf8",
  });
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /Overlay directory must be inside the repo, the working directory, the temp directory or \/srv\./);
});

test("render refuses /run/secrets as output even when the working directory is /run", (t) => {
  const { root, values } = fixture(t);
  writeFileSync(values, "TOKEN=x\n");
  for (const cwd of ["/run", "/run/secrets"]) {
    if (!existsSync(cwd)) continue;
    const result = spawnSync(process.execPath, [join(root, "tools", "render.mjs"), values, "/run/secrets/service"], {
      cwd,
      encoding: "utf8",
    });
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /Output path must be inside the repo, the working directory, the temp directory or \/srv\./);
  }
});

test("render excludes a prepared documentation environment from the output", (t) => {
  const { root, values, output } = fixture(t);
  writeFileSync(values, "TOKEN=example\n");
  mkdirSync(join(root, ".venv-docs", "bin"), { recursive: true });
  writeFileSync(join(root, ".venv-docs", "bin", "zensical"), "local executable");
  writeFileSync(join(root, "requirements-docs.txt"), "zensical==0.1.6\n");

  const result = run(root, values, output);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(existsSync(join(output, ".venv-docs")), false);
  assert.ok(existsSync(join(output, "requirements-docs.txt")));
  assert.ok(existsSync(join(root, ".venv-docs", "bin", "zensical")));
});

test("without PUBLIC_HOST the Worker is reachable on workers.dev and has no route", () => {
  const source = readFileSync(new URL("./render.mjs", import.meta.url), "utf8");
  assert.match(source, /if \(!values\.get\("PUBLIC_HOST"\)\) text = text\.replace\('"workers_dev": false', '"workers_dev": true'\)/);
  assert.match(readFileSync(new URL("../wrangler.jsonc", import.meta.url), "utf8"), /"workers_dev": false/);
});

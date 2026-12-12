// tools/deploy.sh renders a temporary copy, applies D1 migrations and hands
// the copy to wrangler. Workers Builds reaches it through tools/setup.mjs, with
// the values taken from its build variables.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";

const root = join(import.meta.dirname, "..");
const declared = [
  ...readFileSync(join(root, "cloudflare.example.env"), "utf8").matchAll(/^([A-Z][A-Z0-9_]*)=/gm),
].map((match) => match[1]);

// Runs deploy.sh with stand-ins for npm and npx, so nothing is installed or
// uploaded. The npx stand-in records where and how wrangler was called. The
// documentation build is skipped; an optional Python stand-in exercises the probe.
function deploy(args, env = {}, pythonVersion) {
  const dir = mkdtempSync(join(tmpdir(), "deploy-test-"));
  const log = join(dir, "log");
  writeFileSync(join(dir, "npm"), "#!/bin/sh\nexit 0\n", { mode: 0o755 });
  writeFileSync(
    join(dir, "npx"),
    '#!/bin/sh\n{ pwd; echo "$*"; } >>"$DEPLOY_LOG"\ncp ../wrangler.jsonc "$DEPLOY_LOG.jsonc"\necho "${CLOUDFLARE_ACCOUNT_ID:-}" >"$DEPLOY_LOG.account"\n',
    { mode: 0o755 },
  );
  if (pythonVersion) {
    // Run the caller's Python probe with a synthetic interpreter version.
    const python = 'import sys, types; sys.version_info = (' + pythonVersion.join(", ") + '); '
      + 'sys.modules["ensurepip"] = types.ModuleType("ensurepip"); '
      + 'sys.modules["venv"] = types.ModuleType("venv"); exec(sys.argv[1])';
    writeFileSync(join(dir, "python3"),
      `#!/bin/sh\n[ "$1" = -c ] || exit 99\nexec /usr/bin/python3 -c '${python}' "$2"\n`,
      { mode: 0o755 });
  }
  const clean = Object.fromEntries(
    Object.entries(process.env).filter(([name]) => !declared.includes(name) && !name.startsWith("CLOUDFLARE_")),
  );
  const result = spawnSync("sh", [join(root, "tools/deploy.sh"), ...args], {
    cwd: root,
    encoding: "utf8",
    env: { ...clean, SKIP_DOCS: "1", ...env, PATH: `${dir}:${process.env.PATH}`, DEPLOY_LOG: log },
  });
  const called = existsSync(log);
  const lines = called ? readFileSync(log, "utf8").trimEnd().split("\n") : [];
  const config = called ? readFileSync(`${log}.jsonc`, "utf8") : "";
  const account = called ? readFileSync(`${log}.account`, "utf8").trim() : "";
  rmSync(dir, { recursive: true, force: true });
  return {
    status: result.status,
    stderr: result.stderr,
    called,
    cwd: lines[0],
    commands: lines.filter((_, index) => index % 2 === 1),
    config,
    account,
  };
}

// A values file of your own: the example values followed by extra lines.
function valuesFile(t, ...extra) {
  const dir = mkdtempSync(join(tmpdir(), "deploy-values-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, "values.env");
  const example = readFileSync(join(root, "cloudflare.example.env"), "utf8");
  writeFileSync(file, [example, ...extra, ""].join("\n"));
  return file;
}

test("applies migrations and deploys a filled-in temporary copy, then removes it", () => {
  const run = deploy(["cloudflare.example.env"]);
  assert.equal(run.status, 0, run.stderr);
  assert.deepEqual(run.commands, ["--no-install wrangler d1 migrations apply DB --remote --config ../wrangler.jsonc", "--no-install wrangler deploy --config ../wrangler.jsonc"]);
  assert.match(run.config, /"pattern": "letters\.example\.com"/);
  assert.doesNotMatch(run.config, /__[A-Z][A-Z0-9_]*__/);
  assert.ok(run.cwd.endsWith("/app"), "wrangler runs from app, with the config one level up");
  assert.ok(!run.cwd.startsWith(root), "the copy must live outside the repo");
  assert.ok(!existsSync(run.cwd), "the copy must be removed afterwards");
});

test("a dry run passes the flag on and leaves the database alone", () => {
  const run = deploy(["cloudflare.example.env", "--dry-run"]);
  assert.equal(run.status, 0, run.stderr);
  assert.deepEqual(run.commands, ["--no-install wrangler deploy --config ../wrangler.jsonc --dry-run"]);
});

test("takes the values from the environment and treats unset names as empty", () => {
  const run = deploy(["--dry-run"], {
    PUBLIC_HOST: "letters.example.net",
    D1_DATABASE_NAME: "letters",
    D1_DATABASE_ID: "11111111-1111-1111-1111-111111111111",
    KV_SESSIONS_ID: "22222222222222222222222222222222",
  });
  assert.equal(run.status, 0, run.stderr);
  assert.deepEqual(run.commands, ["--no-install wrangler deploy --config ../wrangler.jsonc --dry-run"]);
  assert.match(run.config, /"pattern": "letters\.example\.net"/);
  assert.match(run.config, /"database_id": "11111111-1111-1111-1111-111111111111"/);
  assert.match(run.config, /"id": "22222222222222222222222222222222"/);
  assert.doesNotMatch(run.config, /__[A-Z][A-Z0-9_]*__/);
});

test("refuses to deploy without any values", () => {
  const run = deploy([]);
  assert.equal(run.status, 1);
  assert.equal(run.called, false);
  assert.match(run.stderr, /No values found/);
});

test("refuses a values file that does not exist", () => {
  const run = deploy(["missing.env"]);
  assert.equal(run.status, 1);
  assert.equal(run.called, false);
  assert.match(run.stderr, /No such values file/);
});

test("hands the Cloudflare account in a values file, or in a file it names, to wrangler", (t) => {
  const file = valuesFile(t, `CLOUDFLARE_ACCOUNT_ID=${"1".repeat(32)}`);
  assert.equal(deploy([file, "--dry-run"]).account, "1".repeat(32));
  const preset = deploy([file, "--dry-run"], { CLOUDFLARE_ACCOUNT_ID: "2".repeat(32) });
  assert.equal(preset.account, "2".repeat(32));
  const named = valuesFile(t, "CLOUDFLARE_ACCOUNT_ID=@account.txt");
  writeFileSync(join(dirname(named), "account.txt"), `${"3".repeat(32)}\r\n`);
  assert.equal(deploy([named, "--dry-run"]).account, "3".repeat(32));
});

test("deployment skips documentation on Python 3.10 even when venv and ensurepip are available", (t) => {
  if (!existsSync("/usr/bin/python3")) return t.skip("system Python is required to evaluate the probe");
  const result = deploy(["cloudflare.example.env", "--dry-run"], { SKIP_DOCS: "0" }, [3, 10]);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stderr, /python3 3\.11 or newer with venv was not found/);
  assert.deepEqual(result.commands, ["--no-install wrangler deploy --config ../wrangler.jsonc --dry-run"]);
});

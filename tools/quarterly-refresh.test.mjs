import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

const source = new URL("../kontakter/scraper/quarterly_refresh.sh", import.meta.url);

for (const [input, expected, prepared] of [
  ["~", "home", true],
  ["~/contact sources", "home/contact sources", false],
  ["contact sources", "caller/contact sources", true],
]) {
  test(`quarterly refresh resolves ${input} and ${prepared ? "uses installed Wrangler" : "installs Wrangler before backfill"}`, (t) => {
    const root = mkdtempSync(join(tmpdir(), "quill-refresh-"));
    t.after(() => rmSync(root, { recursive: true, force: true }));
    for (const dir of ["bin", "caller", "home", "kontakter/scraper", "app/node_modules/.bin"]) {
      mkdirSync(join(root, dir), { recursive: true });
    }
    const script = join(root, "kontakter/scraper/quarterly_refresh.sh");
    const wrangler = join(root, "app/node_modules/.bin/wrangler");
    copyFileSync(source, script);
    const executable = (file, body) => writeFileSync(file, "#!/bin/sh\nset -eu\n" + body, { mode: 0o755 });
    if (prepared) executable(wrangler, "exit 0\n");
    executable(join(root, "bin/playwright"), "exit 0\n");
    executable(join(root, "bin/npm"), `
      printf 'npm %s\n' "$*" >> "$TEST_LOG"
      printf '#!/bin/sh\nexit 0\n' > "$TEST_WRANGLER"
      chmod +x "$TEST_WRANGLER"
    `);
    executable(join(root, "bin/python3"), `
      if [ "$1" = backfill_assignments.py ]; then [ -x "$TEST_WRANGLER" ]; fi
      printf '%s|%s\n' "$1" "$CONTACT_SOURCES_DIR" >> "$TEST_LOG"
    `);
    const log = join(root, "calls");
    const result = spawnSync("bash", [script], {
      cwd: join(root, "caller"), encoding: "utf8", timeout: 5000,
      env: { PATH: `${join(root, "bin")}:${process.env.PATH}`, HOME: join(root, "home"),
        CONTACT_SOURCES_DIR: input, TEST_LOG: log, TEST_WRANGLER: wrangler },
    });
    assert.equal(result.status, 0, result.stderr);
    const lines = readFileSync(log, "utf8").trimEnd().split("\n");
    const steps = lines.filter((line) => !line.startsWith("npm "));
    assert.ok(steps.length > 1);
    for (const step of steps) assert.equal(step.split("|")[1], join(root, expected));
    const backfill = lines.indexOf(`backfill_assignments.py|${join(root, expected)}`);
    assert.ok(backfill >= 0);
    assert.deepEqual(lines.filter((line) => line.startsWith("npm ")), prepared ? [] : [
      "npm --prefix ../../app ci --ignore-scripts --no-audit --no-fund",
    ]);
    if (!prepared) assert.match(lines[backfill - 1], /^npm /);
  });
}

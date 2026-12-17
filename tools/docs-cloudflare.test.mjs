import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const script = fileURLToPath(new URL("./docs-cloudflare.sh", import.meta.url));

for (const mode of ["default", "override", "prepared"]) {
  const prepared = mode === "prepared";
  const overridden = mode === "override";
  const description = mode === "default"
    ? "uses python3 from PATH and installs dependencies"
    : mode === "override"
      ? "honours PYTHON override when setup is required"
      : "reuses an existing Zensical environment";
  test("docs build " + description, (t) => {
    const root = mkdtempSync(join(tmpdir(), "quill-docs-build-"));
    t.after(() => rmSync(root, { recursive: true, force: true }));
    for (const dir of ["bin", "override", "tools", "assets/docs"]) mkdirSync(join(root, dir), { recursive: true });
    const writeExecutable = (path, body) => writeFileSync(join(root, path), "#!/bin/sh\nset -eu\n" + body, { mode: 0o755 });
    const pythonSetup = `
      printf 'venv: %s\\n' "$*" >> calls
      mkdir -p "$3/bin"
      cp bin/venv-python "$3/bin/python"
    `;
    if (overridden) {
      writeExecutable("bin/python3", "printf 'PATH python3 must not run\\n' >> calls; exit 97");
      writeExecutable("override/python", `
        printf 'override venv: %s\\n' "$*" >> calls
        mkdir -p "$3/bin"
        cp bin/venv-python "$3/bin/python"
      `);
    } else {
      writeExecutable("bin/python3", pythonSetup);
    }
    writeExecutable("bin/venv-python", `
      printf 'pip: %s\\n' "$*" >> calls
      cp bin/zensical .venv-docs/bin/zensical
    `);
    const builder = `
      printf 'build: %s\\n' "$*" >> calls
      mkdir -p site
      printf 'new docs' > site/index.html
    `;
    writeExecutable("bin/zensical", builder);
    if (prepared) {
      mkdirSync(join(root, ".venv-docs/bin"), { recursive: true });
      writeExecutable(".venv-docs/bin/zensical", builder);
    }
    writeFileSync(join(root, "assets/docs/index.html"), "stale docs");

    const result = spawnSync("sh", [script, "assets"], {
      cwd: root, encoding: "utf8", timeout: 5000,
      env: {
        PATH: join(root, "bin") + ":" + process.env.PATH,
        ...(overridden ? { PYTHON: join(root, "override/python") } : {}),
      },
    });
    assert.equal(result.status, 0, result.stderr);
    assert.deepEqual(readFileSync(join(root, "calls"), "utf8").trimEnd().split("\n"), [
      ...(prepared ? [] : [
        (overridden ? "override venv" : "venv") + ": -m venv .venv-docs",
        "pip: -m pip install --disable-pip-version-check -r requirements-docs.txt",
      ]),
      "build: build --clean",
    ]);
    assert.equal(readFileSync(join(root, "assets/docs/index.html"), "utf8"), "new docs");
  });
}

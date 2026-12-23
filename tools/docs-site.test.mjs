import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import test from "node:test";

const script = fileURLToPath(new URL("./docs-site.mjs", import.meta.url));
const cspScript = fileURLToPath(new URL("./csp-hashes.mjs", import.meta.url));

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), "quill-docs-site-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, "docs"), { recursive: true });
  writeFileSync(join(root, "zensical.toml"), "[project]\nrepo_url = \"https://github.com/TheRuneForge/quill\"\n");
  writeFileSync(join(root, "README.md"), "# Home\n");
  writeFileSync(join(root, "docs", "architecture.md"), "# Architecture\n");
  return root;
}

function run(root, args) {
  return spawnSync(process.execPath, [script, ...args], { cwd: root, encoding: "utf8" });
}

test("docs site renders to its dedicated output directory", (t) => {
  const root = fixture(t);
  const result = run(root, []);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(readFileSync(join(root, "site-docs", "index.md"), "utf8"), "# Home\n");
  assert.equal(readFileSync(join(root, "site-docs", "architecture.md"), "utf8"), "# Architecture\n");
});

test("wiki output cannot traverse outside the working directory", (t) => {
  const root = fixture(t);
  const outside = join(dirname(root), `${basename(root)}-outside`);
  mkdirSync(outside, { recursive: true });
  const sentinel = join(outside, "keep.txt");
  writeFileSync(sentinel, "keep");
  t.after(() => rmSync(outside, { recursive: true, force: true }));

  const result = run(root, ["--wiki", `../${basename(root)}-outside`]);
  assert.notEqual(result.status, 0);
  assert.equal(readFileSync(sentinel, "utf8"), "keep");
});

test("CSP scan cannot traverse outside the working directory", (t) => {
  const root = fixture(t);
  const result = spawnSync(process.execPath, [cspScript, "../"], { cwd: root, encoding: "utf8" });
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /scan directory/);
});

test("output cannot follow a symbolic link", (t) => {
  const root = fixture(t);
  const outside = join(dirname(root), `${basename(root)}-linked`);
  mkdirSync(outside, { recursive: true });
  const sentinel = join(outside, "keep.txt");
  writeFileSync(sentinel, "keep");
  symlinkSync(outside, join(root, "linked-output"));
  t.after(() => rmSync(outside, { recursive: true, force: true }));

  const result = run(root, ["--wiki", "linked-output"]);
  assert.notEqual(result.status, 0);
  assert.equal(readFileSync(sentinel, "utf8"), "keep");
});

test("wiki output cannot replace a protected source directory", (t) => {
  const root = fixture(t);
  const sourcePage = join(root, "docs", "architecture.md");
  const result = run(root, ["--wiki", "docs"]);
  assert.notEqual(result.status, 0);
  assert.equal(readFileSync(sourcePage, "utf8"), "# Architecture\n");
});

test("wiki output cannot replace the theme overrides directory", (t) => {
  const root = fixture(t);
  mkdirSync(join(root, "overrides"));
  const sentinel = join(root, "overrides", "main.html");
  writeFileSync(sentinel, "theme");
  const result = run(root, ["--wiki", "overrides"]);
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /must not overlap source directories/);
  assert.equal(readFileSync(sentinel, "utf8"), "theme");
});

test("wiki output cannot replace any directory that Git tracks", (t) => {
  const root = fixture(t);
  mkdirSync(join(root, "custom-sources"));
  const sentinel = join(root, "custom-sources", "keep.txt");
  writeFileSync(sentinel, "keep");
  execFileSync("git", ["init", "-q"], { cwd: root });
  execFileSync("git", ["add", "custom-sources/keep.txt"], { cwd: root });
  const result = run(root, ["--wiki", "custom-sources"]);
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /tracked by Git/);
  assert.equal(readFileSync(sentinel, "utf8"), "keep");
});

test("a directory name is never read as a Git pathspec", (t) => {
  const root = fixture(t);
  const name = ":(exclude)*";
  mkdirSync(join(root, name));
  const sentinel = join(root, name, "keep.txt");
  writeFileSync(sentinel, "keep");
  execFileSync("git", ["init", "-q"], { cwd: root });
  execFileSync("git", ["--literal-pathspecs", "add", "--", `${name}/keep.txt`], { cwd: root });
  const result = run(root, ["--wiki", name]);
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /tracked by Git/);
  assert.equal(readFileSync(sentinel, "utf8"), "keep");
});

test("a failing Git check aborts instead of allowing the output to be replaced", (t) => {
  const root = fixture(t);
  mkdirSync(join(root, ".git"));
  mkdirSync(join(root, "custom-sources"));
  const sentinel = join(root, "custom-sources", "keep.txt");
  writeFileSync(sentinel, "keep");
  const result = run(root, ["--wiki", "custom-sources"]);
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /could not check the output directory against Git/);
  assert.equal(readFileSync(sentinel, "utf8"), "keep");
});

test("a directory inside a Git work tree is checked even without a .git entry of its own", (t) => {
  const parent = fixture(t);
  mkdirSync(join(parent, ".git"));
  const root = join(parent, "work");
  mkdirSync(join(root, "docs"), { recursive: true });
  writeFileSync(join(root, "zensical.toml"), "[project]\nrepo_url = \"https://github.com/TheRuneForge/quill\"\n");
  writeFileSync(join(root, "README.md"), "# Home\n");
  mkdirSync(join(root, "custom-sources"));
  const sentinel = join(root, "custom-sources", "keep.txt");
  writeFileSync(sentinel, "keep");
  const result = run(root, ["--wiki", "custom-sources"]);
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /could not check the output directory against Git/);
  assert.equal(readFileSync(sentinel, "utf8"), "keep");
});


test("site and wiki output resolve sponsor image URLs", (t) => {
  const root = fixture(t);
  const assets = join(root, "docs/assets/sponsors");
  mkdirSync(assets, { recursive: true });
  writeFileSync(join(assets, "company-light.svg"), "<svg/>\n");
  writeFileSync(join(assets, "company-dark.svg"), "<svg/>\n");
  writeFileSync(join(root, "README.md"), [
    "# Home",
    "<picture>",
    '  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/sponsors/company-dark.svg">',
    '  <img src="docs/assets/sponsors/company-light.svg" alt="Company sponsor">',
    "</picture>",
    "",
  ].join("\n"));

  const site = run(root, []);
  assert.equal(site.status, 0, site.stderr);
  const page = readFileSync(join(root, "site-docs/index.md"), "utf8");
  assert.match(page, /src="assets\/sponsors\/company-light\.svg"/);
  assert.match(page, /srcset="assets\/sponsors\/company-dark\.svg"/);
  assert.ok(existsSync(join(root, "site-docs/assets/sponsors/company-light.svg")));
  assert.ok(existsSync(join(root, "site-docs/assets/sponsors/company-dark.svg")));

  const wikiBuild = run(root, ["--wiki", "generated/wiki"]);
  assert.equal(wikiBuild.status, 0, wikiBuild.stderr);
  const wiki = readFileSync(join(root, "generated/wiki/Home.md"), "utf8");
  assert.match(wiki, /src="https:\/\/github\.com\/TheRuneForge\/quill\/blob\/main\/docs\/assets\/sponsors\/company-light\.svg"/);
  assert.match(wiki, /srcset="https:\/\/github\.com\/TheRuneForge\/quill\/blob\/main\/docs\/assets\/sponsors\/company-dark\.svg"/);
});

test("wiki navigation uses zensical.toml titles and stops at the end of the nav list", (t) => {
  const root = fixture(t);
  mkdirSync(join(root, "docs/eng"));
  writeFileSync(join(root, "docs/eng/README.md"), "# English\n");
  writeFileSync(join(root, "docs/extra.md"), "# Extra\n");
  writeFileSync(join(root, "zensical.toml"), [
    "[project]",
    'repo_url = "https://docs.example.com/quill-repo"',
    "nav = [",
    '  { "Start" = "index.md" },',
    "",
    '  { "System design" = "architecture.md" },',
    '  { "Overview" = "eng/README.md" },',
    '  "Broken entry without a target",',
    "]",
    "other = [",
    '  { "Extra" = "extra.md" },',
    "]",
    "",
  ].join("\n"));
  writeFileSync(join(root, "README.md"), "[Architecture](docs/architecture.md)\n");

  const result = run(root, ["--wiki", "generated/wiki"]);
  assert.equal(result.status, 0, result.stderr);
  const wiki = join(root, "generated/wiki");
  assert.equal(readFileSync(join(wiki, "_Sidebar.md"), "utf8"), [
    "- [Start](Home)",
    "- [System design](System-design)",
    "- [English: Overview](English-Overview)",
    "- [Källkod på GitHub](https://docs.example.com/quill-repo#readme)",
    "",
  ].join("\n"));
  assert.match(readFileSync(join(wiki, "Home.md"), "utf8"), /\[Architecture\]\(System-design\)/);
});

test("docs build reports a missing repo_url in zensical.toml", (t) => {
  const root = fixture(t);
  writeFileSync(join(root, "zensical.toml"), "[project]\nsite_name = \"Politiker Kontakt\"\n");
  const result = run(root, []);
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /repo_url is missing in zensical\.toml/);
});

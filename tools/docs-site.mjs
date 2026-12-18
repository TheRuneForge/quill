#!/usr/bin/env node
// Assembles the documentation from README.md, docker/README.md and docs/:
//
//   node tools/docs-site.mjs && .venv-docs/bin/zensical build    # the site, in site-docs/
//   node tools/docs-site.mjs --wiki <dir>         # the GitHub wiki, in <dir>
//
// README.md becomes the start page and docker/README.md the Docker page; docs/
// is included as it is, except docs/agents/, which is written for coding agents.
// docs/eng/ is the English mirror: eng/index.md mirrors README.md, eng/docker.md
// mirrors docker/README.md and the other pages keep the Swedish file names.
// Links between those files are rewritten to the pages they become, and links
// to anything else in the repo point to the file on GitHub, so every link works
// on the site and in the wiki. The repo address is repo_url in mkdocs.yml,
// and the page titles and their order come from nav there. The README line that
// links to the site itself ("**Dokumentation:** ...") is left out.
//
// The wiki is a one-way mirror: its pages are flat (Home, Docker and one page
// per nav title), with _Sidebar.md for the menu and _Footer.md saying where to
// make changes. .github/workflows/wiki.yml writes it on every push to main.
import {
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { execFileSync } from "node:child_process";
import { basename, dirname, isAbsolute, posix, relative, resolve, sep } from "node:path";


const isWithin = (parent, candidate) => {
  const rel = relative(parent, candidate);
  return rel !== "" && rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel);
};

const assertWithin = (path, root, label, allowRoot = false) => {
  const rel = relative(root, path);
  if ((rel === "" && !allowRoot) || rel === ".." || rel.startsWith(`..${sep}`) || isAbsolute(rel)) {
    throw new Error(`${label} must be within the current working directory`);
  }
};

const findExistingAncestor = (absolute, root, label, allowRoot = false) => {
  assertWithin(absolute, root, label, allowRoot);
  let existing = absolute;
  const missing = [];
  while (true) {
    try {
      return { canonicalExisting: realpathSync.native(existing), missing };
    } catch (error) {
      if (error.code !== "ENOENT" && error.code !== "ENOTDIR") throw error;
      const parent = dirname(existing);
      if (parent === existing) throw error;
      missing.unshift(basename(existing));
      existing = parent;
    }
  }
};

const resolveWithin = (root, candidate, label, allowRoot = false) => {
  if (candidate.split(/[\\/]/).includes("..")) {
    throw new Error(`${label} must not contain parent-directory segments`);
  }
  const absolute = resolve(root, candidate);
  assertWithin(absolute, root, label, allowRoot);
  let current = root;
  for (const component of relative(root, absolute).split(sep).filter(Boolean)) {
    current = resolve(current, component);
    try {
      if (lstatSync(current).isSymbolicLink()) {
        throw new Error(`${label} must not traverse symbolic links`);
      }
    } catch (error) {
      if (error.code !== "ENOENT" && error.code !== "ENOTDIR") throw error;
      break;
    }
  }
  const { canonicalExisting, missing } = findExistingAncestor(absolute, root, label, allowRoot);
  const canonicalRoot = realpathSync.native(root);
  const canonical = resolve(canonicalExisting, ...missing);
  assertWithin(canonical, canonicalRoot, label, allowRoot);
  if (relative(absolute, canonical) !== "") {
    throw new Error(`${label} must not traverse symbolic links`);
  }
  return canonical;
};

const wiki = process.argv[2] === "--wiki";
const outArg = wiki ? process.argv[3] : "site-docs";
if (!outArg?.trim()) throw new Error("usage: node tools/docs-site.mjs [--wiki <dir>]");
if (outArg.includes("\0")) throw new Error("output directory contains an invalid null byte");
const root = realpathSync.native(process.cwd());
const out = resolveWithin(root, outArg, "output directory");
if (existsSync(out) && !statSync(out).isDirectory()) {
  throw new Error("output path must be a directory");
}
// The source directories of the repo (mkdocs.yml sets custom_dir to
// "overrides"). Anything else Git tracks is refused further down.
const protectedRoots = [
  ".claude", ".git", ".github", "app", "docker", "docs", "infra", "kontakter",
  "migrations", "node_modules", "overrides", "scripts", "shared", "tools",
].flatMap((name) => {
  const absolute = resolve(root, name);
  return existsSync(absolute) ? [absolute, realpathSync.native(absolute)] : [absolute];
});
if (protectedRoots.some((path) => out === path || isWithin(out, path) || isWithin(path, out))) {
  throw new Error("output directory must not overlap source directories");
}
// The output directory is emptied before it is written, so it must not hold
// files that Git tracks. In a Git work tree a failing check aborts; outside one
// (no .git entry here or in any parent directory) there is nothing to check. The
// working directory can sit inside a work tree without a .git entry of its own, so
// the parents count too. --literal-pathspecs keeps a
// directory name such as ":(exclude)*" from being read as pathspec syntax.
// Git is looked up in fixed system directories, not through PATH.
const gitExecutable = ["/usr/bin/git", "/usr/local/bin/git", "/opt/homebrew/bin/git"].find((path) =>
  existsSync(path),
);
const insideWorkTree = (() => {
  for (let dir = root; ; dir = dirname(dir)) {
    if (existsSync(resolve(dir, ".git"))) return true;
    if (dirname(dir) === dir) return false;
  }
})();
if (insideWorkTree) {
  if (!gitExecutable) throw new Error("could not check the output directory against Git: git was not found");
  let tracked;
  try {
    tracked = execFileSync(gitExecutable, ["--literal-pathspecs", "ls-files", "--", relative(root, out)], {
      cwd: root,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    }).trim();
  } catch (error) {
    throw new Error(`could not check the output directory against Git: ${error.message}`);
  }
  if (tracked) throw new Error("output directory must not contain files tracked by Git");
}
const config = readFileSync("mkdocs.yml", "utf8");
const repoUrl = config.match(/^repo_url:\s*(\S+)\s*$/m)?.[1];
if (!repoUrl) throw new Error("repo_url is missing in mkdocs.yml");

// Site path -> title, from the simple top-level MkDocs nav list.
const titles = new Map();
let inNav = false;
for (const line of config.split("\n")) {
  if (!inNav) {
    if (line.trim() === "nav:") inNav = true;
    continue;
  }
  if (line.trim() === "") continue;
  if (!line.startsWith(" ") && !line.startsWith("	")) break;
  const item = line.trimStart();
  if (!item.startsWith("-")) continue;
  const separator = item.indexOf(":");
  if (separator < 0) continue;
  const title = item.slice(1, separator).trim();
  const file = item.slice(separator + 1).trim();
  if (!title || !file.endsWith(".md") || file.includes(" ") || file.includes("	") || file.includes("#")) continue;
  titles.set(file, title);
}
titles.set("index.md", "Home");

// Repo path -> path on the site.
const pages = new Map();
for (const [src, dst] of [
  ["README.md", "index.md"],
  ["docker/README.md", "docker.md"],
]) {
  if (existsSync(src)) pages.set(src, dst);
}
const walk = (dir) => {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = posix.join(dir, entry.name);
    if (path === "docs/agents" || entry.isSymbolicLink()) continue;
    if (entry.isDirectory()) walk(path);
    else if (entry.isFile()) pages.set(path, path.slice("docs/".length));
  }
};
if (existsSync("docs")) walk("docs");

// Wiki page names are flat: the nav title with spaces as hyphens. The English
// mirror in docs/eng/ gets an "English-" prefix so its pages never collide with
// the Swedish ones (both have a Home and a Docker page, for example).
const wikiName = (page) =>
  (page.startsWith("eng/") ? "English-" : "") +
  (titles.get(page) ?? posix.basename(page, ".md")).replace(/[\s/]+/g, "-");
const onWiki = (page) => page.endsWith(".md");

const link = (src, dst, target) => {
  if (/^([a-z]+:|#|\/)/i.test(target)) return target;
  const [path, anchor] = target.split("#", 2);
  const suffix = anchor === undefined ? "" : `#${anchor}`;
  const resolved = posix.normalize(posix.join(posix.dirname(src), path)).replace(/\/$/, "");
  const page = pages.get(resolved);
  if (page && !wiki) return posix.relative(posix.dirname(dst), page) + suffix;
  if (page && onWiki(page)) return wikiName(page) + suffix;
  return `${repoUrl}/blob/main/${resolved}${suffix}`;
};

const rewriteAsset = (src, dst, target) => {
  if (/^(?:[a-z]+:|#|\/)/i.test(target)) return target;
  const match = target.match(/^([^?#]*)([?#].*)?$/);
  const path = posix.normalize(posix.join(posix.dirname(src), match[1]));
  const page = pages.get(path);
  if (page && wiki) return `${repoUrl}/blob/main/${path}${match[2] ?? ""}`;
  return page ? posix.relative(posix.dirname(dst), page) + (match[2] ?? "") : target;
};

const rewrite = (src, dst, text) => {
  let fenced = false;
  return text
    .split("\n")
    .filter((line) => !(src === "README.md" && line.startsWith("**Dokumentation:**")))
    .map((line) => {
      if (/^\s*(```|~~~)/.test(line)) fenced = !fenced;
      if (fenced) return line;
      const markdown = line.replace(
        /(\]\()([^)\s]+)((?:\s+"[^"]*")?\))/g,
        (_, open, target, close) => open + link(src, dst, target) + close,
      );
      return markdown.replace(/\b(src|srcset)\s*=\s*"(.*?)"/gi, (_, attr, value) => {
        const rewritten = attr.toLowerCase() === "srcset" ? value.split(",").map((candidate) => {
          const [url, ...descriptor] = candidate.trim().split(/\s+/);
          return [rewriteAsset(src, dst, url), ...descriptor].join(" ");
        }).join(", ") : rewriteAsset(src, dst, value);
        return attr + "=\"" + rewritten + "\"";
      });
    })
    .join("\n");
};

rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });
let count = 0;
for (const [src, dst] of pages) {
  if (wiki && !onWiki(dst)) continue;
  const target = posix.join(out, wiki ? `${wikiName(dst)}.md` : dst);
  mkdirSync(posix.dirname(target), { recursive: true });
  if (src.endsWith(".md")) {
    writeFileSync(target, rewrite(src, dst, readFileSync(src, "utf8")));
  } else {
    cpSync(src, target);
  }
  count++;
}
if (wiki) {
  const menu = [...titles.keys()]
    .filter((page) => [...pages.values()].includes(page))
    .map((page) => {
      const title = page === "index.md" ? "Start" : titles.get(page);
      const label = page.startsWith("eng/") ? "English: " + title : title;
      return `- [${label}](${wikiName(page)})`;
    });
  writeFileSync(
    posix.join(out, "_Sidebar.md"),
    [...menu, `- [Källkod på GitHub](${repoUrl}#readme)`, ""].join("\n"),
  );
  writeFileSync(
    posix.join(out, "_Footer.md"),
    `Wikin speglas automatiskt från [repot](${repoUrl}) (\`README.md\`, \`docker/README.md\` och \`docs/\`) vid varje merge till \`main\`. Ändra där; ändringar här skrivs över.\n`,
  );
}
console.log(`${out}/: ${count} pages`);

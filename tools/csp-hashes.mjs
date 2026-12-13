#!/usr/bin/env node
import { createHash } from "node:crypto";
import { lstatSync, realpathSync, readdirSync, readFileSync } from "node:fs";
import { basename, dirname, isAbsolute, posix, relative, resolve, sep } from "node:path";

const root = realpathSync.native(process.cwd());
const scanArg = process.argv[2];
if (!scanArg?.trim()) throw new Error("scan directory is required");

const assertWithin = (path, allowedRoot) => {
  const prefix = allowedRoot.endsWith(sep) ? allowedRoot : allowedRoot + sep;
  if (path !== allowedRoot && !path.startsWith(prefix)) {
    throw new Error("scan directory must be within the current working directory");
  }
};

const rejectSymlinkComponents = (absolute) => {
  let current = root;
  for (const component of relative(root, absolute).split(sep).filter(Boolean)) {
    current = resolve(current, component);
    try {
      if (lstatSync(current).isSymbolicLink()) {
        throw new Error("scan directory must not traverse symbolic links");
      }
    } catch (error) {
      if (error.code !== "ENOENT" && error.code !== "ENOTDIR") throw error;
      break;
    }
  }
};

const findExistingAncestor = (absolute) => {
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

const resolveWithin = (candidate) => {
  if (typeof candidate !== "string" || !candidate.trim() || isAbsolute(candidate) || candidate.split(/[\\/]/).includes("..")) {
    throw new Error("scan directory must be within the current working directory and must not contain parent-directory segments");
  }
  const absolute = resolve(root, candidate);
  assertWithin(absolute, root);
  rejectSymlinkComponents(absolute);
  const { canonicalExisting, missing } = findExistingAncestor(absolute);
  const canonical = resolve(canonicalExisting, ...missing);
  assertWithin(canonical, realpathSync.native(root));
  if (relative(absolute, canonical) !== "") {
    throw new Error("scan directory must not traverse symbolic links");
  }
  return canonical;
};

const skipAttributeSeparators = (attributes, index) => {
  while (index < attributes.length && (/\s/.test(attributes[index]) || attributes[index] === "/")) {
    index++;
  }
  return index;
};

const readAttributeNameEnd = (attributes, start) => {
  let end = start;
  while (end < attributes.length && !/[\s=/>]/.test(attributes[end])) end++;
  return end;
};

const skipAttributeValue = (attributes, index) => {
  while (index < attributes.length && /\s/.test(attributes[index])) index++;
  if (attributes[index] !== "=") return index;
  index++;
  while (index < attributes.length && /\s/.test(attributes[index])) index++;
  const quote = attributes[index];
  if (quote === '"' || quote === "'") {
    index++;
    while (index < attributes.length && attributes[index] !== quote) index++;
    return index < attributes.length ? index + 1 : index;
  }
  while (index < attributes.length && !/[\s>]/.test(attributes[index])) index++;
  return index;
};

const hasSrcAttribute = (attributes) => {
  let index = 0;
  while (index < attributes.length) {
    index = skipAttributeSeparators(attributes, index);
    if (index >= attributes.length) break;
    const nameEnd = readAttributeNameEnd(attributes, index);
    if (nameEnd === index) {
      index++;
      continue;
    }
    if (attributes.slice(index, nameEnd).toLowerCase() === "src") return true;
    index = skipAttributeValue(attributes, nameEnd);
  }
  return false;
};
function advanceQuotedValue(character, state) {
  if (character === state.quote) state.quote = null;
  return false;
}

function advanceUnquotedValue(character, state) {
  if (character === ">") {
    state.unquotedValue = false;
    return true;
  }
  if (/\s/.test(character)) {
    state.unquotedValue = false;
    return null;
  }
  return false;
}

function advanceAwaitingValue(character, state) {
  if (/\s/.test(character)) return false;
  state.awaitingValue = false;
  if (character === "\"" || character === "'") {
    state.quote = character;
    return false;
  }
  if (character === ">") return true;
  state.unquotedValue = true;
  return false;
}

function advanceOpeningTagState(character, state) {
  if (state.quote !== null) return advanceQuotedValue(character, state);
  if (state.unquotedValue) {
    const result = advanceUnquotedValue(character, state);
    if (result !== null) return result;
  }
  if (state.awaitingValue) return advanceAwaitingValue(character, state);
  if (character === "=") {
    state.awaitingValue = true;
    return false;
  }
  return character === ">";
}

function findOpeningTagEnd(html, start) {
  const state = { quote: null, awaitingValue: false, unquotedValue: false };
  for (let index = start; index < html.length; index++) {
    if (advanceOpeningTagState(html[index], state)) return index;
  }
  return -1;
}

function* inlineScriptBodies(html) {
  const openingTags = /<script(?=[\s/>])/gi;
  let cursor = 0;
  while (true) {
    openingTags.lastIndex = cursor;
    const match = openingTags.exec(html);
    if (!match) return;
    const commentStart = html.indexOf("<!--", cursor);
    if (commentStart >= 0 && commentStart < match.index) {
      const commentEnd = html.indexOf("-->", commentStart + 4);
      if (commentEnd < 0) return;
      cursor = commentEnd + 3;
      continue;
    }
    const attributesStart = match.index + match[0].length;
    const openingTagEnd = findOpeningTagEnd(html, attributesStart);
    if (openingTagEnd < 0) {
      cursor = attributesStart;
      continue;
    }
    const closingTag = /<\/script(?=[\s>])/gi;
    closingTag.lastIndex = openingTagEnd + 1;
    const closingMatch = closingTag.exec(html);
    if (!closingMatch) return;
    yield {
      attributes: html.slice(attributesStart, openingTagEnd),
      code: html.slice(openingTagEnd + 1, closingMatch.index),
    };
    cursor = closingTag.lastIndex;
  }
}

const scanRoot = resolveWithin(scanArg);
const hashes = new Set();
const scan = (dir) => {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = posix.join(dir, entry.name);
    if (entry.isDirectory()) scan(path);
    else if (entry.isFile() && path.endsWith(".html")) {
      for (const { attributes, code } of inlineScriptBodies(readFileSync(path, "utf8"))) {
        if (!hasSrcAttribute(attributes) && code) hashes.add("'sha256-" + createHash("sha256").update(code).digest("base64") + "'");
      }
    }
  }
};
scan(scanRoot);
console.log([...hashes].sort((a, b) => a.localeCompare(b)).join(" "));

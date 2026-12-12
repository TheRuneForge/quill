#!/usr/bin/env node
// Fails if a tracked file contains an e-mail address outside the reserved
// example domains (RFC 2606: example.com/.net/.org, .example, .test, .invalid,
// .localhost). Real addresses are data, and data never goes in this repo.
//
//   node tools/check-addresses.mjs
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";

const ADDRESS = /[A-Za-z0-9._%+-]+@([A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+)/g;
const RESERVED = /(?:^|\.)(?:example\.(?:com|net|org)|example|test|invalid|localhost)$/i;
// Package versions and filenames look like addresses but are not.
// A v-prefixed release tag is excluded only in an owner/action reference.
const NOT_AN_ADDRESS = /^(?:\d+(?:\.\d+)*|[a-z]+\.(?:js|ts|mjs|json))$/i;

const files = execFileSync("git", ["ls-files", "-z"], { encoding: "utf8" })
  .split("\0")
  .filter(
    (path) => path && !/(?:^|\/)(?:package-lock\.json|pnpm-lock\.yaml|bun\.lock)$/.test(path),
  );

const found = [];

function findUrlPrefix(line, matchIndex) {
  const token = line.slice(0, matchIndex).split(/[\s"\x27\x60<>]/).pop() ?? "";
  return token.match(/(?:^|[=(\x5B])([a-z][a-z0-9+.-]*:\/\/.*)$/i)?.[1] ?? null;
}

function isRecognizedUrlHost(host) {
  if (host === "localhost") return true;
  if (host.startsWith("[") && host.endsWith("]")) {
    return /^[0-9a-f:.]+$/i.test(host.slice(1, -1));
  }
  if (!host.includes(".")) return false;
  return host.split(".").every((label) => /^[a-z0-9-]+$/i.test(label));
}

function isPortDelimitedAddress(authorityHost) {
  const hostEnd = authorityHost.startsWith("[")
    ? authorityHost.indexOf("]") + 1
    : authorityHost.indexOf(":");
  if (hostEnd <= 0 || authorityHost[hostEnd] !== ":") return false;

  const host = authorityHost.slice(0, hostEnd);
  const portTail = authorityHost.slice(hostEnd + 1);
  const separator = portTail.match(/^\d+[,&;]/);
  if (!separator || !isRecognizedUrlHost(host)) return false;

  const remainder = portTail.slice(separator[0].length);
  return remainder === "" || /^[\w-]+=[\w.%+-]*$/i.test(remainder);
}

function isUrlAuthorityAddress(line, matchIndex, urlPrefix) {
  const urlStart = matchIndex - urlPrefix.length;
  const authorityStart = urlStart + urlPrefix.indexOf("://") + 3;
  const scheme = urlPrefix.slice(0, urlPrefix.indexOf("://")).toLowerCase();
  const authorityDelimiter = scheme === "http" || scheme === "https" ? /[/?#\\]/ : /[/?#]/;
  const authorityEndOffset = line.slice(authorityStart).search(authorityDelimiter);
  const authorityEnd = authorityEndOffset < 0 ? line.length : authorityStart + authorityEndOffset;
  const authorityPrefix = line.slice(authorityStart, matchIndex);
  const authorityHost = authorityPrefix.slice(authorityPrefix.lastIndexOf("@") + 1);
  return matchIndex < authorityEnd && !isPortDelimitedAddress(authorityHost);
}

function isActionReference(domain, line, matchIndex) {
  return /^v\d+(?:\.\d+)*$/i.test(domain) &&
    /(?:^|[\s"\x27\x60(\x5B])[A-Za-z0-9_.-]+\/(?:[A-Za-z0-9_.-]+\/)*$/.test(
      line.slice(0, matchIndex),
    );
}

function isAllowedAddressDomain(domain, line, matchIndex) {
  return RESERVED.test(domain) || NOT_AN_ADDRESS.test(domain) || isActionReference(domain, line, matchIndex);
}

function checkAddressLine(path, line, index) {
  for (const match of line.matchAll(ADDRESS)) {
    const urlPrefix = findUrlPrefix(line, match.index);
    if (urlPrefix && isUrlAuthorityAddress(line, match.index, urlPrefix)) continue;

    const domain = match[1].replace(/\.$/, "");
    if (isAllowedAddressDomain(domain, line, match.index)) continue;
    found.push(path + ":" + (index + 1) + ": " + match[0]);
  }
}

for (const path of files) {
  let text;
  try {
    text = readFileSync(path, "utf8");
  } catch {
    continue;
  }
  if (text.includes("\0")) continue; // binary
  text.split("\n").forEach((line, index) => checkAddressLine(path, line, index));
}

if (found.length) {
  console.error(`E-postadresser utanför exempeldomänerna (${found.length}):\n${found.join("\n")}`);
  console.error("Använd example.com, .example eller .test i kod, tester och dokumentation.");
  process.exit(1);
}
console.log(`Inga riktiga e-postadresser i ${files.length} filer.`);

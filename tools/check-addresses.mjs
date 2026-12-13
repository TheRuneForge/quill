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

function isRecognizedUrlHost(host) {
  if (host === "localhost") return true;
  if (host.startsWith("[") && host.endsWith("]")) {
    return /^[0-9a-f:.]+$/i.test(host.slice(1, -1));
  }
  if (!host.includes(".")) return false;
  return host.split(".").every((label) => /^[a-z0-9-]+$/i.test(label));
}

function isPortDelimitedAddress(authorityPrefix) {
  const hostAndPort = authorityPrefix.slice(authorityPrefix.lastIndexOf("@") + 1);
  const hostEnd = hostAndPort.startsWith("[")
    ? hostAndPort.indexOf("]") + 1
    : hostAndPort.indexOf(":");
  if (hostEnd <= 0 || hostAndPort[hostEnd] !== ":") return false;

  const host = hostAndPort.slice(0, hostEnd);
  const portTail = hostAndPort.slice(hostEnd + 1);
  const separator = portTail.match(/^\d+[,&;]/);
  if (!separator) return false;

  const remainder = portTail.slice(separator[0].length);
  const keyValueTail = /^[\w-]+=[\w.%+-]*$/i.test(remainder);
  const singleLabelHost = /^[a-z0-9-]+$/i.test(host);
  const recognizedHost = isRecognizedUrlHost(host);
  if (!recognizedHost && !(singleLabelHost && keyValueTail)) return false;
  return keyValueTail || (remainder === "" && recognizedHost);
}

function findUserInfoMaskRange(line, urlMatch) {
  const authorityStart = urlMatch.index + urlMatch[0].length;
  const scheme = urlMatch[0].slice(0, urlMatch[0].indexOf("://")).toLowerCase();
  const authorityDelimiter = scheme === "http" || scheme === "https"
    ? /[/?#\\\s"'\x60(){}\x5B\x5D<>]/
    : /[/?#\s"'\x60(){}\x5B\x5D<>]/;
  const authorityEndOffset = line.slice(authorityStart).search(authorityDelimiter);
  const authorityEnd = authorityEndOffset < 0 ? line.length : authorityStart + authorityEndOffset;
  const authority = line.slice(authorityStart, authorityEnd);
  const credentialSeparator = authority.lastIndexOf("@");
  if (credentialSeparator < 0) return null;

  const portDelimitedAddress = [...authority.matchAll(ADDRESS)].find((match) =>
    isPortDelimitedAddress(authority.slice(0, match.index)),
  );
  if (portDelimitedAddress) {
    return { start: authorityStart, end: authorityStart + portDelimitedAddress.index };
  }
  return { start: authorityStart, end: authorityStart + credentialSeparator + 1 };
}

function maskUrlUserInfo(line) {
  const ranges = [];
  const urlPrefixes = /\b[a-z][a-z0-9+.-]{0,31}:\/\//gi;
  for (const urlMatch of line.matchAll(urlPrefixes)) {
    const range = findUserInfoMaskRange(line, urlMatch);
    if (range) ranges.push(range);
  }

  let masked = line;
  ranges.sort((left, right) => right.start - left.start);
  for (const range of ranges) {
    masked =
      masked.slice(0, range.start) +
      " ".repeat(range.end - range.start) +
      masked.slice(range.end);
  }
  return masked;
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
  const scanText = maskUrlUserInfo(line);
  for (const match of scanText.matchAll(ADDRESS)) {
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

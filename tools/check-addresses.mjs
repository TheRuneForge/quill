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
for (const path of files) {
  let text;
  try {
    text = readFileSync(path, "utf8");
  } catch {
    continue;
  }
  if (text.includes("\0")) continue; // binary
  text.split("\n").forEach((line, index) => {
    for (const match of line.matchAll(ADDRESS)) {
      // user:password@host in a URL; a bare colon (mailto:name@host, Email:name@host) is no such thing.
      // Only the token that touches the match counts, so a JSON line with a URL elsewhere is still checked.
      // A port followed by ?query or #fragment (host:3000?mail=...) is not a password.
      const token = line.slice(0, match.index).split(/[\s"\x27\x60<>]/).pop() ?? "";
      const urlPrefix = token.match(/(?:^|[=(\x5B])([a-z][a-z0-9+.-]*:\/\/.*)$/i)?.[1];
      if (urlPrefix) {
        const urlStart = match.index - urlPrefix.length;
        const authorityStart = urlStart + urlPrefix.indexOf("://") + 3;
        const scheme = urlPrefix.slice(0, urlPrefix.indexOf("://")).toLowerCase();
        const authorityDelimiter = scheme === "http" || scheme === "https" ? /[/?#\\]/ : /[/?#]/;
        const authorityEndOffset = line.slice(authorityStart).search(authorityDelimiter);
        const authorityEnd = authorityEndOffset < 0 ? line.length : authorityStart + authorityEndOffset;
        const authorityPrefix = line.slice(authorityStart, match.index);
        // Punctuation after a port separates a following address from URL userinfo.
        const authorityHost = authorityPrefix.slice(authorityPrefix.lastIndexOf("@") + 1);
        const hostPortTail = /^(?:localhost|(?:[A-Za-z0-9-]+\.)+[A-Za-z0-9-]+|\[[^\]]+\]):\d+[,&;](?:[A-Za-z0-9_-]+=[A-Za-z0-9._%+-]*)?$/i.test(authorityHost);
        if (match.index < authorityEnd && !hostPortTail) continue;
      }
      const domain = match[1].replace(/\.$/, "");
      const actionReference = /^v\d+(?:\.\d+)*$/i.test(domain) &&
        /(?:^|[\s"'`(\[])[A-Za-z0-9_.-]+\/(?:[A-Za-z0-9_.-]+\/)*$/.test(
          line.slice(0, match.index),
        );
      if (!RESERVED.test(domain) && !NOT_AN_ADDRESS.test(domain) && !actionReference)
        found.push(`${path}:${index + 1}: ${match[0]}`);
    }
  });
}

if (found.length) {
  console.error(`E-postadresser utanför exempeldomänerna (${found.length}):\n${found.join("\n")}`);
  console.error("Använd example.com, .example eller .test i kod, tester och dokumentation.");
  process.exit(1);
}
console.log(`Inga riktiga e-postadresser i ${files.length} filer.`);

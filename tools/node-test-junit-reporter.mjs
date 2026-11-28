// node:test reporter that writes each test run's JUnit report to its own file
// in <repo>/node-test-results, so CI can upload the results to Mergify Test
// Engine. CI loads it through NODE_OPTIONS next to the spec reporter.
//
// The built-in `junit` reporter puts top-level tests directly under
// <testsuites>, which Mergify rejects ("no testsuites or testsuite tag
// found"). This reporter always groups the test cases of a file in one
// <testsuite>. The output directory is fixed (and ignored by Git) and the file
// name only holds the process id, so no externally supplied value reaches a
// file path.
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { Transform } from "node:stream";
import { fileURLToPath } from "node:url";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const outputDir = join(repoRoot, "node-test-results");

// XML 1.0 allows tab, line feed, carriage return and the ranges below.
const isXmlCharacter = (code) =>
  code === 0x9 || code === 0xa || code === 0xd ||
  (code >= 0x20 && code <= 0xd7ff) ||
  (code >= 0xe000 && code <= 0xfffd) ||
  (code >= 0x10000 && code <= 0x10ffff);

const XML_ENTITIES = new Map([["&", "&amp;"], ["<", "&lt;"], [">", "&gt;"], ['"', "&quot;"]]);

// Characters that are not allowed in XML 1.0 are replaced, the rest escaped.
const escapeXml = (value) =>
  Array.from(String(value ?? ""), (char) =>
    XML_ENTITIES.get(char) ?? (isXmlCharacter(char.codePointAt(0)) ? char : "\uFFFD"),
  ).join("");

const seconds = (details) => ((details?.duration_ms ?? 0) / 1000).toFixed(6);

export function toJunit(cases) {
  const files = new Map();
  for (const testCase of cases) {
    if (!files.has(testCase.file)) files.set(testCase.file, []);
    files.get(testCase.file).push(testCase);
  }
  const lines = ['<?xml version="1.0" encoding="utf-8"?>', "<testsuites>"];
  for (const [file, group] of files) {
    const failures = group.filter((c) => c.failure).length;
    const skipped = group.filter((c) => c.skipped).length;
    const time = group.reduce((sum, c) => sum + Number(c.time), 0).toFixed(6);
    lines.push(
      `\t<testsuite name="${escapeXml(file)}" tests="${group.length}" failures="${failures}" skipped="${skipped}" time="${time}">`,
    );
    for (const c of group) {
      const attributes = `name="${escapeXml(c.name)}" time="${c.time}" classname="${escapeXml(file)}" file="${escapeXml(file)}"`;
      if (c.failure) {
        lines.push(
          `\t\t<testcase ${attributes}>`,
          `\t\t\t<failure message="${escapeXml(c.failure.message)}">${escapeXml(c.failure.stack)}</failure>`,
          "\t\t</testcase>",
        );
      } else if (c.skipped) {
        lines.push(`\t\t<testcase ${attributes}>`, "\t\t\t<skipped/>", "\t\t</testcase>");
      } else {
        lines.push(`\t\t<testcase ${attributes}/>`);
      }
    }
    lines.push("\t</testsuite>");
  }
  lines.push("</testsuites>", "");
  return lines.join("\n");
}

// What a result event means for the report, or null when it is not a test
// case of its own. A suite counts only for a failure of its own (for example a
// throwing hook) or when it is skipped as a whole, because its children never
// run then; "subtestsFailed" merely aggregates the children.
function classify(type, data) {
  const error = data.details?.error;
  // Node reports an empty directive ({ skip: "" }) as an empty string, so the
  // directive is tested for presence. Skipped and "todo" tests never fail.
  const skipped = data.skip !== undefined || data.todo !== undefined;
  if (data.details?.type === "suite") {
    const aggregate = type === "test:fail" && error?.failureType === "subtestsFailed";
    if (aggregate || (type === "test:pass" && !skipped)) return null;
  }
  const failed = type === "test:fail" && !skipped;
  return {
    skipped,
    failure: failed
      ? {
          message: error?.cause?.message ?? error?.message ?? "test failed",
          stack: error?.cause?.stack ?? error?.stack ?? "",
        }
      : null,
  };
}

// A Transform (rather than a generator) because the reporter produces no
// output on stdout: it only writes its report file when the run ends.
export default function junitPerRun() {
  const cases = [];
  const path = [];
  return new Transform({
    writableObjectMode: true,
    transform({ type, data }, _encoding, callback) {
      if (type === "test:start") {
        path[data.nesting] = data.name;
        path.length = data.nesting + 1;
      } else if (type === "test:pass" || type === "test:fail") {
        const result = classify(type, data);
        if (result) {
          const file = data.file ? relative(repoRoot, data.file) : "unknown";
          cases.push({
            name: [...path.slice(0, data.nesting), data.name].join(" > "),
            file,
            time: seconds(data.details),
            ...result,
          });
        }
      }
      callback();
    },
    flush(callback) {
      try {
        mkdirSync(outputDir, { recursive: true });
        writeFileSync(join(outputDir, `junit-${process.pid}.xml`), toJunit(cases));
        callback();
      } catch (error) {
        callback(error);
      }
    },
  });
}

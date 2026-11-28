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
import { fileURLToPath } from "node:url";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const outputDir = join(repoRoot, "node-test-results");

// Characters that are not allowed in XML 1.0 are replaced, the rest escaped.
const escapeXml = (value) =>
  String(value ?? "")
    .replace(/[^\u0009\u000A\u000D -퟿-�\u{10000}-\u{10FFFF}]/gu, "�")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");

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

export default async function* junitPerRun(source) {
  const cases = [];
  const path = [];
  for await (const event of source) {
    const { type, data } = event;
    if (type === "test:start") {
      path[data.nesting] = data.name;
      path.length = data.nesting + 1;
    } else if (type === "test:pass" || type === "test:fail") {
      const error = data.details?.error;
      const directive = data.skip !== undefined || data.todo !== undefined;
      // A suite is only reported for a failure of its own (for example a
      // throwing hook) or when it is skipped as a whole, because its children
      // never run then; "subtestsFailed" merely aggregates its children.
      if (data.details?.type === "suite" && (type === "test:pass" ? !directive : error?.failureType === "subtestsFailed")) continue;
      const file = data.file ? relative(repoRoot, data.file) : "unknown";
      // TODO and skipped tests never count as failures, whatever Node emits.
      // Node reports an empty directive ({ skip: "" }) as an empty string, so
      // the directive is tested for presence.
      const skipped = directive;
      cases.push({
        name: [...path.slice(0, data.nesting), data.name].join(" > "),
        file,
        time: seconds(data.details),
        skipped,
        failure:
          type === "test:fail" && !skipped
            ? {
                message: error?.cause?.message ?? error?.message ?? "test failed",
                stack: error?.cause?.stack ?? error?.stack ?? "",
              }
            : null,
      });
    }
  }
  mkdirSync(outputDir, { recursive: true });
  writeFileSync(join(outputDir, `junit-${process.pid}.xml`), toJunit(cases));
}

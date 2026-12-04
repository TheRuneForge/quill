import { readFileSync } from "node:fs";

// wrangler.jsonc keeps its comments on lines of their own (see the top of that
// file), so removing those lines leaves plain JSON.
export function readJsonc(url: URL): any {
  const text = readFileSync(url, "utf8");
  return JSON.parse(
    text
      .split("\n")
      .filter((line) => !line.trim().startsWith("//"))
      .join("\n"),
  );
}

export const wranglerConfigUrl = new URL("../../wrangler.jsonc", import.meta.url);

import { readFileSync } from "node:fs";

type Enabled = { enabled?: boolean };
type Observability = Enabled & {
  logs?: Enabled;
  traces?: Enabled;
  issues?: Enabled;
  redact_query_string?: boolean;
};

export interface WranglerConfig {
  name?: string;
  assets?: { run_worker_first?: string[] };
  observability?: Observability;
  d1_databases?: { binding: string }[];
  kv_namespaces?: { binding: string }[];
  queues?: {
    producers?: { binding: string }[];
    consumers?: { queue: string }[];
  };
  durable_objects?: { bindings?: { name: string }[] };
  r2_buckets?: { binding: string }[];
  routes?: { pattern: string }[];
  triggers?: { crons?: string[] };
  previews?: {
    cache?: Enabled;
    observability?: Observability;
    [key: string]: unknown;
  };
  vars?: Record<string, unknown>;
  workers_dev?: boolean;
  preview_urls?: boolean;
}

// wrangler.jsonc keeps its comments on lines of their own (see the top of that
// file), so removing those lines leaves plain JSON.
export function readJsonc(url: URL): WranglerConfig {
  const text = readFileSync(url, "utf8");
  const parsed: unknown = JSON.parse(
    text
      .split("\n")
      .filter((line) => !line.trim().startsWith("//"))
      .join("\n"),
  );
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    throw new TypeError("wrangler.jsonc must contain a JSON object");
  }
  return parsed as WranglerConfig;
}

export const wranglerConfigUrl = new URL("../../wrangler.jsonc", import.meta.url);

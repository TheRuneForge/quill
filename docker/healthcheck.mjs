// Container health check. The image has no curl, so Node asks. wrangler listens on the
// port docker/entrypoint.sh wrote to /tmp/wrangler-port: PORT can come from
// /data/settings.env, which only the entrypoint reads, so this process cannot see it
// in its own environment.
import { readFileSync } from "node:fs";

let port = "8787";
try {
  port = readFileSync("/tmp/wrangler-port", "utf8").trim() || port;
} catch {
  // The entrypoint has not started wrangler yet: fall back to the default port.
}
const path = process.argv[2] ?? "/";
try {
  const response = await fetch(`http://127.0.0.1:${port}${path}`, { signal: AbortSignal.timeout(4000) });
  process.exit(response.ok ? 0 : 1);
} catch {
  process.exit(1);
}

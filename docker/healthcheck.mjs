// Container health check. The image has no curl, so Node asks. wrangler listens on the
// port docker/entrypoint.sh wrote to /tmp/wrangler-port: PORT can come from
// /data/settings.env, which only the entrypoint reads, so this process cannot see it
// in its own environment. The request goes to the loopback address with a fixed path,
// and node:http is used because fetch refuses some ports (6000, for one).
import { readFileSync } from "node:fs";
import http from "node:http";

// Startsidan leder till guiden tills installationen är klar, så fråga en sida som alltid svarar.
const PATH = "/api/config";

let port = 8787;
try {
  const written = Number(readFileSync("/tmp/wrangler-port", "utf8").trim());
  if (Number.isInteger(written) && written >= 1 && written <= 65535) port = written;
} catch {
  // The entrypoint has not started wrangler yet: use the default port.
}

// A redirect is not a healthy answer: only a 2xx status from the path itself counts.
const request = http.get({ host: "127.0.0.1", port, path: PATH, timeout: 4000 }, (response) => {
  response.resume();
  process.exitCode = response.statusCode >= 200 && response.statusCode < 300 ? 0 : 1;
});
request.on("timeout", () => request.destroy());
request.on("error", () => {
  process.exitCode = 1;
});

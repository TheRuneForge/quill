// Stands in for the Worker's cloudflare:sockets binding, which Node does not have.
// A plain module so that it loads the same with and without a TypeScript loader.
export function connect() {
  throw new Error("unexpected socket");
}

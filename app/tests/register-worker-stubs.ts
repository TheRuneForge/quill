import { registerHooks } from "node:module";

// Node does not resolve the Worker's extensionless imports or socket binding. The
// stubs are real plain modules: tsx cannot load data: URLs and does not load
// short-circuited .ts files on every Node version.
const stub = (name: string) => ({ url: new URL(name, import.meta.url).href, shortCircuit: true });
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === "cloudflare:sockets") return stub("./stub-cloudflare-sockets.mjs");
    if (specifier === "./rate-limiter") return stub("./stub-rate-limiter.mjs");
    try {
      return nextResolve(specifier, context);
    } catch (error) {
      if (specifier.startsWith(".") && !/\.[a-z]+$/i.test(specifier))
        return nextResolve(`${specifier}.ts`, context);
      throw error;
    }
  },
});

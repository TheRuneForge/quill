import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import test from "node:test";
import { DatabaseSync } from "node:sqlite";

// Socket-bindningen finns bara i Workern.
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === "cloudflare:sockets")
      return { url: new URL("./stub-cloudflare-sockets.mjs", import.meta.url).href, shortCircuit: true };
    return nextResolve(specifier, context);
  },
});
const { setAccountDisabled } = await import("../src/auth.ts");
const { deleteAccount } = await import("../src/db.ts");

// Två administratörer som stänger av varandra samtidigt får inte lämna noll kvar.
function setup() {
  const db = new DatabaseSync(":memory:");
  const dir = new URL("../../infra/migrations/", import.meta.url);
  for (const file of readdirSync(dir).sort()) db.exec(readFileSync(new URL(file, dir), "utf8"));
  db.exec("PRAGMA foreign_keys = OFF");
  const columns = db.prepare("PRAGMA table_info(accounts)").all() as {
    name: string;
    type: string;
    notnull: number;
    dflt_value: unknown;
  }[];
  for (const id of ["a", "b"]) {
    const values: Record<string, string | number> = { id, email: `${id}@x.example`, is_admin: 1 };
    for (const c of columns)
      if (c.notnull && c.dflt_value === null && !(c.name in values))
        values[c.name] = /INT/i.test(c.type) ? 0 : `${c.name}-${id}`;
    const names = Object.keys(values);
    db.prepare(
      `INSERT INTO accounts (${names.join(",")}) VALUES (${names.map(() => "?").join(",")})`,
    ).run(...Object.values(values));
  }
  const prepare = (sql: string) => {
    let args: (string | number)[] = [];
    const statement = {
      bind(...values: (string | number)[]) {
        args = values;
        return statement;
      },
      first: () => Promise.resolve(db.prepare(sql).get(...args) ?? null),
      all: () => Promise.resolve({ results: db.prepare(sql).all(...args) }),
      run: () => Promise.resolve({ meta: { changes: Number(db.prepare(sql).run(...args).changes) } }),
    };
    return statement;
  };
  const env = {
    DB: {
      prepare,
      batch: async (statements: { run: () => Promise<unknown> }[]) => {
        const results = [];
        for (const s of statements) results.push(await s.run());
        return results;
      },
    },
    ATTACHMENTS: { delete: () => Promise.resolve() },
  } as unknown as import("../src/db").Env;
  const active = () =>
    Number(
      (
        db
          .prepare(
            "SELECT COUNT(*) AS n FROM accounts WHERE is_admin = 1 AND disabled = 0 AND deletion_requested_at IS NULL",
          )
          .get() as { n: number }
      ).n,
    );
  return { env, active };
}

for (const [name, act] of [
  ["disable", (env: import("../src/db").Env, id: string) => setAccountDisabled(env, id, true)],
  ["delete", (env: import("../src/db").Env, id: string) => deleteAccount(env, id)],
] as const)
  test(`concurrent ${name} of both administrators keeps one`, async () => {
    const { env, active } = setup();
    const results = await Promise.allSettled([act(env, "a"), act(env, "b")]);
    assert.equal(active(), 1);
    assert.equal(results.filter((r) => r.status === "rejected").length, 1);
  });

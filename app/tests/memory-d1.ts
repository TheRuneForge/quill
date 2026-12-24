import type { DatabaseSync } from "node:sqlite";

type Value = string | number | null;

/** Den del av D1:s gränssnitt som testerna behöver, ovanpå en SQLite-databas i minnet. */
export function memoryPrepare(db: DatabaseSync) {
  return (sql: string) => {
    let args: Value[] = [];
    const statement = {
      bind(...values: Value[]) {
        args = values;
        return statement;
      },
      first: () => Promise.resolve(db.prepare(sql).get(...args) ?? null),
      all: () => Promise.resolve({ results: db.prepare(sql).all(...args) }),
      run: () => Promise.resolve({ meta: { changes: Number(db.prepare(sql).run(...args).changes) } }),
    };
    return statement;
  };
}

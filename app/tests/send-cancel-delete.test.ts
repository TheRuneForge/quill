import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import test from "node:test";
import { DatabaseSync } from "node:sqlite";
import { findSendJobByIdempotencyKey, updateSendJobRate } from "../src/send";

// Kör avbryt och ta bort mot en riktig SQLite med appens migrationer.
function setup() {
  const db = new DatabaseSync(":memory:");
  const dir = new URL("../../infra/migrations/", import.meta.url);
  for (const file of readdirSync(dir).sort()) db.exec(readFileSync(new URL(file, dir), "utf8"));
  db.exec("PRAGMA foreign_keys = OFF");
  const insert = (table: string, values: Record<string, string | number | null>) => {
    // Kolumner som testet inte bryr sig om fylls med ett giltigt värde.
    const columns = db.prepare(`PRAGMA table_info(${table})`).all() as {
      name: string;
      type: string;
      notnull: number;
      dflt_value: unknown;
    }[];
    for (const c of columns)
      if (c.notnull && c.dflt_value === null && !(c.name in values))
        values[c.name] = /INT/i.test(c.type) ? 0 : "x";
    const names = Object.keys(values);
    db.prepare(
      `INSERT INTO ${table} (${names.join(",")}) VALUES (${names.map(() => "?").join(",")})`,
    ).run(...Object.values(values));
  };
  const prepare = (sql: string) => {
    let args: (string | number | null)[] = [];
    const statement = {
      bind(...values: (string | number | null)[]) {
        args = values;
        return statement;
      },
      first: async () => db.prepare(sql).get(...args) ?? null,
      all: async () => ({ results: db.prepare(sql).all(...args) }),
      run: async () => ({ meta: { changes: Number(db.prepare(sql).run(...args).changes) } }),
    };
    return statement;
  };
  const env = {
    DB: {
      prepare,
      batch: async (statements: { run: () => Promise<unknown> }[]) => {
        for (const s of statements) await s.run();
        return [];
      },
    },
    ATTACHMENTS: { delete: async () => {} },
  } as unknown as Parameters<typeof updateSendJobRate>[0];
  insert("send_jobs", {
    id: "job",
    account_id: "acc",
    letter_id: "letter",
    mail_credential_id: "cred",
    status: "sending",
    total_recipients: 2,
    idempotency_key: "key",
  });
  for (const email of ["a@x.example", "b@x.example"])
    insert("send_job_recipients", {
      send_job_id: "job",
      recipient_email: email,
      status: "queued",
      queued_at: 1,
    });
  const onItsWay = (email: string) =>
    insert("send_reservations", {
      send_job_id: "job",
      recipient_email: email,
      account_id: "acc",
      mail_credential_id: "cred",
      reserved_at: Date.now(),
      expires_at: Date.now() + 60_000,
    });
  const lookup = () => findSendJobByIdempotencyKey(env, "acc", "key");
  const act = (action: "cancel" | "delete") => updateSendJobRate(env, "acc", "job", { action });
  return { act, lookup, onItsWay };
}

test("cancelling before anything left the queue reaches nobody", async () => {
  const { act, lookup } = setup();
  await act("cancel");
  assert.equal((await lookup())?.reachedCount, 0);
});

test("a recipient that may be on its way still counts after cancelling", async () => {
  const { act, lookup, onItsWay } = setup();
  onItsWay("a@x.example");
  await act("cancel");
  assert.equal((await lookup())?.reachedCount, 1);
});

test("deleting a job that reached someone keeps the idempotency key", async () => {
  const { act, lookup, onItsWay } = setup();
  onItsWay("a@x.example");
  await act("cancel");
  await act("delete");
  const found = await lookup();
  assert.equal(found?.status, "cancelled");
  assert.equal(found?.reachedCount, 1);
});

test("deleting a job that reached nobody removes it", async () => {
  const { act, lookup } = setup();
  await act("cancel");
  await act("delete");
  assert.equal(await lookup(), null);
});

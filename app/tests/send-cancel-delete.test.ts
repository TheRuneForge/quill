import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import test from "node:test";
import { DatabaseSync } from "node:sqlite";
import { isTransientSmtpFailure, UncertainDeliveryError } from "../../shared/smtp-failure";
import {
  findSendJobByIdempotencyKey,
  recoverStaleQueuedRecipients,
  updateSendJobRate,
} from "../src/send";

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
        for (const s of statements) await s.run();
        return [];
      },
    },
    ATTACHMENTS: { delete: () => Promise.resolve() },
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
    db.prepare("UPDATE send_job_recipients SET attempted_at = ? WHERE recipient_email = ?").run(
      Date.now(),
      email,
    );
  const rows = () =>
    db.prepare("SELECT recipient_email, status FROM send_job_recipients ORDER BY 1").all() as {
      recipient_email: string;
      status: string;
    }[];
  const job = () => db.prepare("SELECT * FROM send_jobs").get() as Record<string, unknown>;
  const lookup = () => findSendJobByIdempotencyKey(env, "acc", "key");
  const act = (action: "cancel" | "delete") => updateSendJobRate(env, "acc", "job", { action });
  return { act, lookup, onItsWay, rows, job, env };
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

test("a delivery that never reported back is closed instead of sent again", async () => {
  const { onItsWay, rows, job, env } = setup();
  onItsWay("a@x.example");
  await recoverStaleQueuedRecipients(env, Date.now() + 3 * 60 * 60 * 1000);
  assert.deepEqual(
    rows().map((r) => r.status),
    ["bounce", "pending"],
  );
  assert.equal(job().bounce_count, 1);
});

test("the consumer claims a recipient before mailing and guards a finished job", () => {
  const queue = readFileSync(new URL("../src/send-queue.ts", import.meta.url), "utf8");
  assert.ok(queue.indexOf("await claimDelivery(") < queue.indexOf("await sendOneMail("));
  assert.match(queue, /if \(!\(err instanceof UncertainDeliveryError\)\)\s*await clearDeliveryMark/);
  assert.match(queue, /if \(!job \|\| !\["pending", "sending"\]\.includes\(job\.status\)\) return;/);
  assert.match(queue, /deleted_at IS NOT NULL\) THEN '' ELSE \?4 END/);
});

test("an unconfirmed delivery is never retried automatically", () => {
  assert.equal(isTransientSmtpFailure(new UncertainDeliveryError()), false);
  const smtp = readFileSync(new URL("../../shared/smtp.ts", import.meta.url), "utf8");
  assert.match(smtp, /write\(`\$\{stuffed\}[\s\S]{0,120}throw new UncertainDeliveryError\(\);/);
});

test("retrying skips a recipient that may already have the letter", async () => {
  const { act, onItsWay, rows, env } = setup();
  onItsWay("a@x.example");
  await act("cancel");
  // Bara omläggningen testas, så mailkontot och kön behöver finnas men inget mer.
  const credentials = env.DB.prepare.bind(env.DB);
  env.DB.prepare = ((sql: string) =>
    sql.includes("FROM mail_credentials")
      ? { bind: () => ({ first: () => Promise.resolve({ account_id: "acc", daily_cap: null }) }) }
      : sql.includes("FROM accounts")
        ? { bind: () => ({ first: () => Promise.resolve({ daily_send_cap: 0 }) }) }
        : credentials(sql)) as typeof env.DB.prepare;
  await act("retry");
  assert.deepEqual(
    rows().map((r) => r.status),
    ["cancelled", "pending"],
  );
});

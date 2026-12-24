import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import test from "node:test";
import { DatabaseSync } from "node:sqlite";
import { isTransientSmtpFailure, UncertainDeliveryError } from "../../shared/smtp-failure";
import { memoryPrepare } from "./memory-d1.ts";
import {
  findSendJobByIdempotencyKey,
  recoverStaleQueuedRecipients,
  releaseSendReservation,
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
  const prepare = memoryPrepare(db);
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
  insert("letters", { id: "letter", html_body: "<p>Hej</p>" });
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

// Bara omläggningen testas, så mailkontot och kön behöver finnas men inget mer.
function allowRetry(env: ReturnType<typeof setup>["env"]) {
  const credentials = env.DB.prepare.bind(env.DB);
  env.DB.prepare = ((sql: string) =>
    sql.includes("FROM mail_credentials")
      ? { bind: () => ({ first: () => Promise.resolve({ account_id: "acc", daily_cap: null }) }) }
      : sql.includes("FROM accounts")
        ? { bind: () => ({ first: () => Promise.resolve({ daily_send_cap: 0 }) }) }
        : credentials(sql)) as typeof env.DB.prepare;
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
  assert.match(queue, /attempted_at=CASE WHEN \?4 THEN NULL ELSE attempted_at END/);
  assert.match(queue, /prepare\(FINISH_JOB_SQL\)/);
  assert.match(queue, /deleted_at IS NOT NULL\) THEN '' ELSE \?4 END/);
});

test("an unconfirmed delivery is never retried automatically", () => {
  assert.equal(isTransientSmtpFailure(new UncertainDeliveryError()), false);
  const smtp = readFileSync(new URL("../../shared/smtp.ts", import.meta.url), "utf8");
  assert.match(smtp, /write\(`\$\{stuffed\}[\s\S]{0,120}throw new UncertainDeliveryError\(\);/);
});

test("retrying skips a recipient that may already have the letter", async () => {
  const { act, rows, env } = setup();
  // Påbörjad för länge sedan och aldrig rapporterad.
  await env.DB.prepare(
    "UPDATE send_job_recipients SET attempted_at = 1 WHERE recipient_email = 'a@x.example'",
  ).run();
  await act("cancel");
  allowRetry(env);
  await act("retry");
  // Den osäkra räknas som misslyckad och skickas inte om.
  assert.deepEqual(
    rows().map((r) => r.status),
    ["bounce", "pending"],
  );
});

test("a job with redacted content cannot be retried", async () => {
  const { act, rows, env } = setup();
  await act("cancel");
  await env.DB.prepare("UPDATE letters SET html_body = 'redacted:v1'").run();
  allowRetry(env);
  await assert.rejects(act("retry"), /har raderats/);
  assert.deepEqual(
    rows().map((r) => r.status),
    ["cancelled", "cancelled"],
  );
});

test("a stale delivery with an ok log is closed as sent and counted once", async () => {
  const { onItsWay, rows, job, env } = setup();
  onItsWay("a@x.example");
  await env.DB.prepare(
    "INSERT INTO send_log (id, send_job_id, account_id, recipient_email, status, sent_at) VALUES ('l', 'job', 'acc', 'a@x.example', 'ok', 1)",
  ).run();
  await recoverStaleQueuedRecipients(env, Date.now() + 3 * 60 * 60 * 1000);
  assert.deepEqual(
    rows().map((r) => r.status),
    ["ok", "pending"],
  );
  assert.equal(job().sent_count, 1);
  assert.equal(job().bounce_count, 0);
});

test("a deleted job is reported as deleted and not retryable", async () => {
  const { act, lookup, onItsWay } = setup();
  onItsWay("a@x.example");
  await act("cancel");
  assert.equal((await lookup())?.retryable, true);
  await act("delete");
  const found = await lookup();
  assert.equal(found?.deleted, true);
  assert.equal(found?.retryable, false);
});

test("a job left without anything to send is finished by the cron", async () => {
  const { job, env } = setup();
  await env.DB.prepare("UPDATE send_job_recipients SET status = 'ok'").run();
  await recoverStaleQueuedRecipients(env);
  assert.equal(job().status, "done");
  assert.equal(job().sent_count, 2);
});

test("an overtaken attempt does not release the new attempt's reservation", async () => {
  const { env } = setup();
  await env.DB.prepare(
    "UPDATE send_job_recipients SET status = 'queued', queued_at = 2 WHERE recipient_email = 'a@x.example'",
  ).run();
  await env.DB.prepare(
    "INSERT INTO send_reservations (send_job_id, recipient_email, account_id, mail_credential_id, reserved_at, expires_at) VALUES ('job', 'a@x.example', 'acc', 'cred', 1, 2)",
  ).run();
  const held = async () =>
    (await env.DB.prepare("SELECT COUNT(*) AS n FROM send_reservations").first<{ n: number }>())?.n;

  await releaseSendReservation(env, "job", "a@x.example", 1);
  assert.equal(await held(), 1);
  // Avbrutet medan ett annat försök levererar.
  await env.DB.prepare(
    "UPDATE send_job_recipients SET status = 'cancelled', queued_at = NULL, attempted_at = 3 WHERE recipient_email = 'a@x.example'",
  ).run();
  await releaseSendReservation(env, "job", "a@x.example", 1);
  assert.equal(await held(), 1);
  await env.DB.prepare(
    "UPDATE send_job_recipients SET status = 'queued', queued_at = 2, attempted_at = NULL WHERE recipient_email = 'a@x.example'",
  ).run();
  await releaseSendReservation(env, "job", "a@x.example", 2);
  assert.equal(await held(), 0);
});

test("a logged delivery does not count as still on its way", async () => {
  const { act, onItsWay, rows, env } = setup();
  onItsWay("a@x.example");
  await act("cancel");
  await env.DB.prepare(
    "INSERT INTO send_log (id, send_job_id, account_id, recipient_email, status, error, sent_at) VALUES ('l1', 'job', 'acc', 'a@x.example', 'ok', NULL, 1)",
  ).run();
  allowRetry(env);
  await act("retry");
  assert.equal(rows()[0].status, "ok");
});

test("retry is refused while a letter is on its way", async () => {
  const { act, onItsWay, rows, env } = setup();
  onItsWay("a@x.example");
  await act("cancel");
  allowRetry(env);
  await assert.rejects(act("retry"), /kan vara på väg/);
  assert.deepEqual(
    rows().map((r) => r.status),
    ["cancelled", "cancelled"],
  );
});

test("retrying does not resend a cancelled recipient that the log shows as delivered", async () => {
  const { act, rows, job, env } = setup();
  await env.DB.prepare(
    "INSERT INTO send_log (id, send_job_id, account_id, recipient_email, status, sent_at) VALUES ('l', 'job', 'acc', 'a@x.example', 'ok', 1)",
  ).run();
  await act("cancel");
  allowRetry(env);
  await act("retry");
  assert.deepEqual(
    rows().map((r) => r.status),
    ["ok", "pending"],
  );
  assert.equal(job().sent_count, 1);
});

test("retry is refused when only an uncertain delivery remains", async () => {
  const { act, lookup, env } = setup();
  await env.DB.prepare(
    "UPDATE send_job_recipients SET status = CASE recipient_email WHEN 'a@x.example' THEN 'bounce' ELSE 'ok' END, attempted_at = 1",
  ).run();
  await env.DB.prepare("UPDATE send_jobs SET status = 'done', bounce_count = 1, sent_count = 1").run();
  assert.equal((await lookup())?.retryable, false);
  allowRetry(env);
  await assert.rejects(act("retry"), /ingen att skicka till/);
});

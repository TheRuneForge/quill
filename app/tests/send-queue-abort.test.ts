import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import test, { type TestContext } from "node:test";
import type { SendJobMessage } from "../../shared/types.ts";
import type { Env } from "../src/db.ts";

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === "cloudflare:sockets") {
      return { url: new URL("./stub-cloudflare-sockets.mjs", import.meta.url).href, shortCircuit: true };
    }
    try {
      return nextResolve(specifier, context);
    } catch (error) {
      if (specifier.startsWith(".") && !/\.[a-z]+$/i.test(specifier))
        return nextResolve(`${specifier}.ts`, context);
      throw error;
    }
  },
});

const { handleSendQueue } = await import("../src/send-queue.ts");

function fixture(t: TestContext, status = "sending", reassign = false) {
  const sql = new DatabaseSync(":memory:");
  t.after(() => sql.close());
  sql.exec(`
    CREATE TABLE send_jobs (
      id TEXT, letter_id TEXT, mail_credential_id TEXT, intro_text TEXT, status TEXT, finished_at INTEGER,
      daily_limit INTEGER, next_daily_limit INTEGER, limit_switch_at INTEGER, account_id TEXT,
      sent_count INTEGER, bounce_count INTEGER, total_recipients INTEGER
    );
    CREATE TABLE send_job_recipients (
      send_job_id TEXT, status TEXT, error TEXT, recipient_email TEXT, queued_at INTEGER, subject TEXT
    );
    CREATE TABLE mail_credentials (id TEXT, provider TEXT, revoked_at INTEGER,
      smtp_host TEXT, smtp_port INTEGER, smtp_user TEXT, encrypted_password TEXT, from_address TEXT,
      oauth_access_token TEXT, oauth_refresh_token TEXT, oauth_token_expires_at INTEGER,
      account_id TEXT DEFAULT 'account', daily_cap INTEGER DEFAULT NULL);
    CREATE TABLE letters (id TEXT, html_body TEXT);
    CREATE TABLE letter_attachments (letter_id TEXT, filename TEXT, content_type TEXT, r2_key TEXT, mode TEXT);
    CREATE TABLE accounts (id TEXT, daily_send_cap INTEGER, disabled INTEGER);
    CREATE TABLE send_reservations (
      send_job_id TEXT, recipient_email TEXT, account_id TEXT, mail_credential_id TEXT,
      reserved_at INTEGER, expires_at INTEGER, PRIMARY KEY (send_job_id, recipient_email)
    );
    CREATE TABLE send_log (send_job_id TEXT, account_id TEXT, sent_at INTEGER, status TEXT);
    INSERT INTO send_job_recipients VALUES
      ('job', 'queued', NULL, 'person@example.com', 123, NULL),
      ('job', 'sent', NULL, 'sent@example.com', 123, NULL),
      ('other', 'queued', NULL, 'other@example.com', 123, NULL);
    INSERT INTO letters VALUES ('letter', '');
    INSERT INTO accounts VALUES ('account', 10, 0);
  `);
  sql.prepare("INSERT INTO send_jobs (id, letter_id, mail_credential_id, intro_text, status, finished_at, account_id, sent_count, bounce_count, total_recipients) VALUES ('job', 'letter', 'credential', NULL, ?, 123, 'account', 0, 0, 1)").run(status);
  const job = () => sql.prepare("SELECT status, finished_at FROM send_jobs").get()!;
  const errors = () => sql.prepare("SELECT error FROM send_job_recipients ORDER BY rowid").all().map((row) => row.error);
  const db = {
    prepare(query: string) {
      return {
        bind(...args: SQLInputValue[]) {
          return {
            async first() {
              if (reassign && query.includes("FROM mail_credentials")) {
                sql.exec("UPDATE send_jobs SET mail_credential_id = 'replacement' WHERE id = 'job'");
              }
              return sql.prepare(query).get(...args) ?? null;
            },
            async run() { return sql.prepare(query).run(...args); },
            async all() { return { results: sql.prepare(query).all(...args) }; },
          };
        },
      };
    },
    async batch(statements: Array<{ run(): Promise<unknown> }>) {
      sql.exec("BEGIN");
      try {
        for (const statement of statements) await statement.run();
        sql.exec("COMMIT");
      } catch (error) {
        sql.exec("ROLLBACK");
        throw error;
      }
    },
  };
  const env = {
    DB: db,
    ATTACHMENTS: { get: async () => null },
    RATE_LIMITER: {
      idFromName: () => "credential",
      get: () => ({
        fetch: async () => new Response(JSON.stringify({ granted: true }), {
          headers: { "content-type": "application/json" },
        }),
      }),
    },
  } as unknown as Env;
  const run = (ack: () => void) => handleSendQueue({
    messages: [
      { body: { sendJobId: "job", mailCredentialId: "credential", recipientEmail: "person@example.com", queuedAt: 123 }, ack },
      { body: { sendJobId: "job", mailCredentialId: "credential", recipientEmail: "person@example.com", queuedAt: 123 }, ack },
    ],
  } as unknown as MessageBatch<SendJobMessage>, env);
  return { sql, run, job, errors };
}

for (const provider of ["missing", "microsoft_graph"]) {
  test(`queue persists the ${provider} abort and queued recipient error before acknowledging`, async (t) => {
    const f = fixture(t);
    if (provider === "microsoft_graph") {
      f.sql.exec("INSERT INTO mail_credentials (id, provider) VALUES ('credential', 'microsoft_graph')");
    }
    const reason = provider === "missing"
      ? "Mailkontot finns inte längre"
      : "Microsoft-kopplingen kunde inte förnyas; koppla kontot igen";
    const ack = t.mock.fn(() => {
      assert.equal(f.job().status, "aborted");
      assert.ok(Number(f.job().finished_at) > 123);
      assert.deepEqual(f.errors(), [reason, null, null]);
    });
    await f.run(ack);
    assert.equal(ack.mock.callCount(), 2);
  });
}

async function assertRetryableAbortAfterWriteFailure(
  t: TestContext,
  { credentialProvider, reason }: { credentialProvider?: string; reason: string },
): Promise<void> {
  const f = fixture(t);
  if (credentialProvider) {
    f.sql.prepare("INSERT INTO mail_credentials (id, provider) VALUES ('credential', ?)").run(credentialProvider);
  }
  f.sql.exec("CREATE TRIGGER fail_error_write BEFORE UPDATE OF error ON send_job_recipients BEGIN SELECT RAISE(ABORT, 'recipient update failed'); END;");
  const ack = t.mock.fn();
  await assert.rejects(f.run(ack), /recipient update failed/);
  assert.equal(f.job().status, "sending", "the failed atomic batch must leave the job retryable");
  assert.deepEqual(f.errors(), [null, null, null]);
  assert.equal(ack.mock.callCount(), 0);
  f.sql.exec("DROP TRIGGER fail_error_write");
  await f.run(ack);
  assert.equal(ack.mock.callCount(), 2);
  assert.equal(f.job().status, "aborted");
  assert.deepEqual(f.errors(), [reason, null, null]);
}

test("queue retries an empty-letter abort when the atomic reason write fails", async (t) => {
  await assertRetryableAbortAfterWriteFailure(t, {
    credentialProvider: "generic",
    reason: "Brevets innehåll har raderats",
  });
});

test("queue leaves the batch unacknowledged when saving abort details fails", async (t) => {
  await assertRetryableAbortAfterWriteFailure(t, { reason: "Mailkontot finns inte längre" });
});

test("queue leaves a finished job and its recipient errors alone when credentials are missing", async (t) => {
  const f = fixture(t, "done");
  const ack = t.mock.fn();
  await f.run(ack);
  assert.equal(ack.mock.callCount(), 2);
  assert.equal(f.job().status, "done");
  assert.equal(f.job().finished_at, 123);
  assert.deepEqual(f.errors(), [null, null, null]);
});

test("queue does not annotate or abort a job reassigned to a different credential", async (t) => {
  const f = fixture(t, "pending", true);
  await f.run(() => {});
  assert.equal(f.job().status, "pending");
  assert.deepEqual(f.errors(), [null, null, null]);
});

test("queue leaves the batch unacknowledged when saving abort details fails", async (t) => {
  const f = fixture(t);
  f.sql.exec(`
    CREATE TRIGGER fail_error_write BEFORE UPDATE OF error ON send_job_recipients BEGIN
      SELECT RAISE(ABORT, 'recipient update failed');
    END;
  `);
  const ack = t.mock.fn();
  await assert.rejects(f.run(ack), /recipient update failed/);
  assert.equal(f.job().status, "sending", "the failed batch must roll back the abort status");
  assert.deepEqual(f.errors(), [null, null, null]);
  assert.equal(ack.mock.callCount(), 0);
  f.sql.exec("DROP TRIGGER fail_error_write");
  await f.run(ack);
  assert.equal(ack.mock.callCount(), 2);
  assert.deepEqual(f.errors(), ["Mailkontot finns inte längre", null, null]);
});

import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import test from "node:test";
import { DatabaseSync } from "node:sqlite";

test("the attempts migration records cancelled deliveries that only the log knows about", () => {
  const db = new DatabaseSync(":memory:");
  const dir = new URL("../../infra/migrations/", import.meta.url);
  const files = readdirSync(dir).sort();
  const apply = (file: string) => db.exec(readFileSync(new URL(file, dir), "utf8"));
  const attempts = files.findIndex((file) => file.startsWith("0012_"));
  files.slice(0, attempts).forEach(apply);
  db.exec("PRAGMA foreign_keys = OFF");
  db.exec(`
    INSERT INTO send_jobs (id, account_id, letter_id, mail_credential_id, status, total_recipients, created_at)
      VALUES ('job', 'acc', 'letter', 'cred', 'cancelled', 2, 1);
    INSERT INTO send_job_recipients (send_job_id, recipient_email, recipient_name, status)
      VALUES ('job', 'a@x.example', 'A', 'cancelled'), ('job', 'b@x.example', 'B', 'cancelled');
    INSERT INTO send_log (id, send_job_id, account_id, recipient_email, status, sent_at)
      VALUES ('l', 'job', 'acc', 'A@x.example', 'ok', 1);
  `);
  files.slice(attempts).forEach(apply);

  const rows = db
    .prepare("SELECT status FROM send_job_recipients ORDER BY recipient_email")
    .all()
    .map((row) => row.status);
  assert.deepEqual(rows, ["ok", "cancelled"]);
  assert.equal(db.prepare("SELECT sent_count FROM send_jobs").get()!.sent_count, 1);
  const plan = db
    .prepare(
      "EXPLAIN QUERY PLAN SELECT 1 FROM send_log WHERE send_job_id = ? AND recipient_email = ? COLLATE NOCASE AND status = 'ok'",
    )
    .all("job", "a@x.example");
  assert.match(String(plan[0].detail), /idx_send_log_job_recipient/);
});

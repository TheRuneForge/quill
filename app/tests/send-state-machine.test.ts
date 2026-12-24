import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { encryptSecret } from "../../shared/crypto.ts";
import {
  SmtpError,
  SmtpTransportError,
  UncertainDeliveryError,
} from "../../shared/smtp-failure.ts";
import type { SendJobMessage } from "../../shared/types.ts";
import type { Env } from "../src/db.ts";
import { memoryPrepare } from "./memory-d1.ts";

// Kör den riktiga kömottagaren mot appens migrationer och prövar alla kombinationer
// av leveransutfall och det användaren hinner göra medan brevet är på väg.
type Deliver = (to: string) => Promise<void>;
const smtp = globalThis as unknown as { deliverForTest: Deliver };

registerHooks({
  resolve(specifier, context, nextResolve) {
    const stub = (source: string) => ({
      url: `data:text/javascript,${encodeURIComponent(source)}`,
      shortCircuit: true,
    });
    if (specifier === "cloudflare:sockets") return stub("export function connect() {}");
    if (specifier === "../../shared/smtp" && context.parentURL?.endsWith("/send-queue.ts"))
      return stub(
        "export const sendSmtpMail = (_, mail) => globalThis.deliverForTest(mail.to);",
      );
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
const send = await import("../src/send.ts");

const KEY = Buffer.alloc(32, 7).toString("base64");
const A = "a@x.example";
const B = "b@x.example";

const failures = {
  ok: null,
  transient: () => new SmtpTransportError("Anslutningen bröts"),
  permanent: () => new SmtpError("RCPT TO nekades (fick 550: user unknown)"),
  refused: () => new SmtpError("DATA nekades (fick 554: rejected)"),
  uncertain: () => new UncertainDeliveryError(),
  credential: () => new SmtpError("Inloggning misslyckades (535)"),
};
type Outcome = keyof typeof failures;

type Action =
  | "none"
  | "cancel"
  | "cancel+retry"
  | "cancel+retry-other"
  | "cancel+delete"
  | "abort"
  | "abort+retry-other";
const actions: Action[] = [
  "none",
  "cancel",
  "cancel+retry",
  "cancel+retry-other",
  "cancel+delete",
  "abort",
  "abort+retry-other",
];

async function world() {
  const db = new DatabaseSync(":memory:");
  const dir = new URL("../../infra/migrations/", import.meta.url);
  for (const file of readdirSync(dir).sort()) db.exec(readFileSync(new URL(file, dir), "utf8"));
  db.exec("PRAGMA foreign_keys = OFF");
  const insert = (table: string, values: Record<string, string | number | null>) => {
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
  const queue: { body: SendJobMessage; attempts: number }[] = [];
  const env = {
    DB: {
      prepare: memoryPrepare(db),
      // Som D1: antingen går hela omgången igenom eller ingenting.
      batch: async (statements: { run: () => Promise<unknown> }[]) => {
        db.exec("BEGIN");
        try {
          for (const s of statements) await s.run();
          db.exec("COMMIT");
        } catch (error) {
          db.exec("ROLLBACK");
          throw error;
        }
        return [];
      },
    },
    ATTACHMENTS: { delete: () => Promise.resolve() },
    SEND_QUEUE: {
      send: (body: SendJobMessage) => {
        queue.push({ body, attempts: 1 });
        return Promise.resolve();
      },
    },
    RATE_LIMITER: {
      idFromName: (name: string) => name,
      get: () => ({ fetch: () => Promise.resolve(Response.json({ granted: true })) }),
    },
    MAIL_CRED_KEY: KEY,
  } as unknown as Env;

  insert("accounts", { id: "acc", daily_send_cap: 1000 });
  for (const id of ["cred", "cred2"])
    insert("mail_credentials", {
      id,
      account_id: "acc",
      provider: "generic",
      encrypted_password: await encryptSecret("hemligt", KEY),
      revoked_at: null,
    });
  insert("letters", { id: "letter", account_id: "acc", html_body: "<p>Hej</p>" });
  insert("send_jobs", {
    id: "job",
    account_id: "acc",
    letter_id: "letter",
    mail_credential_id: "cred",
    intro_text: null,
    status: "pending",
    total_recipients: 2,
    idempotency_key: "key",
  });
  for (const email of [A, B])
    insert("send_job_recipients", {
      send_job_id: "job",
      recipient_email: email,
      status: "pending",
    });
  return { db, env, queue };
}

type World = Awaited<ReturnType<typeof world>>;

async function drain({ env, queue }: World) {
  for (let handled = 0; queue.length; handled++) {
    assert.ok(handled < 100, "kön tar aldrig slut");
    const item = queue.shift()!;
    await handleSendQueue(
      {
        messages: [
          {
            body: item.body,
            attempts: item.attempts,
            ack: () => {},
            retry: () => queue.push({ body: item.body, attempts: item.attempts + 1 }),
          },
        ],
      } as unknown as MessageBatch<SendJobMessage>,
      env,
    );
  }
}

async function act({ env }: World, action: Action) {
  const update = (input: Parameters<typeof send.updateSendJobRate>[3]) =>
    send.updateSendJobRate(env, "acc", "job", input);
  if (action.startsWith("cancel")) await update({ action: "cancel" });
  // Samma övergång som när en annan leverans i utskicket får ett kontofel.
  if (action.startsWith("abort"))
    await env.DB.prepare("UPDATE send_jobs SET status = 'aborted' WHERE id = 'job'").run();
  if (action.endsWith("delete")) await update({ action: "delete" });
  // Medan brevet är på väg nekas ett nytt försök.
  if (action.includes("retry")) await assert.rejects(retry({ env } as World, action), /kan vara på väg/);
}

function retry({ env }: World, action: Action) {
  return send.updateSendJobRate(env, "acc", "job", {
    action: "retry",
    mailCredentialId: action.endsWith("other") ? "cred2" : "cred",
  });
}

async function scenario(first: Outcome, action: Action, second: Outcome) {
  const w = await world();
  const attempts: Record<string, Outcome[]> = { [A]: [], [B]: [] };
  let deletedAt: number | null = null;
  smtp.deliverForTest = async (to) => {
    const number = attempts[to].length;
    const outcome: Outcome = to === B ? "ok" : number === 0 ? first : number === 1 ? second : "ok";
    attempts[to].push(outcome);
    if (to === A && number === 0) {
      await act(w, action);
      if (action.endsWith("delete")) deletedAt = attempts[A].length + attempts[B].length;
    }
    const failure = failures[outcome];
    if (failure) throw failure();
  };

  await send.enqueuePendingRecipientsForJob(w.env, "job", 10);
  await drain(w);
  // Utan att klockan går: återhämtningen ska inte behövas för att bli klar.
  await send.enqueuePendingUserSendJobs(w.env);
  await drain(w);
  // Användaren försöker igen när leveransen är klar.
  if (action.includes("retry")) {
    try {
      await retry(w, action);
    } catch (error) {
      assert.match(String(error), /ingen att skicka till|inget misslyckat/);
    }
    await drain(w);
  }
  const snapshot = () =>
    JSON.stringify([
      w.db.prepare("SELECT status, sent_count, bounce_count FROM send_jobs").all(),
      w.db.prepare("SELECT recipient_email, status FROM send_job_recipients ORDER BY 1").all(),
    ]);
  const settled = snapshot();
  const attemptsWhenSettled = attempts[A].length + attempts[B].length;
  for (let round = 0; round < 3; round++) {
    await send.recoverStaleQueuedRecipients(w.env, Date.now() + 3 * 60 * 60 * 1000);
    await send.enqueuePendingUserSendJobs(w.env);
    await drain(w);
  }

  const job = w.db.prepare("SELECT * FROM send_jobs").get() as {
    status: string;
    sent_count: number;
    bounce_count: number;
    deleted_at: number | null;
  };
  const rows = w.db
    .prepare("SELECT recipient_email, status FROM send_job_recipients ORDER BY 1")
    .all() as { recipient_email: string; status: string }[];
  const problems: string[] = [];
  const state = () =>
    `${job.status} ${rows.map((r) => r.status).join("/")} försök ${attempts[A].join(">")}|${attempts[B].join(">")}`;
  const check = (ok: boolean, what: string) => {
    if (!ok) problems.push(`${first} ${action} ${second}: ${what} [${state()}]`);
  };

  check(snapshot() === settled, "behövde återhämtningen för att bli rätt");
  check(attempts[A].length + attempts[B].length === attemptsWhenSettled, "sen leverans");
  for (const email of [A, B]) {
    const reached = attempts[email].findIndex((o) => o === "ok" || o === "uncertain");
    check(reached === -1 || reached === attempts[email].length - 1, `${email} kan få brevet två gånger`);
  }
  check(!["pending", "sending"].includes(job.status), "utskicket blir aldrig klart");
  if (deletedAt !== null) {
    check(attempts[A].length + attempts[B].length === deletedAt, "levererar efter borttagning");
    return problems;
  }

  const count = (status: string) => rows.filter((r) => r.status === status).length;
  check(job.sent_count === count("ok"), `sent_count ${job.sent_count} stämmer inte`);
  check(job.bounce_count === count("bounce"), `bounce_count ${job.bounce_count} stämmer inte`);
  for (const { recipient_email: email, status } of rows) {
    if (attempts[email].includes("ok")) check(status === "ok", `${email} nådd men visas ${status}`);
    if (job.status === "done") check(["ok", "bounce"].includes(status), `klart med ${email} ${status}`);
  }
  // Ett nytt försök lovar en ny leverans till den som säkert inte fick brevet.
  if (action.includes("retry") && !["ok", "uncertain"].includes(first))
    check(attempts[A].length >= 2, "nytt försök gjorde ingen ny leverans");
  // En påbörjad men osäker leverans skickas aldrig om, så bara de andra räknas.
  const missed = rows.filter(
    (r) => r.status !== "ok" && !attempts[r.recipient_email].includes("uncertain"),
  );
  if (["cancelled", "aborted"].includes(job.status) && missed.length) {
    const found = await send.findSendJobByIdempotencyKey(w.env, "acc", "key");
    check(found!.retryable, "kan inte startas om fast någon saknar brevet");
  }
  return problems;
}

test("ingen kombination tappar, dubblerar eller felredovisar ett brev", async () => {
  const problems: string[] = [];
  const outcomes = Object.keys(failures) as Outcome[];
  for (const first of outcomes)
    for (const action of actions)
      for (const second of outcomes) problems.push(...(await scenario(first, action, second)));
  assert.deepEqual(problems.slice(0, 40), [], `${problems.length} brott mot invarianterna`);
});

for (const [outcome, table, event] of [
  ["credential", "send_jobs", "UPDATE OF status"],
  ["permanent", "send_job_recipients", "UPDATE OF status"],
] as const)
  test(`ett misslyckat skrivande efter ${outcome}-fel gör inte brevet osäkert`, async () => {
    const w = await world();
    let delivered = 0;
    smtp.deliverForTest = async () => {
      delivered++;
      throw failures[outcome]();
    };
    await send.enqueuePendingRecipientsForJob(w.env, "job", 10);
    const message = w.queue.find((item) => item.body.recipientEmail === A)!.body;
    const deliver = () =>
      handleSendQueue(
        { messages: [{ body: message, attempts: 1, ack: () => {}, retry: () => {} }] } as never,
        w.env,
      );
    w.db.exec(
      `CREATE TRIGGER fail BEFORE ${event} ON ${table} BEGIN SELECT RAISE(ABORT, 'avbrott'); END`,
    );
    await assert.rejects(deliver(), /avbrott/);
    w.db.exec("DROP TRIGGER fail");
    await deliver();

    assert.equal(delivered, 2);
    const row = w.db
      .prepare("SELECT status, attempted_at FROM send_job_recipients WHERE recipient_email = ?")
      .get(A) as { status: string; attempted_at: number | null };
    assert.equal(row.attempted_at, null);
    assert.equal(row.status, outcome === "permanent" ? "bounce" : "queued");
  });

test("ett nekat brev redovisas även när loggen inte går att skriva", async () => {
  const w = await world();
  smtp.deliverForTest = async (to) => {
    if (to === A) throw failures.permanent();
  };
  w.db.exec("CREATE TRIGGER fail BEFORE INSERT ON send_log WHEN NEW.status = 'bounce' BEGIN SELECT RAISE(ABORT, 'avbrott'); END");
  await send.enqueuePendingRecipientsForJob(w.env, "job", 10);
  await drain(w);

  const job = w.db.prepare("SELECT status, sent_count, bounce_count FROM send_jobs").get();
  assert.deepEqual({ ...job }, { status: "done", sent_count: 1, bounce_count: 1 });
});

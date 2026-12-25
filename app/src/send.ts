import { randomId } from "../../shared/crypto";
import {
  getRecipientsForAreas,
  countSentToday,
  countSentTodayForCredential,
  getMailCredential,
} from "./db";
import type { Env } from "./db";
import type { SendJobMessage } from "../../shared/types";
import { decryptLetterData, encryptLetterData, isRedactedLetterData } from "./letter-privacy";
import { UncertainDeliveryError, visibleSendJobError } from "../../shared/smtp-failure";
import { normalizeSelectedLetterIntroText } from "./letter-intro-presets";

const STAGE_CHUNK_SIZE = 500;
const MAX_LETTER_HTML_BYTES = 1024 * 1024;
const STALE_QUEUED_MS = 2 * 60 * 60 * 1000;
const COMMON_MOJIBAKE = /(?:Ã¥|Ã¤|Ã¶|Ã…|Ã„|Ã–|Ã©|Ã¨|Ã¼|Ã±|â€“|â€”|â€™|â€œ|â€|â€¦|Â |ï¿½)/;
type SendJobAction = "cancel" | "retry" | "delete";

interface StagedRecipient {
  email: string;
  name: string;
}

interface SendRateInput {
  dailyLimit?: number | null;
  switchAfterDays?: number | null;
  nextDailyLimit?: number | null;
  action?: SendJobAction;
  mailCredentialId?: string;
  letterHtml?: string;
  subject?: string;
}

interface SendJobListRow {
  id: string;
  letter_id: string;
  mail_credential_id: string;
  total_recipients: number;
  sent_count: number;
  bounce_count: number;
  status: string;
  daily_limit: number | null;
  next_daily_limit: number | null;
  limit_switch_at: number | null;
  created_at: number;
  finished_at: number | null;
  pending_count: number;
  queued_count: number;
  last_error: string | null;
  subject: string | null;
  stored_letter_html: string;
}

export function validateLetterContent(letterHtml: string): void {
  if (typeof letterHtml !== "string" || !letterHtml.trim()) throw new Error("Brevtext krävs");
  if (new TextEncoder().encode(letterHtml).byteLength > MAX_LETTER_HTML_BYTES)
    throw new Error("Brevtexten är för stor");
  if (letterHtml.includes("\uFFFD"))
    throw new Error(
      "Brevtexten innehåller trasiga ersättningstecken (�). Rätta texten innan du fortsätter.",
    );
  if (COMMON_MOJIBAKE.test(letterHtml))
    throw new Error("Brevtexten ser felkodad ut. Rätta texten eller importera dokumentet på nytt.");
  if (/[\u0000\u0001-\u0008\u000B\u000C\u000E-\u001F]/.test(letterHtml))
    throw new Error("Brevtexten innehåller ogiltiga kontrolltecken");
}

function parseRateInput(input: SendRateInput, now = Date.now()) {
  const normalize = (value: number | null | undefined, label: string): number | null => {
    if (value == null) return null;
    if (!Number.isInteger(value) || value < 1 || value > 10_000) {
      throw new Error(`${label} måste vara ett heltal mellan 1 och 10 000`);
    }
    return value;
  };
  const dailyLimit = normalize(input.dailyLimit, "Gräns nu");
  const nextDailyLimit = normalize(input.nextDailyLimit, "Gräns därefter");
  let limitSwitchAt: number | null = null;
  if (nextDailyLimit != null) {
    if (
      !Number.isInteger(input.switchAfterDays) ||
      (input.switchAfterDays ?? 0) < 1 ||
      (input.switchAfterDays ?? 0) > 365
    ) {
      throw new Error("Antal dagar måste vara ett heltal mellan 1 och 365");
    }
    limitSwitchAt = now + Number(input.switchAfterDays) * 24 * 60 * 60 * 1000;
  }
  return { dailyLimit, nextDailyLimit, limitSwitchAt };
}

function effectiveJobDailyLimit(
  job: {
    daily_limit: number | null;
    next_daily_limit: number | null;
    limit_switch_at: number | null;
  },
  now = Date.now(),
) {
  if (job.next_daily_limit != null && job.limit_switch_at != null && now >= job.limit_switch_at)
    return job.next_daily_limit;
  return job.daily_limit;
}

function stableRecipientHash(seed: string, email: string): number {
  let hash = 2166136261;
  const value = `${seed}:${email.toLocaleLowerCase("sv-SE")}`;
  for (let i = 0; i < value.length; i++) {
    hash ^= value.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}

async function prioritizeRecipients(
  env: Env,
  sendJobId: string,
  recipients: StagedRecipient[],
): Promise<StagedRecipient[]> {
  const priorityByEmail = new Map<string, number>();
  for (let i = 0; i < recipients.length; i += STAGE_CHUNK_SIZE) {
    const emails = recipients
      .slice(i, i + STAGE_CHUNK_SIZE)
      .map((r) => r.email.trim().toLocaleLowerCase("sv-SE"));
    const { results } = await env.DB.prepare(
      `
      SELECT lower(trim(email)) AS email_key,
             MIN(CASE area_type
               WHEN 'eu' THEN 1
               WHEN 'regering' THEN 2
               WHEN 'riksdag' THEN 3
               WHEN 'media' THEN 4
               WHEN 'region' THEN 5
               WHEN 'kommun' THEN 6
               WHEN 'academia' THEN 7
               ELSE 8
             END) AS priority
      FROM public_contacts
      WHERE lower(trim(email)) IN (SELECT lower(trim(value)) FROM json_each(?))
      GROUP BY lower(trim(email))
    `,
    )
      .bind(JSON.stringify(emails))
      .all<{ email_key: string; priority: number }>();
    for (const row of results) priorityByEmail.set(row.email_key, Number(row.priority));
  }

  return [...recipients].sort((a, b) => {
    const aKey = a.email.trim().toLocaleLowerCase("sv-SE");
    const bKey = b.email.trim().toLocaleLowerCase("sv-SE");
    const aPriority = priorityByEmail.get(aKey) ?? 7;
    const bPriority = priorityByEmail.get(bKey) ?? 7;
    if (aPriority !== bPriority) return aPriority - bPriority;
    if (aPriority === 6)
      return stableRecipientHash(sendJobId, aKey) - stableRecipientHash(sendJobId, bKey);
    return aKey.localeCompare(bKey, "sv-SE");
  });
}

export async function maySendQueuedRecipient(
  env: Env,
  sendJobId: string,
  recipientEmail: string,
  queuedAt: number,
): Promise<boolean> {
  const job = await env.DB.prepare(
    `SELECT daily_limit, next_daily_limit, limit_switch_at, status, account_id, mail_credential_id
     FROM send_jobs WHERE id = ?`,
  )
    .bind(sendJobId)
    .first<{
      daily_limit: number | null;
      next_daily_limit: number | null;
      limit_switch_at: number | null;
      status: string;
      account_id: string;
      mail_credential_id: string;
    }>();
  if (!job || !["pending", "sending"].includes(job.status)) return false;

  const deferRecipient = async () => {
    await env.DB.prepare(
      `UPDATE send_job_recipients SET status = 'pending', queued_at = NULL
       WHERE send_job_id = ? AND recipient_email = ? AND status = 'queued' AND queued_at = ?
         AND attempted_at IS NULL`,
    )
      .bind(sendJobId, recipientEmail, queuedAt)
      .run();
    return false;
  };

  const account = await env.DB.prepare("SELECT daily_send_cap, disabled FROM accounts WHERE id = ?")
    .bind(job.account_id)
    .first<{ daily_send_cap: number; disabled: number }>();
  if (!account) return deferRecipient();
  if (account.disabled) return deferRecipient();

  const credential = await env.DB.prepare(
    "SELECT daily_cap FROM mail_credentials WHERE id = ? AND account_id = ? AND revoked_at IS NULL",
  )
    .bind(job.mail_credential_id, job.account_id)
    .first<{ daily_cap: number | null }>();
  if (!credential) return deferRecipient();

  // Ett omtaget försök får inte reservera kvot åt sig.
  const current = await env.DB.prepare(
    `SELECT 1 AS ok FROM send_job_recipients
      WHERE send_job_id = ? AND recipient_email = ? AND status = 'queued' AND queued_at = ?`,
  )
    .bind(sendJobId, recipientEmail, queuedAt)
    .first<{ ok: number }>();
  if (!current) return false;

  const reserve = async () =>
    (await reserveSendQuota(env, {
      sendJobId,
      recipientEmail,
      accountId: job.account_id,
      mailCredentialId: job.mail_credential_id,
      accountCap: account.daily_send_cap,
      credentialCap: credential.daily_cap,
    }))
      ? true
      : deferRecipient();

  const dailyLimit = effectiveJobDailyLimit(job);
  if (dailyLimit == null) return reserve();

  const startOfDay = new Date();
  startOfDay.setUTCHours(0, 0, 0, 0);
  const sent = await env.DB.prepare(
    "SELECT COUNT(*) AS n FROM send_log WHERE send_job_id = ? AND sent_at >= ? AND status = 'ok'",
  )
    .bind(sendJobId, startOfDay.getTime())
    .first<{ n: number }>();
  const available = Math.max(0, dailyLimit - (sent?.n ?? 0));
  const allowed =
    available > 0
      ? await env.DB.prepare(
          `SELECT 1 AS allowed FROM (
         SELECT recipient_email FROM send_job_recipients
         WHERE send_job_id = ? AND status = 'queued'
         ORDER BY queued_at, rowid LIMIT ?
       ) WHERE recipient_email = ? COLLATE NOCASE`,
        )
          .bind(sendJobId, available, recipientEmail)
          .first<{ allowed: number }>()
      : null;
  if (allowed) return reserve();

  return deferRecipient();
}

const RESERVATION_TTL_MS = 10 * 60 * 1000;

/**
 * Atomically hold one unit of account (and capped credential) quota for a
 * recipient. A single INSERT ... SELECT is evaluated by SQLite as one write, so
 * two consumers cannot both claim the last slot. Idempotent per recipient.
 */
async function reserveSendQuota(
  env: Env,
  input: {
    sendJobId: string;
    recipientEmail: string;
    accountId: string;
    mailCredentialId: string;
    accountCap: number;
    credentialCap: number | null;
  },
): Promise<boolean> {
  const now = Date.now();
  const startOfDay = new Date();
  startOfDay.setUTCHours(0, 0, 0, 0);
  await env.DB.prepare(
    "DELETE FROM send_reservations WHERE expires_at <= ?",
  )
    .bind(now)
    .run();
  await env.DB.prepare(
    `INSERT OR IGNORE INTO send_reservations
       (send_job_id, recipient_email, account_id, mail_credential_id, reserved_at, expires_at)
     SELECT ?1, ?2, ?3, ?4, ?5, ?6
     WHERE (
       (SELECT COUNT(*) FROM send_log WHERE account_id = ?3 AND sent_at >= ?7 AND status = 'ok')
       + (SELECT COUNT(*) FROM send_reservations WHERE account_id = ?3 AND expires_at > ?5)
     ) < ?8
     AND (?9 IS NULL OR (
       (SELECT COUNT(*) FROM send_log sl JOIN send_jobs sj ON sj.id = sl.send_job_id
         WHERE sj.mail_credential_id = ?4 AND sl.sent_at >= ?7 AND sl.status = 'ok')
       + (SELECT COUNT(*) FROM send_reservations WHERE mail_credential_id = ?4 AND expires_at > ?5)
     ) < ?9)`,
  )
    .bind(
      input.sendJobId,
      input.recipientEmail,
      input.accountId,
      input.mailCredentialId,
      now,
      now + RESERVATION_TTL_MS,
      startOfDay.getTime(),
      input.accountCap,
      input.credentialCap,
    )
    .run();
  const held = await env.DB.prepare(
    "SELECT 1 AS held FROM send_reservations WHERE send_job_id = ? AND recipient_email = ? AND expires_at > ?",
  )
    .bind(input.sendJobId, input.recipientEmail, now)
    .first<{ held: number }>();
  return Boolean(held);
}

export async function releaseSendReservation(
  env: Env,
  sendJobId: string,
  recipientEmail: string,
  queuedAt: number,
): Promise<void> {
  // Har raden köats om, eller levererar ett annat försök, hör reservationen dit.
  // Kunde det egna försöket inte rapportera får reservationen löpa ut.
  await env.DB.prepare(
    `DELETE FROM send_reservations WHERE send_job_id = ?1 AND recipient_email = ?2
       AND NOT EXISTS (SELECT 1 FROM send_job_recipients WHERE send_job_id = ?1
         AND recipient_email = ?2 AND status IN ('queued', 'cancelled')
         AND (attempted_at IS NOT NULL OR (status = 'queued' AND queued_at != ?3)))`,
  )
    .bind(sendJobId, recipientEmail, queuedAt)
    .run();
}

async function remainingQuotaForCredential(
  env: Env,
  accountId: string,
  mailCredentialId: string,
): Promise<{ remaining: number; label: string }> {
  const account = await env.DB.prepare("SELECT daily_send_cap FROM accounts WHERE id = ?")
    .bind(accountId)
    .first<{ daily_send_cap: number }>();
  if (!account) throw new Error("Konto saknas");

  const credential = await getMailCredential(env.DB, mailCredentialId);
  if (!credential || credential.account_id !== accountId) throw new Error("Mailkoppling saknas");

  const accountSentToday = await countSentToday(env.DB, accountId);
  const accountQueued = await env.DB.prepare(
    `SELECT COUNT(*) AS n FROM send_job_recipients r
     JOIN send_jobs j ON j.id = r.send_job_id
     WHERE j.account_id = ? AND r.status = 'queued'
       AND j.status IN ('pending', 'sending')`,
  )
    .bind(accountId)
    .first<{ n: number }>();
  // Sends still in flight for jobs that are no longer active (aborted or
  // cancelled mid-send) keep their reserved capacity until they are logged.
  const accountInFlight = await env.DB.prepare(
    `SELECT COUNT(*) AS n FROM send_reservations r
     WHERE r.account_id = ? AND r.expires_at > ?
       AND NOT EXISTS (SELECT 1 FROM send_jobs j WHERE j.id = r.send_job_id AND j.status IN ('pending', 'sending'))`,
  )
    .bind(accountId, Date.now())
    .first<{ n: number }>();
  const accountRemaining = Math.max(
    0,
    account.daily_send_cap - accountSentToday - (accountQueued?.n ?? 0) - (accountInFlight?.n ?? 0),
  );

  if (credential.daily_cap == null) {
    return {
      remaining: accountRemaining,
      label: `kontots dygnsgräns (${account.daily_send_cap}/dygn)`,
    };
  }

  const sentViaCredentialToday = await countSentTodayForCredential(env.DB, mailCredentialId);
  const queuedViaCredential = await env.DB.prepare(
    `SELECT COUNT(*) AS n FROM send_job_recipients r
     JOIN send_jobs j ON j.id = r.send_job_id
     WHERE j.mail_credential_id = ? AND r.status = 'queued'
       AND j.status IN ('pending', 'sending')`,
  )
    .bind(mailCredentialId)
    .first<{ n: number }>();
  const credentialInFlight = await env.DB.prepare(
    `SELECT COUNT(*) AS n FROM send_reservations r
     WHERE r.mail_credential_id = ? AND r.expires_at > ?
       AND NOT EXISTS (SELECT 1 FROM send_jobs j WHERE j.id = r.send_job_id AND j.status IN ('pending', 'sending'))`,
  )
    .bind(mailCredentialId, Date.now())
    .first<{ n: number }>();
  const credentialRemaining = Math.max(
    0,
    Number(credential.daily_cap) -
      sentViaCredentialToday -
      (queuedViaCredential?.n ?? 0) -
      (credentialInFlight?.n ?? 0),
  );
  return {
    remaining: Math.min(accountRemaining, credentialRemaining),
    label:
      accountRemaining <= credentialRemaining
        ? `kontots dygnsgräns (${account.daily_send_cap}/dygn)`
        : `dygnsgränsen för detta mailkonto (${credential.daily_cap}/dygn)`,
  };
}

function stageRecipientStatements(
  env: Env,
  sendJobId: string,
  recipients: StagedRecipient[],
  subject?: string,
): D1PreparedStatement[] {
  const statements: D1PreparedStatement[] = [];
  for (let i = 0; i < recipients.length; i += STAGE_CHUNK_SIZE) {
    const chunk = recipients.slice(i, i + STAGE_CHUNK_SIZE);
    statements.push(
      env.DB.prepare(
        `INSERT OR IGNORE INTO send_job_recipients
         (send_job_id, recipient_email, recipient_name, subject)
       SELECT ?, json_extract(value, '$.email'), json_extract(value, '$.name'), ?
       FROM json_each(?)`,
      ).bind(sendJobId, subject ?? null, JSON.stringify(chunk)),
    );
  }
  return statements;
}

export async function enqueuePendingRecipientsForJob(
  env: Env,
  sendJobId: string,
  limit: number,
): Promise<number> {
  if (limit <= 0) return 0;
  const job = await env.DB.prepare(
    `SELECT account_id, mail_credential_id FROM send_jobs
     WHERE id = ? AND status IN ('pending', 'sending')`,
  )
    .bind(sendJobId)
    .first<{ account_id: string; mail_credential_id: string }>();
  if (!job) return 0;

  const { results } = await env.DB.prepare(
    `SELECT recipient_email, recipient_name, subject
     FROM send_job_recipients
     WHERE send_job_id = ? AND status = 'pending'
     ORDER BY rowid LIMIT ?`,
  )
    .bind(sendJobId, limit)
    .all<{ recipient_email: string; recipient_name: string; subject: string | null }>();

  let queued = 0;
  for (const recipient of results) {
    const queuedAt = Date.now();
    const claimed = await env.DB.prepare(
      `UPDATE send_job_recipients SET status = 'queued', queued_at = ?
       WHERE send_job_id = ? AND recipient_email = ? AND status = 'pending'`,
    )
      .bind(queuedAt, sendJobId, recipient.recipient_email)
      .run();
    if (claimed.meta.changes !== 1) continue;

    const message: SendJobMessage = {
      sendJobId,
      accountId: job.account_id,
      mailCredentialId: job.mail_credential_id,
      recipientEmail: recipient.recipient_email,
      recipientName: recipient.recipient_name,
      subject: recipient.subject ?? undefined,
      queuedAt,
    };
    try {
      await env.SEND_QUEUE.send(message);
      queued++;
    } catch (error) {
      await env.DB.prepare(
        `UPDATE send_job_recipients SET status = 'pending', queued_at = NULL, error = ?
         WHERE send_job_id = ? AND recipient_email = ? AND status = 'queued' AND queued_at = ?`,
      )
        .bind(String(error).slice(0, 300), sendJobId, recipient.recipient_email, queuedAt)
        .run();
      throw error;
    }
  }

  if (queued > 0) {
    await env.DB.prepare(
      "UPDATE send_jobs SET status = 'sending' WHERE id = ? AND status = 'pending'",
    )
      .bind(sendJobId)
      .run();
  }
  return queued;
}

async function remainingJobQuota(env: Env, sendJobId: string): Promise<number | null> {
  const job = await env.DB.prepare(
    "SELECT daily_limit, next_daily_limit, limit_switch_at FROM send_jobs WHERE id = ?",
  )
    .bind(sendJobId)
    .first<{
      daily_limit: number | null;
      next_daily_limit: number | null;
      limit_switch_at: number | null;
    }>();
  if (!job) return 0;
  const dailyLimit = effectiveJobDailyLimit(job);
  if (dailyLimit == null) return null;

  const startOfDay = new Date();
  startOfDay.setUTCHours(0, 0, 0, 0);
  const sent = await env.DB.prepare(
    "SELECT COUNT(*) AS n FROM send_log WHERE send_job_id = ? AND sent_at >= ? AND status = 'ok'",
  )
    .bind(sendJobId, startOfDay.getTime())
    .first<{ n: number }>();
  const queued = await env.DB.prepare(
    "SELECT COUNT(*) AS n FROM send_job_recipients WHERE send_job_id = ? AND status = 'queued'",
  )
    .bind(sendJobId)
    .first<{ n: number }>();
  return Math.max(0, dailyLimit - (sent?.n ?? 0) - (queued?.n ?? 0));
}

async function enqueueWithinLimits(
  env: Env,
  sendJobId: string,
  providerRemaining: number,
): Promise<number> {
  const jobRemaining = await remainingJobQuota(env, sendJobId);
  return enqueuePendingRecipientsForJob(
    env,
    sendJobId,
    Math.min(providerRemaining, jobRemaining ?? providerRemaining),
  );
}

// Räknarna härleds ur mottagarraderna, så att en sen rapport aldrig räknas två gånger.
// Ett borttaget utskick har inga rader kvar och behåller sina siffror.
export const REFRESH_COUNTS_SQL = `UPDATE send_jobs SET
   sent_count = (SELECT COUNT(*) FROM send_job_recipients r WHERE r.send_job_id = send_jobs.id AND r.status = 'ok'),
   bounce_count = (SELECT COUNT(*) FROM send_job_recipients r WHERE r.send_job_id = send_jobs.id AND r.status = 'bounce')
 WHERE id = ? AND deleted_at IS NULL`;

// Klart när inget väntar eller är på väg. En rad som avbröts under leverans blockerar inte.
export const FINISH_JOB_SQL = `UPDATE send_jobs SET status = 'done', finished_at = ?
 WHERE id = ? AND status IN ('pending', 'sending') AND NOT EXISTS
   (SELECT 1 FROM send_job_recipients r WHERE r.send_job_id = send_jobs.id
     AND r.status IN ('pending', 'queued'))`;

// Rader som ett nytt försök kan skicka. En rad som kan ha levererats räknas inte.
const RESENDABLE_SQL = `SELECT COUNT(*) FROM send_job_recipients r
 WHERE r.send_job_id = send_jobs.id AND r.status IN ('pending', 'queued', 'bounce', 'cancelled')
   AND r.attempted_at IS NULL
   AND NOT EXISTS (SELECT 1 FROM send_log l
     WHERE l.send_job_id = r.send_job_id AND l.status = 'ok'
       AND l.recipient_email = r.recipient_email COLLATE NOCASE)`;

// Loggen visar att brevet gick iväg, även om radens uppdatering uteblev.
const LOGGED_OK_SQL = `EXISTS (SELECT 1 FROM send_log l
   WHERE l.send_job_id = send_job_recipients.send_job_id AND l.status = 'ok'
     AND l.recipient_email = send_job_recipients.recipient_email COLLATE NOCASE)`;

// En påbörjad leverans som aldrig rapporterades skickas inte om. Den redovisas
// som misslyckad, så att utskicket kan bli klart.
async function closeUnreportedAttempts(env: Env, cutoff: number, now: number): Promise<void> {
  // En påbörjad leverans som inte har rapporterats, även en som avbröts på vägen.
  const attempted = "status IN ('queued', 'cancelled') AND attempted_at IS NOT NULL AND attempted_at <= ?1";
  // Gäller även köade rader från före attempted_at. Avbrutna sådana stäms av en
  // gång i migrationen, så att cronen inte söker igenom dem varje minut.
  const logged = `status IN ('queued', 'cancelled')
    AND COALESCE(attempted_at, queued_at) <= ?1 AND ${LOGGED_OK_SQL}`;
  // Även utskick utan något kvar att göra, om arbetaren stannade före sluträkningen.
  const { results } = await env.DB.prepare(
    `SELECT send_job_id AS id FROM send_job_recipients WHERE (${attempted}) OR (${logged})
     UNION SELECT id FROM send_jobs j WHERE j.status IN ('pending', 'sending') AND NOT EXISTS
       (SELECT 1 FROM send_job_recipients r WHERE r.send_job_id = j.id AND r.status IN ('pending', 'queued'))`,
  )
    .bind(cutoff)
    .all<{ id: string }>();
  if (!results.length) return;
  await env.DB.batch([
    env.DB.prepare(
      `UPDATE send_job_recipients SET status = 'ok', finished_at = ?2, error = NULL WHERE ${logged}`,
    ).bind(cutoff, now),
    env.DB.prepare(
      `UPDATE send_job_recipients SET status = 'bounce', finished_at = ?2, error = ?3 WHERE ${attempted}`,
    ).bind(cutoff, now, new UncertainDeliveryError().message),
    ...results.flatMap(({ id }) => [
      env.DB.prepare(REFRESH_COUNTS_SQL).bind(id),
      env.DB.prepare(FINISH_JOB_SQL).bind(now, id),
    ]),
  ]);
}

export async function recoverStaleQueuedRecipients(env: Env, now = Date.now()): Promise<number> {
  const cutoff = now - STALE_QUEUED_MS;
  await closeUnreportedAttempts(env, cutoff, now);
  const recovered = await env.DB.prepare(
    `UPDATE send_job_recipients
     SET status = 'pending', queued_at = NULL, error = NULL
     WHERE rowid IN (
       SELECT r.rowid
       FROM send_job_recipients r
       JOIN send_jobs j ON j.id = r.send_job_id
       WHERE r.status = 'queued'
         AND r.queued_at IS NOT NULL
         AND r.queued_at <= ?
         AND r.attempted_at IS NULL
         AND j.status IN ('pending', 'sending')
         AND NOT EXISTS (
           SELECT 1 FROM send_log l
           WHERE l.send_job_id = r.send_job_id
             AND l.recipient_email = r.recipient_email COLLATE NOCASE
             AND l.status = 'ok'
         )
       ORDER BY r.queued_at
       LIMIT 250
     )`,
  )
    .bind(cutoff)
    .run();
  return recovered.meta.changes ?? 0;
}

export async function enqueuePendingUserSendJobs(env: Env): Promise<void> {
  await recoverStaleQueuedRecipients(env);
  const { results: jobs } = await env.DB.prepare(
    `SELECT id, account_id, mail_credential_id FROM send_jobs
     WHERE status IN ('pending', 'sending')
       AND EXISTS (SELECT 1 FROM send_job_recipients r WHERE r.send_job_id = send_jobs.id AND r.status = 'pending')
     ORDER BY created_at`,
  ).all<{ id: string; account_id: string; mail_credential_id: string }>();

  for (const job of jobs) {
    try {
      const quota = await remainingQuotaForCredential(env, job.account_id, job.mail_credential_id);
      if (quota.remaining > 0) await enqueueWithinLimits(env, job.id, quota.remaining);
    } catch (error) {
      // Ett borttaget mailkonto ska inte få hela cron-körningen att fallera.
      // Jobbet ligger kvar tills användaren väljer ett nytt konto och kör retry.
      console.warn("Kunde inte återköa utskick", { jobId: job.id, error: String(error) });
    }
  }
}

export async function createAndEnqueueSendJob(
  env: Env,
  accountId: string,
  input: {
    letterId: string;
    introText?: string;
    subject?: string;
    mailCredentialId: string;
    areaNames: string[];
    excludeParties?: string[];
    excludeEmails?: string[];
    includeRoles?: string[];
    includeEmails?: string[];
    dailyLimit?: number | null;
    switchAfterDays?: number | null;
    nextDailyLimit?: number | null;
    idempotencyKey?: string | null;
  },
): Promise<{ sendJobId: string; totalRecipients: number }> {
  const account = await env.DB.prepare("SELECT daily_send_cap FROM accounts WHERE id = ?")
    .bind(accountId)
    .first<{ daily_send_cap: number }>();
  if (!account) throw new Error("Konto saknas");

  const credential = await getMailCredential(env.DB, input.mailCredentialId);
  if (!credential || credential.account_id !== accountId) throw new Error("Mailkoppling saknas");

  const recipients = await getRecipientsForAreas(
    env.DB,
    input.areaNames,
    input.excludeParties ?? [],
    input.excludeEmails ?? [],
    input.includeRoles ?? [],
    input.includeEmails ?? [],
  );
  if (recipients.length === 0)
    throw new Error(
      "Inga mottagare matchar valda filter — välj område, befattning eller enskilda politiker",
    );

  const sendJobId = randomId();
  const orderedRecipients = await prioritizeRecipients(env, sendJobId, recipients);
  const rate = parseRateInput(input);
  const introText = normalizeSelectedLetterIntroText(input.introText);
  const storedIntroText = introText ? await encryptLetterData(env, introText) : null;
  await env.DB.batch([
    env.DB.prepare(
      `INSERT INTO send_jobs
         (id, account_id, letter_id, mail_credential_id, total_recipients, status,
          daily_limit, next_daily_limit, limit_switch_at, intro_text, created_at, idempotency_key)
       VALUES (?, ?, ?, ?, ?, 'pending', ?, ?, ?, ?, ?, ?)`,
    ).bind(
      sendJobId,
      accountId,
      input.letterId,
      input.mailCredentialId,
      recipients.length,
      rate.dailyLimit,
      rate.nextDailyLimit,
      rate.limitSwitchAt,
      storedIntroText,
      Date.now(),
      input.idempotencyKey ?? null,
    ),
    ...stageRecipientStatements(env, sendJobId, orderedRecipients, input.subject),
  ]);
  const quota = await remainingQuotaForCredential(env, accountId, input.mailCredentialId);
  await enqueueWithinLimits(env, sendJobId, quota.remaining);
  return { sendJobId, totalRecipients: recipients.length };
}

export const CANCEL_RECIPIENTS_SQL = `UPDATE send_job_recipients
   SET status = 'cancelled', finished_at = ?1, queued_at = NULL
 WHERE status IN ('pending', 'queued')`;

// Mottagare som har eller kan ha fått brevet.
const REACHED_SQL = `SELECT COUNT(*) FROM send_job_recipients r
 WHERE r.send_job_id = send_jobs.id AND (r.attempted_at IS NOT NULL OR r.status = 'ok')`;

export async function findSendJobByIdempotencyKey(
  env: Env,
  accountId: string,
  key: string,
): Promise<{
  sendJobId: string;
  totalRecipients: number;
  alreadyCreated: boolean;
  status: string;
  reachedCount: number;
  deleted: boolean;
  retryable: boolean;
  contentRedacted: boolean;
} | null> {
  // Räknarna på jobbet uppdateras först efter en hel omgång, så mottagarraderna
  // räknas också.
  const row = await env.DB.prepare(
    `SELECT id, total_recipients, status, sent_count, deleted_at,
            (SELECT html_body FROM letters WHERE letters.id = send_jobs.letter_id) AS html_body,
            MAX(reached_count, (${REACHED_SQL})) AS reached,
            (${RESENDABLE_SQL}) AS resendable
       FROM send_jobs WHERE account_id = ? AND idempotency_key = ?`,
  )
    .bind(accountId, key)
    .first<{
      id: string;
      total_recipients: number;
      status: string;
      sent_count: number;
      reached: number;
      resendable: number;
      deleted_at: number | null;
      html_body: string | null;
    }>();
  // Klienten måste kunna skilja ett redan skapat utskick från ett nytt.
  return row
    ? {
        sendJobId: row.id,
        totalRecipients: row.total_recipients,
        alreadyCreated: true,
        status: row.status,
        reachedCount: Math.max(row.sent_count, row.reached),
        deleted: row.deleted_at != null,
        retryable:
          row.deleted_at == null &&
          row.resendable > 0 &&
          row.html_body != null &&
          !isRedactedLetterData(row.html_body),
        contentRedacted: row.html_body == null || isRedactedLetterData(row.html_body),
      }
    : null;
}

export async function getSendJobsForAccount(env: Env, accountId: string) {
  const now = Date.now();
  const { results } = await env.DB.prepare(
    `SELECT sj.id, sj.letter_id, sj.mail_credential_id, sj.total_recipients, sj.sent_count, sj.bounce_count, sj.status,
            CASE WHEN sj.next_daily_limit IS NOT NULL AND sj.limit_switch_at <= ?
                 THEN sj.next_daily_limit ELSE sj.daily_limit END AS daily_limit,
            CASE WHEN sj.next_daily_limit IS NOT NULL AND sj.limit_switch_at <= ?
                 THEN NULL ELSE sj.next_daily_limit END AS next_daily_limit,
            CASE WHEN sj.next_daily_limit IS NOT NULL AND sj.limit_switch_at <= ?
                 THEN NULL ELSE sj.limit_switch_at END AS limit_switch_at,
            sj.created_at, sj.finished_at,
            (SELECT COUNT(*) FROM send_job_recipients r WHERE r.send_job_id = sj.id AND r.status = 'pending') AS pending_count,
            (SELECT COUNT(*) FROM send_job_recipients r WHERE r.send_job_id = sj.id AND r.status = 'queued') AS queued_count,
            (SELECT error FROM send_job_recipients r WHERE r.send_job_id = sj.id AND r.error IS NOT NULL ORDER BY COALESCE(r.finished_at, r.queued_at) DESC LIMIT 1) AS last_error,
            (SELECT subject FROM send_job_recipients r WHERE r.send_job_id = sj.id AND r.status IN ('pending','queued') ORDER BY r.rowid LIMIT 1) AS subject,
            (${RESENDABLE_SQL.replace("send_jobs.id", "sj.id")}) AS resendable_count,
            l.html_body AS stored_letter_html
     FROM send_jobs sj
     JOIN letters l ON l.id = sj.letter_id
     WHERE sj.account_id = ? AND sj.deleted_at IS NULL ORDER BY sj.created_at DESC LIMIT 50`,
  )
    .bind(now, now, now, accountId)
    .all<SendJobListRow>();

  return Promise.all(
    results.map(async (row) => {
      const { stored_letter_html: storedLetterHtml, ...job } = row;
      let letter_html: string | null = null;
      if (["pending", "sending"].includes(row.status)) {
        try {
          const decrypted = await decryptLetterData(env, storedLetterHtml);
          letter_html = decrypted || null;
        } catch {
          letter_html = null;
        }
      }
      return {
        ...job,
        last_error: visibleSendJobError(row.status, row.last_error),
        letter_html,
        content_redacted: isRedactedLetterData(storedLetterHtml),
      };
    }),
  );
}

async function handleSendJobAction(
  env: Env,
  accountId: string,
  sendJobId: string,
  input: SendRateInput,
): Promise<Record<string, unknown>> {
  const action = input.action;
  if (action !== "cancel" && action !== "retry" && action !== "delete")
    throw new Error("Okänd åtgärd för utskicket");
  const job = await env.DB.prepare(
    "SELECT id, letter_id, mail_credential_id, status, bounce_count FROM send_jobs WHERE id = ? AND account_id = ? AND deleted_at IS NULL",
  )
    .bind(sendJobId, accountId)
    .first<{
      id: string;
      letter_id: string;
      mail_credential_id: string;
      status: string;
      bounce_count: number;
    }>();
  if (!job) throw new Error("Utskicket hittades inte");

  if (action === "cancel") {
    if (!["pending", "sending"].includes(job.status))
      throw new Error("Bara ett pågående utskick kan avbrytas");
    const now = Date.now();
    await env.DB.batch([
      env.DB.prepare(
        "UPDATE send_jobs SET status = 'cancelled', finished_at = ? WHERE id = ? AND account_id = ?",
      ).bind(now, sendJobId, accountId),
      env.DB.prepare(`${CANCEL_RECIPIENTS_SQL} AND send_job_id = ?2`).bind(now, sendJobId),
    ]);
    return { ok: true, status: "cancelled" };
  }

  if (action === "retry") {
    const retryable =
      job.status === "aborted" || job.status === "cancelled" || job.bounce_count > 0;
    if (!retryable) throw new Error("Det finns inget misslyckat eller avbrutet att försöka igen");

    const letter = await env.DB.prepare("SELECT html_body FROM letters WHERE id = ?")
      .bind(job.letter_id)
      .first<{ html_body: string }>();
    if (!letter || isRedactedLetterData(letter.html_body))
      throw new Error("Brevets innehåll har raderats, så utskicket kan inte startas om");

    const credentialId = input.mailCredentialId ?? job.mail_credential_id;
    const credential = await getMailCredential(env.DB, credentialId);
    if (!credential || credential.account_id !== accountId) {
      throw new Error("Välj ett giltigt mailkonto för det nya försöket");
    }

    // En påbörjad leverans som ännu inte har rapporterats kan vara på väg. Ett nytt
    // försök får vänta på den; efter två timmar räknas den som förlorad.
    const staleBefore = Date.now() - STALE_QUEUED_MS;
    const inFlight = await env.DB.prepare(
      `SELECT 1 AS busy FROM send_job_recipients
        WHERE send_job_id = ? AND status IN ('queued', 'cancelled') AND attempted_at > ?
          AND NOT ${LOGGED_OK_SQL}`,
    )
      .bind(sendJobId, staleBefore)
      .first<{ busy: number }>();
    if (inFlight)
      throw new Error(
        "Ett brev i utskicket kan vara på väg. Försök igen om en stund. Har leveransen avbrutits kan det dröja upp till två timmar.",
      );

    const resendable = await env.DB.prepare(
      `SELECT (${RESENDABLE_SQL}) AS n FROM send_jobs WHERE id = ?`,
    )
      .bind(sendJobId)
      .first<{ n: number }>();
    if (!resendable?.n)
      throw new Error("Det finns ingen att skicka till igen: alla kan redan ha fått brevet");

    await env.DB.batch([
      env.DB.prepare(
        `UPDATE send_job_recipients SET status = 'ok', error = NULL
         WHERE send_job_id = ? AND status IN ('bounce', 'cancelled', 'queued') AND ${LOGGED_OK_SQL}`,
      ).bind(sendJobId),
      env.DB.prepare(
        `UPDATE send_job_recipients
         SET status = 'pending', queued_at = NULL, finished_at = NULL, error = NULL
         WHERE send_job_id = ? AND status IN ('bounce', 'cancelled', 'queued') AND attempted_at IS NULL`,
      ).bind(sendJobId),
      // De osäkra raderna skickas inte om men ska synas i räkningen.
      env.DB.prepare(
        `UPDATE send_job_recipients SET status = 'bounce', finished_at = ?, error = ?
         WHERE send_job_id = ? AND status IN ('cancelled', 'queued') AND attempted_at <= ?`,
      ).bind(Date.now(), new UncertainDeliveryError().message, sendJobId, staleBefore),
      // Det nya försöket reserverar kvot på nytt, mot sitt eget mailkonto.
      env.DB.prepare(
        `DELETE FROM send_reservations WHERE send_job_id = ?1 AND recipient_email IN
           (SELECT recipient_email FROM send_job_recipients
             WHERE send_job_id = ?1 AND attempted_at IS NULL)`,
      ).bind(sendJobId),
      env.DB.prepare(
        "UPDATE send_jobs SET mail_credential_id = ?, status = 'pending', finished_at = NULL WHERE id = ? AND account_id = ?",
      ).bind(credentialId, sendJobId, accountId),
      env.DB.prepare(REFRESH_COUNTS_SQL).bind(sendJobId),
      // Finns inget kvar att skicka blir utskicket inte stående som pågående.
      env.DB.prepare(FINISH_JOB_SQL).bind(Date.now(), sendJobId),
    ]);

    const quota = await remainingQuotaForCredential(env, accountId, credentialId);
    const queued =
      quota.remaining > 0 ? await enqueueWithinLimits(env, sendJobId, quota.remaining) : 0;
    return {
      ok: true,
      status: queued > 0 ? "sending" : "pending",
      queued,
      mailCredentialId: credentialId,
    };
  }

  if (["pending", "sending"].includes(job.status)) {
    throw new Error("Avbryt utskicket innan det tas bort");
  }

  // Daily caps count today's send_log rows, which reference the job, and the
  // idempotency key stops the same letter from being sent again. A job that
  // reached anyone is therefore hidden and stripped of recipient data rather
  // than removed; its content is redacted by the next retention run.
  const startOfDay = new Date();
  startOfDay.setUTCHours(0, 0, 0, 0);
  const sentToday = await env.DB.prepare(
    "SELECT COUNT(*) AS n FROM send_log WHERE send_job_id = ? AND account_id = ? AND status = 'ok' AND sent_at >= ?",
  )
    .bind(sendJobId, accountId, startOfDay.getTime())
    .first<{ n: number }>();
  const reached = await env.DB.prepare(
    `SELECT MAX(sent_count, reached_count, (${REACHED_SQL})) AS n FROM send_jobs WHERE id = ?`,
  )
    .bind(sendJobId)
    .first<{ n: number }>();
  if ((sentToday?.n ?? 0) > 0 || (reached?.n ?? 0) > 0) {
    await env.DB.batch([
      env.DB.prepare("DELETE FROM send_job_recipients WHERE send_job_id = ?").bind(sendJobId),
      env.DB.prepare(
        "UPDATE send_log SET recipient_email = '' WHERE send_job_id = ? AND account_id = ?",
      ).bind(sendJobId, accountId),
      env.DB.prepare(
        "UPDATE send_jobs SET deleted_at = ?1, content_delete_at = ?1, reached_count = ?2 WHERE id = ?3 AND account_id = ?4",
      ).bind(Date.now(), reached?.n ?? 0, sendJobId, accountId),
    ]);
    return { ok: true, deleted: true };
  }

  // Retention redaction finds letters through their job, so a hard-deleted job
  // must take its letter and attachments with it or they would stay forever.
  const { results: attachmentRows } = await env.DB.prepare(
    "SELECT r2_key FROM letter_attachments WHERE letter_id = ?",
  )
    .bind(job.letter_id)
    .all<{ r2_key: string }>();
  for (let offset = 0; offset < attachmentRows.length; offset += 1000)
    await env.ATTACHMENTS.delete(
      attachmentRows.slice(offset, offset + 1000).map((row) => row.r2_key),
    );
  await env.DB.batch([
    env.DB.prepare("DELETE FROM send_log WHERE send_job_id = ? AND account_id = ?").bind(
      sendJobId,
      accountId,
    ),
    env.DB.prepare("DELETE FROM send_jobs WHERE id = ? AND account_id = ?").bind(
      sendJobId,
      accountId,
    ),
    env.DB.prepare(
      "DELETE FROM letter_attachments WHERE letter_id = ? AND NOT EXISTS (SELECT 1 FROM send_jobs WHERE letter_id = ?)",
    ).bind(job.letter_id, job.letter_id),
    env.DB.prepare(
      "DELETE FROM letters WHERE id = ? AND account_id = ? AND NOT EXISTS (SELECT 1 FROM send_jobs WHERE letter_id = ?)",
    ).bind(job.letter_id, accountId, job.letter_id),
  ]);
  return { ok: true, deleted: true };
}

async function updateRemainingLetter(
  env: Env,
  accountId: string,
  sendJobId: string,
  input: SendRateInput,
): Promise<Record<string, unknown>> {
  const job = await env.DB.prepare(
    "SELECT id, letter_id, status FROM send_jobs WHERE id = ? AND account_id = ? AND deleted_at IS NULL",
  )
    .bind(sendJobId, accountId)
    .first<{ id: string; letter_id: string; status: string }>();
  if (!job) throw new Error("Utskicket hittades inte");
  if (!["pending", "sending"].includes(job.status))
    throw new Error("Bara ett pågående utskick kan redigeras");

  const statements: D1PreparedStatement[] = [];
  if (input.letterHtml !== undefined) {
    validateLetterContent(input.letterHtml);
    statements.push(
      env.DB.prepare("UPDATE letters SET html_body = ? WHERE id = ?").bind(
        await encryptLetterData(env, input.letterHtml),
        job.letter_id,
      ),
    );
  }
  if (input.subject !== undefined) {
    if (input.subject.length > 998) throw new Error("Ämnesraden är för lång");
    const subject = input.subject.trim() || null;
    statements.push(
      env.DB.prepare(
        "UPDATE send_job_recipients SET subject = ? WHERE send_job_id = ? AND status IN ('pending','queued')",
      ).bind(subject, sendJobId),
    );
  }
  if (!statements.length) throw new Error("Ingen brevändring angavs");
  await env.DB.batch(statements);
  return { ok: true, updated: true };
}

export async function updateSendJobRate(
  env: Env,
  accountId: string,
  sendJobId: string,
  input: SendRateInput,
): Promise<Record<string, unknown>> {
  if (input.action) return handleSendJobAction(env, accountId, sendJobId, input);
  if (input.letterHtml !== undefined || input.subject !== undefined) {
    return updateRemainingLetter(env, accountId, sendJobId, input);
  }

  const job = await env.DB.prepare(
    "SELECT id, mail_credential_id, status FROM send_jobs WHERE id = ? AND account_id = ? AND deleted_at IS NULL",
  )
    .bind(sendJobId, accountId)
    .first<{ id: string; mail_credential_id: string; status: string }>();
  if (!job) throw new Error("Utskicket hittades inte");
  if (!["pending", "sending"].includes(job.status))
    throw new Error("Takt kan bara ändras för ett pågående utskick");

  const rate = parseRateInput(input);
  await env.DB.prepare(
    "UPDATE send_jobs SET daily_limit = ?, next_daily_limit = ?, limit_switch_at = ? WHERE id = ? AND account_id = ?",
  )
    .bind(rate.dailyLimit, rate.nextDailyLimit, rate.limitSwitchAt, sendJobId, accountId)
    .run();

  const providerQuota = await remainingQuotaForCredential(env, accountId, job.mail_credential_id);
  if (providerQuota.remaining > 0)
    await enqueueWithinLimits(env, sendJobId, providerQuota.remaining);
  return rate;
}

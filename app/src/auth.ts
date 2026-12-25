import {
  hashPassword,
  verifyPassword,
  randomId,
  randomVerificationCode,
  sha256Hex,
  encryptSecret,
  decryptSecret,
  deriveKey,
} from "../../shared/crypto";
import { sendSmtpMail } from "../../shared/smtp";
import { sendResendMail } from "../../shared/resend";
import { htmlToText } from "../../shared/html";
import { validateMailboxAddress } from "../../shared/input-safety";
import { generateTotpSecret, totpAuthUri, verifyTotpCode } from "../../shared/totp";
import {
  assertNotLastAdmin,
  KEEPS_AN_ADMIN,
  createAccount,
  getAccountByEmail,
  getAccountById,
  verifyAccountEmail,
  deleteAccount,
  purgeAccountData,
  type Env, publicOrigin
} from "./db";
import { clearAttempts, enforceAttemptLimit } from "./rate-limit";

const SESSION_TTL_SECONDS = 60 * 60 * 24 * 30; // 30 dagar
const RESET_TTL_MS = 30 * 60 * 1000; // 30 min
const TOTP_SETUP_TTL_SECONDS = 10 * 60;
const SESSION_BINDING_PREFIX = "sessionbind:";
const TOTP_SECRET_PREFIX = "enc:v1:";
// A TOTP code stays valid for a few time steps; remember used ones so a code
// seen once cannot be replayed within that window.
const TOTP_USED_TTL_SECONDS = 120;

// TOTP secrets are stored encrypted under a key derived for that purpose. Rows
// written before this have the plain base32 secret and are still read as is.
async function sealTotpSecret(env: Env, secret: string): Promise<string> {
  return TOTP_SECRET_PREFIX + (await encryptSecret(secret, await deriveKey(env.MAIL_CRED_KEY, "totp-secret")));
}
async function openTotpSecret(env: Env, stored: string): Promise<string> {
  if (!stored.startsWith(TOTP_SECRET_PREFIX)) return stored;
  return decryptSecret(
    stored.slice(TOTP_SECRET_PREFIX.length),
    await deriveKey(env.MAIL_CRED_KEY, "totp-secret"),
  );
}
async function verifyAccountTotp(
  env: Env,
  account: Record<string, unknown>,
  code: string,
): Promise<boolean> {
  if (typeof code !== "string") return false;
  const secret = await openTotpSecret(env, account.totp_secret as string);
  if (!(await verifyTotpCode(secret, code))) return false;
  const key = `totp-used:${account.id as string}:${code}`;
  if (await env.SESSIONS.get(key)) return false;
  await env.SESSIONS.put(key, "1", { expirationTtl: TOTP_USED_TTL_SECONDS });
  return true;
}

// Ett tal har ingen längd och skulle annars slinka förbi kravet.
function assertPassword(password: unknown): void {
  if (typeof password !== "string" || password.length < 10)
    throw new Error("Lösenordet måste vara minst 10 tecken");
}

function normalizeAccountEmail(value: string): string {
  if (typeof value !== "string") throw new Error("Ogiltig e-postadress");
  const email = validateMailboxAddress(value, "e-postadress").toLocaleLowerCase("sv-SE");
  if (email.length > 254) throw new Error("E-postadressen är för lång");
  return email;
}

// Brute-force-spärrar (försök inom glidande fönster). Lösenords-/TOTP-koll
// och e-postverifiering har annars inga försöksgränser — utan detta är en
// 6-siffrig TOTP/verifieringskod gissningsbar med tillräckligt många anrop.
const LOGIN_MAX_ATTEMPTS = 10;
const LOGIN_WINDOW_SECONDS = 15 * 60;
const CODE_MAX_ATTEMPTS = 10;
const CODE_WINDOW_SECONDS = 60 * 60;

// Dummy-hash att verifiera mot när e-posten inte finns, så att en inloggning
// mot en okänd adress kostar lika mycket tid (PBKDF2) som en mot en känd —
// annars skulle svarstiden avslöja vilka adresser som är registrerade.
const DUMMY_SALT = "AAAAAAAAAAAAAAAAAAAAAA=="; // 16 nollbytes, base64
const DUMMY_HASH = "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=";

interface SessionEnvelope {
  accountId: string;
  credentialVersion: string;
  authenticatedAt: number;
  // When the session expires (ms). Missing on sessions written before this field existed.
  expiresAt?: number;
}

export interface SessionContext {
  account: Awaited<ReturnType<typeof getAccountById>>;
  authenticatedAt: number;
}

async function credentialVersion(account: Record<string, unknown>): Promise<string> {
  // Bind sessionen till de autentiseringsuppgifter som gällde när den skapades.
  // Lösenordsbyte/reset och TOTP-byte ändrar fingeravtrycket och återkallar
  // därmed alla gamla sessioner utan att KV-nycklar behöver räknas upp.
  return sha256Hex(
    [
      String(account.id ?? ""),
      String(account.password_hash ?? ""),
      String(account.password_salt ?? ""),
      String(account.totp_enabled ?? 0),
      String(account.totp_secret ?? ""),
      // Incremented on every disable/enable, so a session verified before a
      // disable cannot become valid again when the account is re-enabled.
      String(account.security_version ?? 0),
    ].join("|"),
  );
}

export async function writeSession(
  env: Env,
  sessionToken: string,
  account: Record<string, unknown>,
  authenticatedAt = Date.now(),
  ttlSeconds = SESSION_TTL_SECONDS,
): Promise<void> {
  // For local authentication, this must be the snapshot whose factors were verified.
  if (account.disabled) throw new Error("Konto saknas eller är inaktiverat");
  const envelope: SessionEnvelope = {
    accountId: account.id as string,
    credentialVersion: await credentialVersion(account),
    authenticatedAt,
    expiresAt: Date.now() + ttlSeconds * 1000,
  };
  // `session:<token>` keeps the old format (the account id only), so an older
  // Worker version serving requests during a rollout still recognises the
  // session. The binding is stored separately and written first, so a visible
  // session always has its binding.
  await env.SESSIONS.put(`${SESSION_BINDING_PREFIX}${sessionToken}`, JSON.stringify(envelope), {
    expirationTtl: Math.max(60, ttlSeconds),
  });
  await env.SESSIONS.put(`session:${sessionToken}`, envelope.accountId, {
    expirationTtl: Math.max(60, ttlSeconds),
  });
}

// Seconds the session still has to live, so that rewriting it never extends its lifetime. It reads
// the binding without checking the credentials, because it is used right after they changed.
export async function sessionRemainingSeconds(
  env: Env,
  sessionToken: string,
): Promise<number> {
  const raw = await env.SESSIONS.get(`${SESSION_BINDING_PREFIX}${sessionToken}`);
  let expiresAt: unknown;
  try {
    expiresAt = raw ? (JSON.parse(raw) as SessionEnvelope).expiresAt : undefined;
  } catch {
    expiresAt = undefined;
  }
  // A missing binding means the session no longer exists. Only an existing legacy
  // binding without expiresAt gets the conservative 24-hour fallback.
  if (!raw) return 0;
  if (typeof expiresAt !== "number" || !Number.isFinite(expiresAt)) return 24 * 60 * 60;
  const left = Math.ceil((expiresAt - Date.now()) / 1000);
  // 0 means the session has run out; KV needs at least 60 seconds for one that has not.
  return left <= 0 ? 0 : Math.min(SESSION_TTL_SECONDS, left);
}

export async function getSessionContext(
  env: Env,
  sessionToken: string | null,
): Promise<SessionContext | null> {
  if (!sessionToken) return null;
  const accountId = await env.SESSIONS.get(`session:${sessionToken}`);
  if (!accountId) return null;
  const raw = await env.SESSIONS.get(`${SESSION_BINDING_PREFIX}${sessionToken}`);
  // Older sessions have no binding to the current credential version and
  // cannot be verified. The security upgrade deliberately signs them out once
  // instead of keeping them alive.
  if (!raw) return null;

  let session: SessionEnvelope;
  try {
    session = JSON.parse(raw) as SessionEnvelope;
  } catch {
    return null;
  }
  // Logout deletes `session:<token>`; the binding alone is never enough.
  if (session.accountId !== accountId) return null;
  if (typeof session.expiresAt === "number" && Date.now() >= session.expiresAt) return null;
  if (!session.accountId || !session.credentialVersion || !Number.isFinite(session.authenticatedAt))
    return null;

  const account = await getAccountById(env.DB, session.accountId);
  if (!account || account.disabled) return null;
  const currentVersion = await credentialVersion(account as Record<string, unknown>);
  if (currentVersion !== session.credentialVersion) return null;
  return { account, authenticatedAt: session.authenticatedAt };
}

export async function signup(
  env: Env,
  email: string,
  password: string,
): Promise<{ accountId: string; verified?: true }> {
  email = normalizeAccountEmail(email);
  assertPassword(password);
  let existing = await getAccountByEmail(env.DB, email);
  if (
    existing &&
    !existing.email_verified &&
    !existing.is_admin &&
    !existing.deletion_requested_at &&
    systemMailConfigured(env)
  ) {
    // Nobody has proven ownership of this address yet. Let a fresh signup
    // replace the pending account, so a lost code can be retried and a
    // pre-registration cannot block the real owner.
    await purgeAccountData(env, existing.id as string);
    existing = null;
  }
  if (existing) {
    // With system e-mail the response must not reveal which addresses are
    // registered: do the same work and answer exactly like a fresh signup. The
    // address owner gets a notice instead of a code, so the decoy id can never
    // be verified and a pre-registered account is recoverable via password reset.
    if (systemMailConfigured(env)) {
      // Mirror the work of a fresh signup (hash, one write, one mail) so the
      // response time does not reveal that the address exists.
      await hashPassword(password);
      randomVerificationCode();
      await env.DB.prepare("UPDATE accounts SET id = id WHERE id = ?").bind(existing.id).run();
      try {
        // Limit notices per address so signup cannot be used to mail-bomb it.
        await enforceAttemptLimit(env, "signup-notice", email, {
          max: 3,
          windowSeconds: 3600,
        });
        await sendSystemMail(
          env,
          email,
          "Någon försökte skapa ett konto — Politiker Kontakt",
          "<p>Någon försökte skapa ett konto med din e-postadress, men det finns redan ett. Om det var du kan du välja Glömt lösenord på inloggningssidan. Annars kan du bortse från det här mejlet.</p>",
        );
      } catch {
        // Same outward behavior whether or not the notice could be sent.
      }
      // Samma form som ett riktigt id, annars avslöjar svaret att adressen finns.
      return { accountId: randomId() };
    }
    throw new Error("E-postadressen är redan registrerad");
  }

  const { hash, salt } = await hashPassword(password);
  const code = randomVerificationCode();
  const accountId = await createAccount(env.DB, {
    email,
    passwordHash: hash,
    passwordSalt: salt,
    verificationCode: code,
  });

  // A self-hosted install without system e-mail cannot send the code, so the
  // account is verified directly; production always has e-mail configured.
  if (!systemMailConfigured(env)) {
    await verifyAccountEmail(env.DB, accountId, code);
    return { accountId, verified: true };
  }

  await sendSystemMail(
    env,
    email,
    "Bekräfta din e-postadress — Politiker Kontakt",
    verificationEmailHtml(code),
  );

  return { accountId };
}

export async function verifyEmail(env: Env, accountId: string, code: string): Promise<void> {
  await enforceAttemptLimit(env, "verify", accountId, {
    max: CODE_MAX_ATTEMPTS,
    windowSeconds: CODE_WINDOW_SECONDS,
  });
  const ok = await verifyAccountEmail(env.DB, accountId, code);
  if (!ok) {
    throw new Error("Felaktig eller utgången kod");
  }
  await clearAttempts(env, "verify", accountId);
}

export async function login(
  env: Env,
  email: string,
  password: string,
  totpCode?: string,
  clientIp?: string | null,
): Promise<{ sessionToken: string }> {
  // Spärren gäller per e-post och räknar även försök mot icke-existerande
  // konton — annars skulle ett uteblivet lockout avslöja vilka adresser som
  // saknas. Misslyckade inloggningar (fel konto/lösenord/TOTP) räknas upp,
  // ett lyckat login nollställer.
  email = normalizeAccountEmail(email);
  // Per address and client first, so one client cannot lock the owner out; a
  // higher per-address cap still stops a guess spread over many clients.
  if (clientIp)
    await enforceAttemptLimit(env, "login-client", `${email}|${clientIp}`, {
      max: LOGIN_MAX_ATTEMPTS,
      windowSeconds: LOGIN_WINDOW_SECONDS,
    });
  await enforceAttemptLimit(env, "login", email, {
    max: clientIp ? LOGIN_MAX_ATTEMPTS * 5 : LOGIN_MAX_ATTEMPTS,
    windowSeconds: LOGIN_WINDOW_SECONDS,
  });

  const account = await getAccountByEmail(env.DB, email);

  // Verifiera lösenordet INNAN något kontospecifikt tillstånd avslöjas.
  // Allt som gäller ett enskilt konto (inaktiverat, overifierat) får bara
  // visas för den som redan bevisat lösenordet — annars kan felmeddelandena
  // användas för att kartlägga vilka adresser som är registrerade. Okända
  // konton verifieras mot en dummy så svarstiden blir densamma.
  const passwordOk = await verifyPassword(
    password,
    (account?.password_hash as string) ?? DUMMY_HASH,
    (account?.password_salt as string) ?? DUMMY_SALT,
  );
  if (!account || !passwordOk) {
    throw new Error("Fel e-post eller lösenord");
  }

  if (account.disabled)
    throw new Error("Kontot är inaktiverat — kontakta support om du tror detta är ett fel");
  if (!account.email_verified) throw new Error("E-postadressen är inte verifierad än");

  if (account.totp_enabled) {
    if (!totpCode) throw new Error("TOTP_REQUIRED");
    const validTotp = await verifyAccountTotp(env, account, totpCode);
    if (!validTotp) {
      throw new Error("Fel TOTP-kod");
    }
  }

  await clearAttempts(env, "login", email);
  if (clientIp) await clearAttempts(env, "login-client", `${email}|${clientIp}`);
  const sessionToken = randomId() + randomId();
  await writeSession(env, sessionToken, account);
  return { sessionToken };
}

const OAUTH_TOTP_PREFIX = "oauth-totp:";
export const OAUTH_TOTP_TTL_SECONDS = 5 * 60;

// Ett externt inloggningssätt ersätter lösenordet, inte den andra faktorn.
// Returnerar en tillfällig nyckel när kontot kräver en TOTP-kod, annars null.
export async function startOAuthTotp(env: Env, accountId: string, sessionSeconds?: number): Promise<string | null> {
  const account = await getAccountById(env.DB, accountId);
  if (!account?.totp_enabled) return null;
  const pending = randomId() + randomId();
  const value = sessionSeconds ? `${accountId}|${sessionSeconds}` : accountId;
  await env.SESSIONS.put(`${OAUTH_TOTP_PREFIX}${pending}`, value, {
    expirationTtl: OAUTH_TOTP_TTL_SECONDS,
  });
  return pending;
}

export async function hasPendingOAuthTotp(env: Env, pending: string | null): Promise<boolean> {
  return Boolean(pending && (await env.SESSIONS.get(`${OAUTH_TOTP_PREFIX}${pending}`)));
}

export async function completeOAuthTotp(
  env: Env,
  pending: string | null,
  totpCode: string,
): Promise<{ sessionToken: string; sessionSeconds?: number }> {
  const value = pending ? await env.SESSIONS.get(`${OAUTH_TOTP_PREFIX}${pending}`) : null;
  const [accountId, sessionSeconds] = (value ?? "").split("|");
  if (!accountId) throw new Error("Inloggningen har gått ut — börja om");
  await enforceAttemptLimit(env, "oauth-totp", accountId, {
    max: LOGIN_MAX_ATTEMPTS,
    windowSeconds: LOGIN_WINDOW_SECONDS,
  });
  const account = await getAccountById(env.DB, accountId);
  if (!account || account.disabled) throw new Error("Konto saknas eller är inaktiverat");
  if (!(await verifyAccountTotp(env, account, totpCode))) throw new Error("Fel TOTP-kod");
  // KV kan inte förbrukas atomärt: två samtidiga anrop får inte båda en session.
  await enforceAttemptLimit(env, "oauth-totp-used", pending as string, { max: 1, windowSeconds: OAUTH_TOTP_TTL_SECONDS });
  await env.SESSIONS.delete(`${OAUTH_TOTP_PREFIX}${pending}`);
  await clearAttempts(env, "oauth-totp", accountId);
  const sessionToken = randomId() + randomId();
  if (sessionSeconds) await writeSession(env, sessionToken, account, Date.now(), Number(sessionSeconds));
  else await writeSession(env, sessionToken, account);
  return { sessionToken, sessionSeconds: sessionSeconds ? Number(sessionSeconds) : undefined };
}

export async function getAccountFromSession(env: Env, sessionToken: string | null) {
  return (await getSessionContext(env, sessionToken))?.account ?? null;
}

export async function reauthenticateAccount(
  env: Env,
  accountId: string,
  password?: string,
  totpCode?: string,
): Promise<Record<string, unknown>> {
  const account = await getAccountById(env.DB, accountId);
  if (!account || account.disabled) throw new Error("Konto saknas eller är inaktiverat");

  await enforceAttemptLimit(env, "reauth", accountId, {
    max: LOGIN_MAX_ATTEMPTS,
    windowSeconds: LOGIN_WINDOW_SECONDS,
  });

  let verifiedFactor = false;
  if (account.password_set_by_user) {
    const passwordOk = await verifyPassword(
      password ?? "",
      account.password_hash as string,
      account.password_salt as string,
    );
    if (!passwordOk) {
      throw new Error("Fel lösenord");
    }
    verifiedFactor = true;
  }

  if (account.totp_enabled) {
    if (!totpCode) throw new Error("TOTP_REQUIRED");
    const validTotp = await verifyAccountTotp(env, account, totpCode);
    if (!validTotp) {
      throw new Error("Fel TOTP-kod");
    }
    verifiedFactor = true;
  }

  if (!verifiedFactor) throw new Error("Bekräfta kontot med ditt externa inloggningssätt");
  await clearAttempts(env, "reauth", accountId);
  return account;
}

export async function requestPasswordReset(
  env: Env,
  email: string,
  defer?: (work: Promise<unknown>) => void,
): Promise<void> {
  email = normalizeAccountEmail(email);
  // Counted for known and unknown addresses alike, and a refusal is silent, so
  // neither mail-bombing nor the response reveals which addresses exist.
  try {
    await enforceAttemptLimit(env, "reset-request", email, { max: 3, windowSeconds: 3600 });
  } catch {
    return;
  }
  const account = await getAccountByEmail(env.DB, email);
  if (!account) {
    // Same database work as for a known address, so timing does not tell them apart.
    await env.DB.prepare("UPDATE accounts SET reset_token = reset_token WHERE id = ?")
      .bind(crypto.randomUUID())
      .run();
    return; // avslöja inte om e-posten finns eller inte
  }

  const token = randomId() + randomId();
  await env.DB.prepare("UPDATE accounts SET reset_token = ?, reset_expires_at = ? WHERE id = ?")
    .bind(await sha256Hex(token), Date.now() + RESET_TTL_MS, account.id)
    .run();

  const resetUrl = `${publicOrigin(env)}/?reset=${token}`;
  const send = sendSystemMail(
    env,
    email,
    "Återställ ditt lösenord — Politiker Kontakt",
    `<p>Klicka för att återställa ditt lösenord: <a href="${resetUrl}">${resetUrl}</a></p><p>Länken gäller i 30 minuter. Om du inte begärt detta kan du ignorera mejlet.</p>`,
  );
  // The mail goes out in the background so the response time is the same for
  // every address; a failed send is swallowed like an unknown address.
  if (defer) defer(send.catch(() => {}));
  else await send;
}

export async function resetPassword(env: Env, token: string, newPassword: string): Promise<void> {
  assertPassword(newPassword);

  const account = await env.DB.prepare(
    "SELECT id, email, reset_expires_at, email_verified FROM accounts WHERE reset_token = ?",
  )
    .bind(await sha256Hex(String(token)))
    .first<{ id: string; email: string; reset_expires_at: number; email_verified: number }>();
  if (!account || Date.now() > account.reset_expires_at) {
    throw new Error("Återställningslänken är ogiltig eller har gått ut");
  }

  const { hash, salt } = await hashPassword(newPassword);

  // Nollställ inloggningsspärren FÖRE token-/lösenordsuppdateringen. När
  // lösenordet skrivs ändras sessionernas credential-fingerprint automatiskt,
  // så alla gamla sessioner blir ogiltiga vid nästa request.
  await clearAttempts(env, "login", account.email);

  const statements = [
    env.DB.prepare(
      "UPDATE accounts SET password_hash = ?, password_salt = ?, password_set_by_user = 1, email_verified = 1, reset_token = NULL, reset_expires_at = NULL WHERE id = ?",
    ).bind(hash, salt, account.id),
    // API keys outlive a password change otherwise, which would let a key made
    // from a hijacked session survive the reset.
    env.DB.prepare("DELETE FROM api_keys WHERE account_id = ?").bind(account.id),
  ];
  // The address was never verified, so whoever pre-registered it may have left
  // secrets behind. Revoke them now that the real owner takes the account over.
  if (!account.email_verified)
    statements.push(
      // Jobs reference mail credentials, so remove them first (recipients cascade).
      env.DB.prepare("DELETE FROM send_reservations WHERE account_id = ?").bind(account.id),
      env.DB.prepare("DELETE FROM send_log WHERE account_id = ?").bind(account.id),
      env.DB.prepare("DELETE FROM send_jobs WHERE account_id = ?").bind(account.id),
      env.DB.prepare("DELETE FROM mail_credentials WHERE account_id = ?").bind(account.id),
      env.DB.prepare("DELETE FROM api_keys WHERE account_id = ?").bind(account.id),
      env.DB.prepare("DELETE FROM oauth_identities WHERE account_id = ?").bind(account.id),
    );
  await env.DB.batch(statements);
}

export async function startTotpSetup(
  env: Env,
  accountId: string,
): Promise<{ secret: string; authUri: string }> {
  const account = await getAccountById(env.DB, accountId);
  if (!account) throw new Error("Konto saknas");
  // En ny hemlighet får inte ersätta en aktiv utan att den gamla först stängs av,
  // vilket kräver den nuvarande koden.
  if (account.totp_enabled) throw new Error("Stäng av 2FA innan du aktiverar den på nytt");
  const secret = generateTotpSecret();

  // Byt inte ut en aktiv TOTP-hemlighet förrän den nya koden verifierats.
  // Pending-hemligheten ligger kortlivat i KV; befintlig 2FA fortsätter gälla.
  await env.SESSIONS.put(`totp-pending:${accountId}`, await sealTotpSecret(env, secret), {
    expirationTtl: TOTP_SETUP_TTL_SECONDS,
  });
  return { secret, authUri: totpAuthUri(secret, account.email as string) };
}

export async function confirmTotpSetup(env: Env, accountId: string, code: string): Promise<void> {
  await enforceAttemptLimit(env, "totp-setup", accountId, {
    max: CODE_MAX_ATTEMPTS,
    windowSeconds: CODE_WINDOW_SECONDS,
  });
  if ((await getAccountById(env.DB, accountId))?.totp_enabled)
    throw new Error("Stäng av 2FA innan du aktiverar den på nytt");
  const sealed = await env.SESSIONS.get(`totp-pending:${accountId}`);
  if (!sealed) throw new Error("Ingen TOTP-uppsättning pågår eller så har den gått ut");
  const secret = await openTotpSecret(env, sealed);
  const valid = await verifyTotpCode(secret, code);
  if (!valid) {
    throw new Error("Fel kod — kontrollera att klockan på din enhet är rätt");
  }
  await clearAttempts(env, "totp-setup", accountId);
  await env.DB.prepare("UPDATE accounts SET totp_secret = ?, totp_enabled = 1 WHERE id = ?")
    .bind(await sealTotpSecret(env, secret), accountId)
    .run();
  await env.SESSIONS.delete(`totp-pending:${accountId}`);
}

export async function setPassword(env: Env, accountId: string, newPassword: string): Promise<Record<string, unknown>> {
  assertPassword(newPassword);
  const { hash, salt } = await hashPassword(newPassword);
  const [accountResult] = await env.DB.batch([
    env.DB.prepare(
      "UPDATE accounts SET password_hash = ?, password_salt = ?, password_set_by_user = 1, reset_token = NULL, reset_expires_at = NULL WHERE id = ? RETURNING *",
    ).bind(hash, salt, accountId),
    env.DB.prepare("DELETE FROM api_keys WHERE account_id = ?").bind(accountId),
  ]);
  const updated = accountResult.results?.[0] as Record<string, unknown> | undefined;
  if (!updated) throw new Error("Konto saknas");
  return updated;
}

export async function disableTotp(env: Env, accountId: string): Promise<void> {
  await env.DB.prepare("UPDATE accounts SET totp_enabled = 0, totp_secret = NULL WHERE id = ?")
    .bind(accountId)
    .run();
  await env.SESSIONS.delete(`totp-pending:${accountId}`);
}

// Admin-initierad: till skillnad från requestPasswordReset (självbetjäning,
// avslöjar aldrig om kontot finns) känner admin redan till kontot, så vi
// skickar alltid länken direkt.
export async function adminResetPassword(env: Env, targetAccountId: string): Promise<void> {
  const account = await getAccountById(env.DB, targetAccountId);
  if (!account) throw new Error("Konto saknas");

  const token = randomId() + randomId();
  await env.DB.prepare("UPDATE accounts SET reset_token = ?, reset_expires_at = ? WHERE id = ?")
    .bind(await sha256Hex(token), Date.now() + RESET_TTL_MS, targetAccountId)
    .run();

  const resetUrl = `${publicOrigin(env)}/?reset=${token}`;
  await sendSystemMail(
    env,
    account.email as string,
    "Återställ ditt lösenord — Politiker Kontakt",
    `<p>En administratör har begärt en lösenordsåterställning åt dig. Klicka för att sätta ett nytt lösenord: <a href="${resetUrl}">${resetUrl}</a></p><p>Länken gäller i 30 minuter. Kontakta oss om du inte förväntade dig detta.</p>`,
  );
}

export async function setAccountDisabled(
  env: Env,
  targetAccountId: string,
  disabled: boolean,
): Promise<void> {
  if (disabled) await assertNotLastAdmin(env, targetAccountId, "inaktivera");
  const statements = [
    env.DB.prepare(
      `UPDATE accounts SET disabled = ?1, security_version = security_version + 1
        WHERE id = ?2 AND deletion_requested_at IS NULL AND (?1 = 0 OR ${KEEPS_AN_ADMIN})`,
    ).bind(disabled ? 1 : 0, targetAccountId),
  ];
  // A disabled account must stop sending: abort its running jobs so neither
  // queued messages nor the cron re-enqueue keep delivering mail.
  if (disabled)
    statements.push(
      env.DB.prepare(
        `UPDATE send_jobs SET status = 'aborted', finished_at = ?1 WHERE account_id = ?2 AND status IN ('pending', 'sending')
           AND EXISTS (SELECT 1 FROM accounts WHERE id = ?2 AND disabled = 1)`,
      ).bind(Date.now(), targetAccountId),
    );
  const written = await env.DB.batch(statements);
  if (disabled && written?.[0]?.meta?.changes === 0) {
    const active = await env.DB.prepare("SELECT 1 FROM accounts WHERE id = ? AND deletion_requested_at IS NULL")
      .bind(targetAccountId)
      .first();
    throw new Error(
      active
        ? "Kan inte inaktivera det sista admin-kontot — utse en annan administratör först"
        : "Kontot finns inte längre",
    );
  }
}

// Självbetjäning: kontoinnehavaren raderar sitt EGET konto permanent. Kräver
// återautentisering — lösenord om ett sådant är satt av användaren, och TOTP
// om 2FA är aktiverat — så att en kapad men inte återautentiserad session inte
// kan radera kontot. Konton skapade enbart via OAuth (utan eget lösenord och
// utan 2FA) bekräftas av den aktiva sessionen i sig.
export async function deleteOwnAccount(
  env: Env,
  accountId: string,
  password?: string,
  totpCode?: string,
): Promise<void> {
  const account = await getAccountById(env.DB, accountId);
  if (!account) throw new Error("Konto saknas");

  // Local factors must use the same rate-limited reauthentication path as
  // other sensitive account changes. OAuth-only accounts are protected by
  // secure-index's fresh-session gate before this function is reached.
  if (account.password_set_by_user || account.totp_enabled) {
    await reauthenticateAccount(env, accountId, password, totpCode);
  }

  await deleteAccount(env, accountId);
}

// Kanalordning: Resend -> system-SMTP (iCloud). Cloudflare Email Service ingår
// inte i kedjan än; nu när send_email-bindingen släpper samma noreply-adress
// finns inget som hindrar den, men att lägga in ledet är ett eget beslut.
export function systemMailConfigured(env: Env): boolean {
  return Boolean(env.RESEND_API_KEY || env.SYSTEM_SMTP_HOST);
}

export async function sendSystemMail(
  env: Env,
  to: string,
  subject: string,
  html: string,
): Promise<void> {
  if (env.RESEND_API_KEY) {
    try {
      await sendResendMail(env.RESEND_API_KEY, {
        to,
        // Resend kräver att avsändaren ligger på en verifierad domän; Return-Path och
        // dess DNS-poster hanteras separat i Resend.
        from: `Politiker Kontakt <${env.SYSTEM_FROM_ADDRESS}>`,
        subject,
        html,
        text: htmlToText(html),
      });
      return;
    } catch (e) {
      console.warn(
        `systemmail: Resend misslyckades (${String(e).slice(0, 120)}), faller tillbaka på system-SMTP`,
      );
    }
  }

  await sendSmtpMail(
    {
      host: env.SYSTEM_SMTP_HOST,
      port: parseInt(env.SYSTEM_SMTP_PORT, 10),
      user: env.SYSTEM_SMTP_USER,
      password: env.SYSTEM_SMTP_PASSWORD,
      fromAddress: env.SYSTEM_FROM_ADDRESS,
    },
    { to, subject, html },
  );
}

function verificationEmailHtml(code: string): string {
  return `<p>Hej!</p><p>Din verifieringskod är: <strong>${code}</strong></p><p>Koden gäller i 30 minuter.</p>`;
}

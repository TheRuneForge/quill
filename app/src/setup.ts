// The setup wizard: creates the first administrator and saves the system mail
// settings from the browser. It answers only requests that carry a valid
// Cloudflare Access token (src/access-jwt.ts), and only while no administrator
// exists, or to a signed-in administrator who runs it again.
import {
  decryptSecret,
  deriveKey,
  encryptSecret,
  hashPassword,
  randomId,
} from "../../shared/crypto";
import { validateMailboxAddress, assertNoControlCharacters } from "../../shared/input-safety";
import { testSmtpAuth } from "../../shared/smtp";
import { accessConfigured, verifyAccessJwt } from "./access-jwt";
import { adminEmails } from "./access-admin";
import { getSessionContext, writeSession } from "./auth";
import { getAccountByEmail, type Env } from "./db";
import { validateGenericSmtpEndpoint } from "./mail-credentials";
import { publicMessage } from "./public-error";
import { enforceAttemptLimit } from "./rate-limit";

const SETTINGS_KEY = "system_mail";
const PAGES = new Set(["/setup", "/setup.html", "/setup.js"]);
const CONFIGURED_HOST = "__PUBLIC_HOST__";
const ADMIN_TTL_MS = 10 * 60 * 1000;
const NO_ADMIN_TTL_MS = 10 * 1000;
// Short, because another Worker instance does not see a save until its copy expires.
const OVERRIDES_TTL_MS = 10 * 1000;

let adminCache: { value: boolean; at: number } | null = null;
let overridesCache: { value: Record<string, string>; at: number } | null = null;

/** Test hook: forget what this instance cached. */
export function resetSetupCaches(): void {
  adminCache = null;
  overridesCache = null;
}

interface StoredMail {
  kind: "smtp" | "resend";
  from: string;
  notifyEmail?: string;
  smtp?: { host: string; port: number; user: string; password: string };
  resendApiKey?: string;
}

function json(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "Content-Type": "application/json", "Cache-Control": "no-store" },
  });
}

function cookie(req: Request, name: string): string | null {
  for (const part of (req.headers.get("Cookie") ?? "").split(";")) {
    const at = part.indexOf("=");
    if (at > 0 && part.slice(0, at).trim() === name) return part.slice(at + 1).trim();
  }
  return null;
}

// For code that creates the first administrator itself, so `/` stops redirecting to /setup at once.
export function markAdminExists(): void {
  adminCache = { value: true, at: Date.now() };
}

export async function hasAdminAccount(env: Env): Promise<boolean> {
  if (adminCache && Date.now() - adminCache.at < (adminCache.value ? ADMIN_TTL_MS : NO_ADMIN_TTL_MS))
    return adminCache.value;
  const row = await env.DB.prepare(
    "SELECT 1 AS found FROM accounts WHERE is_admin = 1 AND deletion_requested_at IS NULL LIMIT 1",
  ).first();
  adminCache = { value: Boolean(row), at: Date.now() };
  return adminCache.value;
}

/** True while the wizard is on and still waiting for the first administrator. */
export async function setupPending(env: Env): Promise<boolean> {
  // Without an ADMIN_EMAIL nobody can pass the wizard, so it counts as off.
  if (!accessConfigured(env) || adminEmails(env).length === 0) return false;
  try {
    return !(await hasAdminAccount(env));
  } catch {
    return false; // Migrations not applied yet: do not trap visitors on the wizard.
  }
}

async function settingsKey(env: Env): Promise<string> {
  return deriveKey(env.MAIL_CRED_KEY, "app-settings");
}

async function readMail(env: Env): Promise<StoredMail | null> {
  const row = await env.DB.prepare("SELECT value FROM app_settings WHERE key = ?")
    .bind(SETTINGS_KEY)
    .first<{ value: string }>();
  if (!row) return null;
  return JSON.parse(await decryptSecret(row.value, await settingsKey(env))) as StoredMail;
}

/** Values the wizard saved, for the settings the build left empty. */
export async function storedEnvOverrides(env: Env): Promise<Record<string, string>> {
  if (overridesCache && Date.now() - overridesCache.at < OVERRIDES_TTL_MS) return overridesCache.value;
  const overrides: Record<string, string> = {};
  try {
    if (env.MAIL_CRED_KEY) {
      const mail = await readMail(env);
      if (mail) {
        const set = (name: keyof Env, value: string | undefined) => {
          if (value && !env[name]) overrides[name] = value;
        };
        set("SYSTEM_FROM_ADDRESS", mail.from);
        set("FEEDBACK_NOTIFY_EMAIL", mail.notifyEmail);
        // A mail provider set at build time wins as a whole; the build's default
        // SMTP port must not be mixed with a host saved here.
        if (!env.RESEND_API_KEY && !env.SYSTEM_SMTP_HOST) {
          if (mail.kind === "resend" && mail.resendApiKey) overrides.RESEND_API_KEY = mail.resendApiKey;
          else if (mail.smtp) {
            overrides.SYSTEM_SMTP_HOST = mail.smtp.host;
            overrides.SYSTEM_SMTP_PORT = String(mail.smtp.port);
            overrides.SYSTEM_SMTP_USER = mail.smtp.user;
            overrides.SYSTEM_SMTP_PASSWORD = mail.smtp.password;
          }
        }
      }
    }
  } catch {
    // No table yet, or an unreadable value: the build's own settings apply.
  }
  overridesCache = { value: overrides, at: Date.now() };
  return overrides;
}

async function adminSession(req: Request, env: Env): Promise<boolean> {
  const session = await getSessionContext(env, cookie(req, "session"));
  return Boolean(session?.account?.is_admin);
}

async function createAdmin(
  env: Env,
  input: { email?: unknown; password?: unknown },
  accessIdentity: string,
): Promise<string> {
  if (typeof input.email !== "string" || typeof input.password !== "string")
    throw new Error("E-postadress och lösenord krävs");
  const email = validateMailboxAddress(input.email, "e-postadress").toLocaleLowerCase("sv-SE");
  if (email.length > 254) throw new Error("E-postadressen är för lång");
  // The administrator is the person Access let in, not whoever types an address.
  if (email !== accessIdentity.toLocaleLowerCase("sv-SE"))
    throw new Error("Adressen måste vara samma som du loggade in med i Cloudflare Access");
  // And only an address listed in ADMIN_EMAIL, as when signing in at /admin.
  if (!adminEmails(env).includes(email))
    throw new Error("Adressen finns inte i ADMIN_EMAIL");
  if (input.password.length < 12 || input.password.length > 1024)
    throw new Error("Lösenordet måste vara minst 12 tecken");
  // An account that already exists is never promoted: it may have been
  // registered by someone else before the wizard ran.
  if (await getAccountByEmail(env.DB, email))
    throw new Error("Det finns redan ett konto med den adressen. Välj en annan adress.");
  const { hash, salt } = await hashPassword(input.password);
  const result = await env.DB.prepare(
    `INSERT INTO accounts (id, email, password_hash, password_salt, password_set_by_user,
       email_verified, is_admin, daily_send_cap, created_at)
     SELECT ?, ?, ?, ?, 1, 1, 1, 200, ?
     WHERE NOT EXISTS (SELECT 1 FROM accounts WHERE is_admin = 1 AND deletion_requested_at IS NULL)`,
  )
    .bind(randomId(), email, hash, salt, Date.now())
    .run();
  if ((result.meta.changes ?? 0) < 1) throw new Error("Det finns redan en administratör");
  adminCache = { value: true, at: Date.now() };
  return email;
}

async function saveMail(env: Env, input: Record<string, unknown>) {
  if (!env.MAIL_CRED_KEY) throw new Error("MAIL_CRED_KEY saknas, så inget kan sparas krypterat än");
  const from = validateMailboxAddress(String(input.from ?? ""), "avsändaradress");
  const notify = String(input.notifyEmail ?? "").trim();
  const notifyEmail = notify ? validateMailboxAddress(notify, "adress för feedback") : undefined;
  let mail: StoredMail;
  if (input.kind === "resend") {
    const key = String(input.resendApiKey ?? "").trim();
    if (!key || key.length > 200 || /\s/.test(key)) throw new Error("Ogiltig Resend-nyckel");
    mail = { kind: "resend", from, notifyEmail, resendApiKey: key };
  } else if (input.kind === "smtp") {
    const { host, port } = validateGenericSmtpEndpoint(
      String(input.host ?? ""),
      Number(input.port),
    );
    const user = assertNoControlCharacters(String(input.user ?? ""), "SMTP-användarnamn");
    const password = String(input.password ?? "");
    if (!password || password.length > 4096) throw new Error("Ogiltigt SMTP-lösenord");
    await enforceAttemptLimit(env, "setup-smtp-test", "wizard", { max: 10, windowSeconds: 3600 });
    await testSmtpAuth({ host, port, user, password, fromAddress: from });
    mail = { kind: "smtp", from, notifyEmail, smtp: { host, port, user, password } };
  } else {
    throw new Error("Välj SMTP eller Resend");
  }
  const encrypted = await encryptSecret(JSON.stringify(mail), await settingsKey(env));
  // The write itself requires an administrator to exist, whatever any cache said.
  const saved = await env.DB.prepare(
    `INSERT INTO app_settings (key, value, updated_at)
     SELECT ?, ?, ? WHERE EXISTS (SELECT 1 FROM accounts WHERE is_admin = 1 AND deletion_requested_at IS NULL)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
  )
    .bind(SETTINGS_KEY, encrypted, Date.now())
    .run();
  if ((saved.meta.changes ?? 0) < 1) throw new Error("Det finns ingen administratör än");
  overridesCache = null;
}

async function status(req: Request, env: Env, url: URL, identity: string) {
  const admin = await hasAdminAccount(env);
  let mail: { kind: string; from: string } | null = null;
  try {
    const stored = env.MAIL_CRED_KEY ? await readMail(env) : null;
    if (stored) mail = { kind: stored.kind, from: stored.from };
  } catch {
    mail = null;
  }
  return {
    hasAdmin: admin,
    accessEmail: identity,
    host: { configured: CONFIGURED_HOST, current: url.host },
    mailKeyPresent: Boolean(env.MAIL_CRED_KEY),
    mail,
    buildMail: Boolean(env.RESEND_API_KEY || env.SYSTEM_SMTP_HOST),
  };
}

/** Answers /setup and /api/setup/*; returns null for every other path. */
export async function handleSetup(req: Request, env: Env, url: URL): Promise<Response | null> {
  const isApi = url.pathname.startsWith("/api/setup/");
  if (!PAGES.has(url.pathname) && !isApi) return null;
  // Not configured (self-hosted, or no Access application yet): the wizard does not exist.
  if (!accessConfigured(env)) return new Response("Not found", { status: 404 });
  const identity = await verifyAccessJwt(req, env);
  if (identity === null)
    return new Response("Forbidden", { status: 403, headers: { "Cache-Control": "no-store" } });

  try {
    // After the first administrator exists, only a signed-in administrator may run it again.
    if ((await hasAdminAccount(env)) && !(await adminSession(req, env)))
      return isApi
        ? json({ error: "Logga in som administratör för att köra guiden igen" }, 403)
        : new Response(null, { status: 302, headers: { Location: "/" } });

    if (!isApi) {
      if (url.pathname === "/setup.html")
        return new Response(null, { status: 308, headers: { Location: "/setup" } });
      const asset = await env.ASSETS.fetch(new Request(`${url.origin}${url.pathname}`));
      const headers = new Headers(asset.headers);
      headers.set("Cache-Control", "no-store");
      headers.set("X-Robots-Tag", "noindex, nofollow");
      return new Response(asset.body, { status: asset.status, headers });
    }

    if (url.pathname === "/api/setup/status" && req.method === "GET")
      return json(await status(req, env, url, identity));
    if (req.method !== "POST") return json({ error: "Metoden stöds inte" }, 405);
    const input = await req.json<Record<string, unknown>>();
    if (url.pathname === "/api/setup/admin") {
      const email = await createAdmin(env, input, identity);
      // Sign the new administrator in, so the next step can use the same visit.
      const account = await getAccountByEmail(env.DB, email);
      const token = randomId() + randomId();
      await writeSession(env, token, account as Record<string, unknown>);
      const response = json({ ok: true });
      response.headers.set(
        "Set-Cookie",
        `session=${token}; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=${60 * 60 * 24 * 30}`,
      );
      return response;
    }
    if (url.pathname === "/api/setup/mail") {
      // Mail settings change where account-recovery mail goes: only a signed-in administrator.
      if (!(await adminSession(req, env))) return json({ error: "Skapa administratören och logga in först" }, 403);
      await saveMail(env, input);
      return json({ ok: true });
    }
    return json({ error: "Not found" }, 404);
  } catch (error) {
    return json({ error: publicMessage(error, "Okänt fel") }, 400);
  }
}

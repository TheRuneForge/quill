// Installationsguiden: skapar den första administratören och sparar appens
// inställningar från webbläsaren. Den första administratören kräver
// installationskoden SETUP_CODE, som bara ägaren av installationen kan se.
// Därefter svarar guiden bara en inloggad administratör.
import {
  decryptSecret,
  deriveKey,
  encryptSecret,
  hashPassword,
  randomId,
  sha256Hex,
  timingSafeEqual,
} from "../../shared/crypto";
import { validateMailboxAddress, assertNoControlCharacters } from "../../shared/input-safety";
import { testSmtpAuth } from "../../shared/smtp";
import { getSessionContext, writeSession } from "./auth";
import { getAccountByEmail, type Env } from "./db";
import { validateGenericSmtpEndpoint } from "./mail-credentials";
import { publicMessage } from "./public-error";
import { enforceAttemptLimit } from "./rate-limit";

const SETTINGS_KEY = "system_mail";
const APP_KEY = "app";
// Kortare koder går att gissa sig till.
const MIN_CODE_LENGTH = 16;
const HOST_LABEL = /^[a-z0-9]([a-z0-9-]*[a-z0-9])?$/i;

/** Ett värdnamn med valfri port, till exempel brev.example.com eller localhost:8787. */
function isHostname(value: string): boolean {
  const [name, port, ...rest] = value.split(":");
  if (rest.length || name.length > 253 || (port !== undefined && !/^\d{1,5}$/.test(port))) return false;
  return name.split(".").every((label) => HOST_LABEL.test(label));
}

const textField = (value: unknown): string => (typeof value === "string" ? value.trim() : "");
const PAGES = new Set(["/setup", "/setup.html", "/setup.js"]);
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

interface StoredApp {
  publicHost?: string;
  turnstileSiteKey?: string;
  turnstileSecret?: string;
  googleClientId?: string;
  googleClientSecret?: string;
  microsoftClientId?: string;
  microsoftClientSecret?: string;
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

/**
 * True for a new installation: no administrator and no accounts at all. An
 * installation that already has users keeps working without one.
 */
export async function setupPending(env: Env): Promise<boolean> {
  try {
    if (await hasAdminAccount(env)) return false;
    return !(await env.DB.prepare("SELECT 1 AS found FROM accounts LIMIT 1").first());
  } catch {
    return false; // Migrations not applied yet: do not trap visitors on the wizard.
  }
}

async function settingsKey(env: Env): Promise<string> {
  return deriveKey(env.MAIL_CRED_KEY, "app-settings");
}

async function readSetting<T>(env: Env, key: string): Promise<T | null> {
  const row = await env.DB.prepare("SELECT value FROM app_settings WHERE key = ?")
    .bind(key)
    .first<{ value: string }>();
  if (!row) return null;
  return JSON.parse(await decryptSecret(row.value, await settingsKey(env))) as T;
}

async function writeSetting(env: Env, key: string, value: unknown): Promise<void> {
  const encrypted = await encryptSecret(JSON.stringify(value), await settingsKey(env));
  // The write itself requires an administrator to exist, whatever any cache said.
  const saved = await env.DB.prepare(
    `INSERT INTO app_settings (key, value, updated_at)
     SELECT ?, ?, ? WHERE EXISTS (SELECT 1 FROM accounts WHERE is_admin = 1 AND deletion_requested_at IS NULL)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
  )
    .bind(key, encrypted, Date.now())
    .run();
  if ((saved.meta.changes ?? 0) < 1) throw new Error("Det finns ingen administratör än");
  overridesCache = null;
}

const readMail = (env: Env) => readSetting<StoredMail>(env, SETTINGS_KEY);
const readApp = (env: Env) => readSetting<StoredApp>(env, APP_KEY);

type Overrides = Record<string, string>;

function fill(env: Env, overrides: Overrides, name: keyof Env, value: string | undefined): void {
  if (value && !env[name]) overrides[name] = value;
}

function mailOverrides(env: Env, mail: StoredMail, overrides: Overrides): void {
  fill(env, overrides, "SYSTEM_FROM_ADDRESS", mail.from);
  fill(env, overrides, "FEEDBACK_NOTIFY_EMAIL", mail.notifyEmail);
  // A mail provider set at build time wins as a whole; the build's default
  // SMTP port must not be mixed with a host saved here.
  if (env.RESEND_API_KEY || env.SYSTEM_SMTP_HOST) return;
  if (mail.kind === "resend" && mail.resendApiKey) overrides.RESEND_API_KEY = mail.resendApiKey;
  else if (mail.smtp) {
    overrides.SYSTEM_SMTP_HOST = mail.smtp.host;
    overrides.SYSTEM_SMTP_PORT = String(mail.smtp.port);
    overrides.SYSTEM_SMTP_USER = mail.smtp.user;
    overrides.SYSTEM_SMTP_PASSWORD = mail.smtp.password;
  }
}

/** Turnstile is set by the environment when it has a real secret; "off" is the container's default. */
const turnstileFromEnv = (env: Env) => Boolean(env.TURNSTILE_SECRET && env.TURNSTILE_SECRET !== "off");

function appOverrides(env: Env, app: StoredApp, overrides: Overrides): void {
  fill(env, overrides, "PUBLIC_HOST", app.publicHost);
  fill(env, overrides, "OAUTH_GOOGLE_CLIENT_ID", app.googleClientId);
  fill(env, overrides, "OAUTH_GOOGLE_CLIENT_SECRET", app.googleClientSecret);
  fill(env, overrides, "OAUTH_MICROSOFT_CLIENT_ID", app.microsoftClientId);
  fill(env, overrides, "OAUTH_MICROSOFT_CLIENT_SECRET", app.microsoftClientSecret);
  if (turnstileFromEnv(env)) fill(env, overrides, "TURNSTILE_SITE_KEY", app.turnstileSiteKey);
  else if (app.turnstileSiteKey && app.turnstileSecret) {
    overrides.TURNSTILE_SITE_KEY = app.turnstileSiteKey;
    overrides.TURNSTILE_SECRET = app.turnstileSecret;
  } else return;
  // Utan känd adress nås appen bara lokalt, precis som när PUBLIC_HOST hade localhost som standard.
  const host = env.TURNSTILE_HOSTNAMES || env.PUBLIC_HOST || app.publicHost || "localhost";
  overrides.TURNSTILE_HOSTNAMES = host.replace(/:\d+$/, "");
}

/** Values the wizard saved, for the settings the environment left empty. */
export async function storedEnvOverrides(env: Env): Promise<Overrides> {
  if (overridesCache && Date.now() - overridesCache.at < OVERRIDES_TTL_MS) return overridesCache.value;
  const overrides: Overrides = {};
  try {
    if (env.MAIL_CRED_KEY) {
      const mail = await readMail(env);
      if (mail) mailOverrides(env, mail, overrides);
      const app = await readApp(env);
      if (app) appOverrides(env, app, overrides);
    }
  } catch {
    // No table yet, or an unreadable value: the environment's own settings apply.
  }
  overridesCache = { value: overrides, at: Date.now() };
  return overrides;
}

/** The environment with the wizard's values filled in. */
export async function withStoredSettings(env: Env): Promise<Env> {
  const overrides = await storedEnvOverrides(env);
  return Object.keys(overrides).length ? Object.assign(Object.create(env) as Env, overrides) : env;
}

const codeConfigured = (env: Env) => (env.SETUP_CODE?.trim().length ?? 0) >= MIN_CODE_LENGTH;

async function requireSetupCode(req: Request, env: Env, given: unknown): Promise<void> {
  if (!codeConfigured(env))
    throw new Error(`SETUP_CODE saknas eller är kortare än ${MIN_CODE_LENGTH} tecken`);
  // Per avsändare, så att någon annans gissningar inte låser ute ägaren.
  await enforceAttemptLimit(env, "setup-code", req.headers.get("CF-Connecting-IP") ?? "local", {
    max: 10,
    windowSeconds: 3600,
  });
  const expected = await sha256Hex((env.SETUP_CODE as string).trim());
  const actual = await sha256Hex(typeof given === "string" ? given.trim() : "");
  if (!timingSafeEqual(expected, actual)) throw new Error("Fel installationskod");
}

async function adminSession(req: Request, env: Env): Promise<boolean> {
  const session = await getSessionContext(env, cookie(req, "session"));
  return Boolean(session?.account?.is_admin);
}

async function createAdmin(
  env: Env,
  input: { email?: unknown; password?: unknown },
): Promise<string> {
  if (typeof input.email !== "string" || typeof input.password !== "string")
    throw new Error("E-postadress och lösenord krävs");
  const email = validateMailboxAddress(input.email, "e-postadress").toLocaleLowerCase("sv-SE");
  if (email.length > 254) throw new Error("E-postadressen är för lång");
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
  await writeSetting(env, SETTINGS_KEY, mail);
}

const APP_FIELDS = [
  "turnstileSiteKey",
  "turnstileSecret",
  "googleClientId",
  "googleClientSecret",
  "microsoftClientId",
  "microsoftClientSecret",
] as const;

const CLEARABLE = {
  clearTurnstile: ["turnstileSiteKey", "turnstileSecret"],
  clearGoogle: ["googleClientId", "googleClientSecret"],
  clearMicrosoft: ["microsoftClientId", "microsoftClientSecret"],
} as const;

/** Empty fields keep what is already saved; a clear box removes a whole group. */
async function saveApp(env: Env, input: Record<string, unknown>): Promise<void> {
  if (!env.MAIL_CRED_KEY) throw new Error("MAIL_CRED_KEY saknas, så inget kan sparas krypterat än");
  const app: StoredApp = (await readApp(env)) ?? {};
  const host = textField(input.publicHost).toLowerCase();
  if (host) {
    if (!isHostname(host)) throw new Error("Ange bara värdnamnet, till exempel brev.example.com");
    app.publicHost = host;
  }
  for (const [flag, fields] of Object.entries(CLEARABLE)) {
    if (input[flag]) for (const field of fields) Reflect.deleteProperty(app, field);
  }
  for (const field of APP_FIELDS) {
    const value = textField(input[field]);
    if (!value) continue;
    if (value.length > 300 || /[\s"'\\]/.test(value)) throw new Error(`Ogiltigt värde i fältet ${field}`);
    app[field] = value;
  }
  await writeSetting(env, APP_KEY, app);
}

async function status(env: Env, url: URL) {
  let mail: { kind: string; from: string } | null = null;
  let app: StoredApp = {};
  try {
    const stored = env.MAIL_CRED_KEY ? await readMail(env) : null;
    if (stored) mail = { kind: stored.kind, from: stored.from };
    app = (env.MAIL_CRED_KEY ? await readApp(env) : null) ?? {};
  } catch {
    mail = null;
  }
  // Hemligheter lämnas aldrig ut, bara om de finns.
  return {
    hasAdmin: true,
    currentHost: url.host,
    mailKeyPresent: Boolean(env.MAIL_CRED_KEY),
    mail,
    publicHost: env.PUBLIC_HOST || app.publicHost || "",
    turnstile: turnstileFromEnv(env)
      ? Boolean(env.TURNSTILE_SITE_KEY || app.turnstileSiteKey)
      : Boolean(app.turnstileSiteKey && app.turnstileSecret),
    google: Boolean(env.OAUTH_GOOGLE_CLIENT_ID || app.googleClientId),
    microsoft: Boolean(env.OAUTH_MICROSOFT_CLIENT_ID || app.microsoftClientId),
    fromEnv: {
      mail: Boolean(env.RESEND_API_KEY || env.SYSTEM_SMTP_HOST),
      publicHost: Boolean(env.PUBLIC_HOST),
      turnstile: turnstileFromEnv(env),
      google: Boolean(env.OAUTH_GOOGLE_CLIENT_ID),
      microsoft: Boolean(env.OAUTH_MICROSOFT_CLIENT_ID),
    },
  };
}

async function firstAdmin(req: Request, env: Env, url: URL, input: Record<string, unknown>) {
  await requireSetupCode(req, env, input.code);
  const email = await createAdmin(env, input);
  // Spara adressen man når appen på, så att länkar i mejl fungerar utan inställningar.
  // Kontot finns redan här, så ett ogiltigt värdnamn får inte stoppa inloggningen.
  if (!env.PUBLIC_HOST && env.MAIL_CRED_KEY) await saveApp(env, { publicHost: url.host }).catch(() => undefined);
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

async function setupApi(req: Request, env: Env, url: URL, isAdmin: boolean): Promise<Response> {
  if (url.pathname === "/api/setup/status" && req.method === "GET")
    return json(isAdmin ? await status(env, url) : { hasAdmin: false, codeConfigured: codeConfigured(env) });
  if (req.method !== "POST") return json({ error: "Metoden stöds inte" }, 405);
  const input = await req.json<Record<string, unknown>>();
  if (url.pathname === "/api/setup/admin" && !isAdmin) return firstAdmin(req, env, url, input);
  // Mail settings change where account-recovery mail goes: only a signed-in administrator.
  if (!isAdmin) return json({ error: "Skapa administratören och logga in först" }, 403);
  if (url.pathname === "/api/setup/mail") await saveMail(env, input);
  else if (url.pathname === "/api/setup/settings") await saveApp(env, input);
  else return json({ error: "Not found" }, 404);
  return json({ ok: true });
}

async function setupPage(env: Env, url: URL): Promise<Response> {
  if (url.pathname === "/setup.html")
    return new Response(null, { status: 308, headers: { Location: "/setup" } });
  const asset = await env.ASSETS.fetch(new Request(`${url.origin}${url.pathname}`));
  const headers = new Headers(asset.headers);
  headers.set("Cache-Control", "no-store");
  headers.set("X-Robots-Tag", "noindex, nofollow");
  return new Response(asset.body, { status: asset.status, headers });
}

/** Answers /setup and /api/setup/*; returns null for every other path. */
export async function handleSetup(req: Request, env: Env, url: URL): Promise<Response | null> {
  const isApi = url.pathname.startsWith("/api/setup/");
  if (!PAGES.has(url.pathname) && !isApi) return null;
  try {
    // After the first administrator exists, only a signed-in administrator may run it again.
    const hasAdmin = await hasAdminAccount(env);
    const isAdmin = hasAdmin && (await adminSession(req, env));
    if (hasAdmin && !isAdmin)
      return isApi
        ? json({ error: "Logga in som administratör för att köra guiden igen" }, 403)
        : new Response(null, { status: 302, headers: { Location: "/" } });
    return isApi ? await setupApi(req, env, url, isAdmin) : await setupPage(env, url);
  } catch (error) {
    return json({ error: publicMessage(error, "Okänt fel") }, 400);
  }
}

// Cloudflare Access as proof of the administrator's e-mail address.
//
// Access sits in front of /admin. The Worker still verifies the signed
// assertion itself (signature, issuer, audience, expiry), so a request that
// bypasses Access, or a policy that is too wide, never counts as proof. A
// verified assertion for an address listed in ADMIN_EMAIL signs that account in
// without a password, creating it the first time. This is what lets a fresh
// install be claimed by its owner and nobody else, even where no system e-mail
// is configured and a plain signup is verified without a code.
import { hashPassword, randomId } from "../../shared/crypto";
import { validateMailboxAddress } from "../../shared/input-safety";
import { getAccountByEmail, purgeAccountData, type Env } from "./db";
import { getAccountFromSession, startOAuthTotp, writeSession } from "./auth";
import { markAdminExists } from "./setup";

const ASSERTION_HEADER = "cf-access-jwt-assertion";
const CERT_CACHE_MS = 15 * 60 * 1000;
const CLOCK_SKEW_SECONDS = 60;
const FETCH_TIMEOUT_MS = 8_000;
const FORCED_REFRESH_COOLDOWN_MS = 30_000;
const TEAM_DOMAIN_PATTERN = /^[a-z0-9-]+\.cloudflareaccess\.com$/;
const AUD_PATTERN = /^[a-f0-9]{64}$/;

/** Access-derived sessions last as long as an Access session, not 30 days. */
export const ACCESS_SESSION_SECONDS = 24 * 60 * 60;

export interface AccessAuthEnv {
  CF_ACCESS_TEAM_DOMAIN?: string;
  CF_ACCESS_AUD?: string;
  /** The names `tools/setup.mjs` writes; accepted as an alias. */
  ACCESS_TEAM_DOMAIN?: string;
  ACCESS_AUD?: string;
}

function accessSettings(env: AccessAuthEnv): { team: string; aud: string } {
  return {
    team: (env.CF_ACCESS_TEAM_DOMAIN || env.ACCESS_TEAM_DOMAIN || "").trim(),
    aud: (env.CF_ACCESS_AUD || env.ACCESS_AUD || "").trim(),
  };
}

interface AccessJwk extends JsonWebKey {
  kid?: string;
}

interface CertCache {
  url: string;
  expires: number;
  keys: AccessJwk[];
}

let certCache: CertCache | null = null;
let lastForcedRefresh: { url: string; at: number } | null = null;

export function resetAccessCertCacheForTests(): void {
  certCache = null;
  lastForcedRefresh = null;
}

export function accessConfigured(env: AccessAuthEnv): boolean {
  const { team, aud } = accessSettings(env);
  return TEAM_DOMAIN_PATTERN.test(team) && AUD_PATTERN.test(aud);
}

/** The verified, lower-cased e-mail of the Access assertion, or null. */
export async function verifiedAccessEmail(
  request: Request,
  env: AccessAuthEnv,
  now = Date.now(),
): Promise<string | null> {
  if (!accessConfigured(env)) return null;
  const { team, aud } = accessSettings(env);

  const token = request.headers.get(ASSERTION_HEADER);
  if (!token || token.length > 8_192) return null;
  const parts = token.split(".");
  if (parts.length !== 3) return null;

  let header: { alg?: unknown; kid?: unknown };
  let payload: Record<string, unknown>;
  try {
    header = JSON.parse(decodeText(parts[0]));
    payload = JSON.parse(decodeText(parts[1]));
  } catch {
    return null;
  }
  const isObject = (value: unknown) => !!value && typeof value === "object" && !Array.isArray(value);
  if (!isObject(header) || !isObject(payload)) return null;

  const nowSeconds = Math.floor(now / 1000);
  const audiences = Array.isArray(payload.aud) ? payload.aud : [payload.aud];
  const email = payload.email;
  if (
    header.alg !== "RS256" ||
    typeof header.kid !== "string" ||
    !header.kid ||
    header.kid.length > 256 ||
    payload.iss !== `https://${team}` ||
    audiences.length > 10 ||
    !audiences.includes(aud) ||
    typeof payload.exp !== "number" ||
    !Number.isSafeInteger(payload.exp) ||
    payload.exp + CLOCK_SKEW_SECONDS <= nowSeconds ||
    typeof payload.iat !== "number" ||
    !Number.isSafeInteger(payload.iat) ||
    payload.iat - CLOCK_SKEW_SECONDS > nowSeconds ||
    payload.exp <= payload.iat ||
    (payload.nbf !== undefined &&
      (typeof payload.nbf !== "number" ||
        !Number.isSafeInteger(payload.nbf) ||
        payload.nbf - CLOCK_SKEW_SECONDS > nowSeconds)) ||
    payload.type !== "app" ||
    typeof payload.sub !== "string" ||
    !payload.sub ||
    typeof email !== "string" ||
    !email ||
    email.length > 320 ||
    /[\u0000-\u001f\u007f]/.test(email)
  ) {
    return null;
  }

  const kid = header.kid;
  let keys = await signingKeys(team, now);
  let jwk = keys?.find((key) => key.kid === kid && key.kty === "RSA");
  if (!jwk) {
    keys = await signingKeys(team, now, true);
    jwk = keys?.find((key) => key.kid === kid && key.kty === "RSA");
  }
  if (!jwk) return null;

  try {
    const publicKey = await crypto.subtle.importKey(
      "jwk",
      jwk,
      { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
      false,
      ["verify"],
    );
    const valid = await crypto.subtle.verify(
      "RSASSA-PKCS1-v1_5",
      publicKey,
      decodeBase64url(parts[2]),
      new TextEncoder().encode(`${parts[0]}.${parts[1]}`),
    );
    return valid ? email.toLocaleLowerCase("sv-SE") : null;
  } catch {
    return null;
  }
}

async function signingKeys(team: string, now: number, forceRefresh = false): Promise<AccessJwk[] | null> {
  const url = `https://${team}/cdn-cgi/access/certs`;
  if (!forceRefresh && certCache?.url === url && certCache.expires > now) return certCache.keys;
  if (forceRefresh && lastForcedRefresh?.url === url && now - lastForcedRefresh.at < FORCED_REFRESH_COOLDOWN_MS) {
    return certCache?.url === url ? certCache.keys : null;
  }
  if (forceRefresh) lastForcedRefresh = { url, at: now };
  try {
    const response = await fetch(url, {
      headers: { accept: "application/json" },
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    });
    if (!response.ok) return null;
    const data = await response.json<{ keys?: unknown }>();
    if (!Array.isArray(data.keys)) return null;
    certCache = { url, expires: now + CERT_CACHE_MS, keys: data.keys as AccessJwk[] };
    return certCache.keys;
  } catch {
    return null;
  }
}

function decodeText(value: string): string {
  return new TextDecoder().decode(decodeBase64url(value));
}

function decodeBase64url(value: string): Uint8Array<ArrayBuffer> {
  const base64 = value.replace(/-/g, "+").replace(/_/g, "/");
  const binary = atob(base64.padEnd(Math.ceil(base64.length / 4) * 4, "="));
  return Uint8Array.from(binary, (char) => char.charCodeAt(0));
}

/** The addresses in ADMIN_EMAIL (comma-separated), lower-cased and valid. */
export function adminEmails(env: { ADMIN_EMAIL?: string }): string[] {
  const result: string[] = [];
  for (const part of (env.ADMIN_EMAIL ?? "").split(",")) {
    const value = part.trim();
    if (!value) continue;
    try {
      const email = validateMailboxAddress(value, "ADMIN_EMAIL").toLocaleLowerCase("sv-SE");
      if (email.length <= 254) result.push(email);
    } catch {
      // An invalid entry never matches anyone.
    }
  }
  return result;
}

function cookieValue(request: Request, name: string): string | null {
  for (const part of (request.headers.get("Cookie") ?? "").split(";")) {
    const [key, ...rest] = part.trim().split("=");
    if (key === name) return rest.join("=") || null;
  }
  return null;
}

/**
 * A pending second step for an Access-verified administrator with 2FA: returns the
 * temporary key that lets the sign-in page ask for the code, or null when there is
 * nothing to ask.
 */
export async function startAccessAdminTotp(request: Request, env: Env, now = Date.now()): Promise<string | null> {
  const email = await verifiedAccessEmail(request, env, now);
  if (!email || !adminEmails(env).includes(email)) return null;
  const account = await getAccountByEmail(env.DB, email);
  if (!account?.is_admin || !account.totp_enabled || account.disabled || account.deletion_requested_at)
    return null;
  const current = await getAccountFromSession(env, cookieValue(request, "session"));
  if (current?.id === account.id) return null;
  return startOAuthTotp(env, account.id as string, ACCESS_SESSION_SECONDS);
}

/**
 * Signs the Access-verified administrator in. Returns a new session token, or
 * null when nothing should change: no verified assertion, an address that is
 * not listed in ADMIN_EMAIL, a disabled account, or a session that already
 * belongs to that account.
 *
 * The administrator account is created on the first visit. An ordinary account
 * with the same address is never promoted: whoever registered it may have
 * linked their own sign-in, API keys or mail credentials to it, and none of that
 * can be told apart afterwards. On an installation that has no administrator
 * yet it is such a pre-registration and is removed with all its data, as
 * signup does for an unconfirmed account. Where an administrator already exists
 * it may hold real data, so it is left alone for the owner to review.
 */
export async function signInAccessAdmin(request: Request, env: Env, now = Date.now()): Promise<string | null> {
  const email = await verifiedAccessEmail(request, env, now);
  if (!email || !adminEmails(env).includes(email)) return null;

  let account = await getAccountByEmail(env.DB, email);
  if (account?.disabled || account?.deletion_requested_at) return null;

  const current = await getAccountFromSession(env, cookieValue(request, "session"));
  if (account && current && current.id === account.id && current.is_admin) return null;

  if (account && !account.is_admin) {
    const admins = await env.DB.prepare("SELECT COUNT(*) AS n FROM accounts WHERE is_admin = 1 AND deletion_requested_at IS NULL").first<{ n: number }>();
    if ((admins?.n ?? 0) > 0) return null;
    await purgeAccountData(env, account.id as string);
    account = null;
  }

  if (!account) {
    const { hash, salt } = await hashPassword(randomId() + randomId());
    try {
      await env.DB.prepare(
        `INSERT INTO accounts
           (id, email, password_hash, password_salt, password_set_by_user,
            email_verified, is_admin, daily_send_cap, created_at)
         VALUES (?, ?, ?, ?, 0, 1, 1, 200, ?)`,
      )
        .bind(randomId(), email, hash, salt, now)
        .run();
    } catch (error) {
      // Only a concurrent first visit that created the same account is expected.
      if (!/already registered|UNIQUE|registrerad/i.test(String((error as Error)?.message))) throw error;
    }
    account = await getAccountByEmail(env.DB, email);
  } else if (!account.email_verified) {
    // An administrator who exists but never confirmed the address: Access just did.
    await env.DB.prepare("UPDATE accounts SET email_verified = 1 WHERE id = ? AND is_admin = 1")
      .bind(account.id)
      .run();
    account = await getAccountByEmail(env.DB, email);
  }
  if (!account || !account.is_admin || account.disabled) return null;
  markAdminExists();
  // Access ersätter lösenordet, inte den andra faktorn.
  if (account.totp_enabled) return null;

  const sessionToken = randomId() + randomId();
  await writeSession(env, sessionToken, account, now, ACCESS_SESSION_SECONDS);
  return sessionToken;
}

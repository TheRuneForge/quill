// Verifies the token Cloudflare Access puts in `Cf-Access-Jwt-Assertion`, so the
// setup wizard answers only requests that really passed Access. The team domain
// and the application's audience tag are written into the Worker's variables by
// tools/setup.mjs when it creates the Access application.
import { fromBase64 } from "../../shared/crypto";

const TEAM_DOMAIN = /^[a-z0-9][a-z0-9-]*\.cloudflareaccess\.com$/i;
const KEYS_TTL_MS = 10 * 60 * 1000;
const STALE_LIMIT_MS = 6 * 60 * 60 * 1000;
const RETRY_MS = 30 * 1000;
const CLOCK_SKEW_S = 60;

interface Jwk {
  kid: string;
  kty: string;
  n: string;
  e: string;
}
let cachedKeys: { team: string; keys: Jwk[]; fetchedAt: number; nextCheckAt: number } | null = null;
let lastForcedRefresh = 0;
const FORCED_REFRESH_GAP_MS = 60 * 1000;

export interface AccessEnv {
  ACCESS_TEAM_DOMAIN?: string;
  ACCESS_AUD?: string;
}

/** Both values are needed; without them the wizard stays closed. */
export function accessConfigured(env: AccessEnv): boolean {
  return Boolean(
    env.ACCESS_AUD && env.ACCESS_TEAM_DOMAIN && TEAM_DOMAIN.test(env.ACCESS_TEAM_DOMAIN),
  );
}

function decodePart(part: string): Record<string, unknown> {
  const padded = part.replace(/-/g, "+").replace(/_/g, "/");
  const bytes = fromBase64(padded + "=".repeat((4 - (padded.length % 4)) % 4));
  return JSON.parse(new TextDecoder().decode(bytes)) as Record<string, unknown>;
}

async function signingKeys(team: string, refresh = false): Promise<Jwk[]> {
  const cached = cachedKeys?.team === team ? cachedKeys : null;
  if (cached && !refresh && Date.now() < cached.nextCheckAt) return cached.keys;
  try {
    const response = await fetch(`https://${team}/cdn-cgi/access/certs`, {
      signal: AbortSignal.timeout(5000),
    });
    if (!response.ok) throw new Error("Access keys unavailable");
    const body = await response.json<{ keys?: Jwk[] }>();
    const now = Date.now();
    cachedKeys = { team, keys: body.keys ?? [], fetchedAt: now, nextCheckAt: now + KEYS_TTL_MS };
  } catch (error) {
    // A short outage must not lock the administrator out, but rotated-out keys are
    // not trusted for long: after STALE_LIMIT_MS the failure is final.
    if (!cached || Date.now() - cached.fetchedAt > STALE_LIMIT_MS) throw error;
    console.warn("access-jwt: using cached signing keys, the certs endpoint is unavailable");
    cachedKeys = { ...cached, nextCheckAt: Date.now() + RETRY_MS };
  }
  return cachedKeys!.keys;
}

/** Returns the e-mail of the signed-in Access user, or null when the token is not valid. */
export async function verifyAccessJwt(request: Request, env: AccessEnv): Promise<string | null> {
  if (!accessConfigured(env)) return null;
  const token = request.headers.get("Cf-Access-Jwt-Assertion");
  const parts = token?.split(".");
  if (!parts || parts.length !== 3) return null;
  try {
    const header = decodePart(parts[0]);
    const payload = decodePart(parts[1]);
    if (header.alg !== "RS256" || typeof header.kid !== "string") return null;
    const team = env.ACCESS_TEAM_DOMAIN!.toLowerCase();
    let jwk = (await signingKeys(team)).find((key) => key.kid === header.kid);
    // A rotated key is not in the cache yet.
    // Rate-limited, so a forged token with random kids cannot make every request fetch.
    if (!jwk && Date.now() - lastForcedRefresh > FORCED_REFRESH_GAP_MS) {
      lastForcedRefresh = Date.now();
      jwk = (await signingKeys(team, true)).find((key) => key.kid === header.kid);
    }
    if (!jwk || jwk.kty !== "RSA") return null;
    const key = await crypto.subtle.importKey(
      "jwk",
      { kty: "RSA", n: jwk.n, e: jwk.e, alg: "RS256", ext: true },
      { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
      false,
      ["verify"],
    );
    const signature = fromBase64(
      parts[2].replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - (parts[2].length % 4)) % 4),
    );
    const signed = new TextEncoder().encode(`${parts[0]}.${parts[1]}`);
    if (!(await crypto.subtle.verify("RSASSA-PKCS1-v1_5", key, signature, signed))) return null;

    const now = Math.floor(Date.now() / 1000);
    const audience = Array.isArray(payload.aud) ? payload.aud : [payload.aud];
    if (!audience.includes(env.ACCESS_AUD)) return null;
    if (payload.iss !== `https://${team}`) return null;
    if (typeof payload.exp !== "number" || payload.exp + CLOCK_SKEW_S < now) return null;
    if (typeof payload.nbf === "number" && payload.nbf - CLOCK_SKEW_S > now) return null;
    // Service tokens and other identities carry no e-mail: only a person passes.
    return typeof payload.email === "string" && payload.email ? payload.email : null;
  } catch {
    return null;
  }
}

/** Test hook: forget the cached signing keys. */
export function resetAccessKeyCache(): void {
  cachedKeys = null;
  lastForcedRefresh = 0;
}

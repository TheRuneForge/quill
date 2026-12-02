// First-run setup page. A fresh installation has no administrator, and the
// deploy has already worked out which address is the owner's (ADMIN_EMAIL, the
// account's Super Administrator). The page shows a generated password once and
// creates that one account when the form is posted. It works only while no
// administrator exists, so it closes itself for good after the first claim.
// Nothing is ever deleted here: the request is anonymous, so it cannot be
// trusted to remove another account. An address that already has an account is
// refused, and the owner uses the Cloudflare Access sign-in for that case.
import { hashPassword, randomId } from "../../shared/crypto";
import { adminEmails } from "./access-admin";
import { getAccountByEmail, type Env } from "./db";
import { SECURITY_HEADERS } from "./secure-index";
import { writeSession } from "./auth";

const SESSION_SECONDS = 60 * 60 * 24 * 30;
const MIN_PASSWORD = 12;
const MAX_PASSWORD = 200;
const MAX_BODY_BYTES = 4096;

const html = (value: string) =>
  value.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

async function adminExists(env: Env): Promise<boolean> {
  const row = await env.DB.prepare("SELECT COUNT(*) AS n FROM accounts WHERE is_admin = 1").first<{ n: number }>();
  return (row?.n ?? 0) > 0;
}

// Every answer carries the app's security headers (CSP, framing, nosniff), as
// this runs before the app that normally adds them.
function respond(body: BodyInit | null, status: number, headers: Record<string, string> = {}): Response {
  return new Response(body, {
    status,
    headers: { ...SECURITY_HEADERS, "Cache-Control": "no-store", "X-Robots-Tag": "noindex, nofollow", ...headers },
  });
}

const closed = () => respond(null, 302, { Location: "https://__PUBLIC_HOST__/" });
const page = (body: string, status = 200) =>
  respond(body, status, { "Content-Type": "text/html; charset=utf-8" });

/** True while the setup page can still create the administrator. */
export async function setupOpen(env: Env): Promise<boolean> {
  return adminEmails(env).length > 0 && !(await adminExists(env));
}

/** Answers /setup, or returns null for any other request. */
export async function handleFirstAdmin(request: Request, env: Env): Promise<Response | null> {
  const url = new URL(request.url);
  if (url.pathname !== "/setup") return null;
  const [email] = adminEmails(env);
  if (!email || (await adminExists(env))) return closed();

  if (request.method === "GET" || request.method === "HEAD") {
    const asset = await env.ASSETS.fetch(new Request(new URL("/setup.html", url), { method: "GET" }));
    if (!asset.ok) return closed();
    return page((await asset.text()).replaceAll("{{admin_email}}", () => html(email)));
  }
  if (request.method !== "POST") return respond(null, 405, { Allow: "GET, HEAD, POST" });

  // Only this site's own form may claim the account.
  const site = request.headers.get("Sec-Fetch-Site");
  if (request.headers.get("Origin") !== "https://__PUBLIC_HOST__" || (site && site !== "same-origin")) {
    return respond(null, 403);
  }
  const type = request.headers.get("Content-Type") ?? "";
  const length = Number(request.headers.get("Content-Length"));
  if (!/^(application\/x-www-form-urlencoded|multipart\/form-data)/i.test(type)) return respond(null, 415);
  if (!Number.isInteger(length) || length < 1 || length > MAX_BODY_BYTES) return respond(null, 413);
  const password = (await request.formData().catch(() => null))?.get("password");
  if (typeof password !== "string" || password.length < MIN_PASSWORD || password.length > MAX_PASSWORD) {
    return page("Lösenordet måste vara minst 12 tecken. Gå tillbaka och försök igen.", 400);
  }

  // An account that already uses the address is not touched, and nothing is
  // claimed over it. Whoever it belongs to may be a real user.
  if (await getAccountByEmail(env.DB, email)) {
    return page(
      "Det finns redan ett konto med administratörens adress, så den här sidan kan inte skapa administratören. Logga in med det kontot, eller öppna /admin med Cloudflare Access.",
      409,
    );
  }

  const { hash, salt } = await hashPassword(password);
  const id = randomId();
  // One statement: the account is created only if there is still no administrator.
  const result = await env.DB.prepare(
    `INSERT INTO accounts
       (id, email, password_hash, password_salt, password_set_by_user,
        email_verified, is_admin, daily_send_cap, created_at)
     SELECT ?, ?, ?, ?, 1, 1, 1, 200, ?
      WHERE NOT EXISTS (SELECT 1 FROM accounts WHERE is_admin = 1)
        AND NOT EXISTS (SELECT 1 FROM accounts WHERE LOWER(TRIM(email)) = ?)`,
  )
    .bind(id, email, hash, salt, Date.now(), email)
    .run()
    .catch(() => null);
  if (result?.meta?.changes !== 1) return closed();

  const account = await getAccountByEmail(env.DB, email);
  if (!account) return closed();
  const sessionToken = randomId() + randomId();
  await writeSession(env, sessionToken, account);
  return respond(null, 303, {
    Location: "https://__PUBLIC_HOST__/admin",
    "Set-Cookie": `session=${sessionToken}; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=${SESSION_SECONDS}`,
  });
}

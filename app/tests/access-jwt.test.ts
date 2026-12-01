import assert from "node:assert/strict";
import test from "node:test";
import { accessConfigured, resetAccessKeyCache, verifyAccessJwt } from "../src/access-jwt.ts";
import { toBase64 } from "../../shared/crypto.ts";

const TEAM = "example.cloudflareaccess.com";
const AUD = "aud-tag-1";
const env = { ACCESS_TEAM_DOMAIN: TEAM, ACCESS_AUD: AUD };

const pair = (await crypto.subtle.generateKey(
  { name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" },
  true,
  ["sign", "verify"],
)) as CryptoKeyPair;
const jwk = (await crypto.subtle.exportKey("jwk", pair.publicKey)) as JsonWebKey;

const b64url = (value: string | Uint8Array) =>
  toBase64(typeof value === "string" ? new TextEncoder().encode(value) : value)
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");

async function token(claims: Record<string, unknown>, kid = "k1") {
  const head = b64url(JSON.stringify({ alg: "RS256", kid }));
  const body = b64url(JSON.stringify(claims));
  const signature = new Uint8Array(
    await crypto.subtle.sign("RSASSA-PKCS1-v1_5", pair.privateKey, new TextEncoder().encode(`${head}.${body}`)),
  );
  return `${head}.${body}.${b64url(signature)}`;
}
const good = () => ({
  aud: [AUD],
  iss: `https://${TEAM}`,
  exp: Math.floor(Date.now() / 1000) + 600,
  email: "admin@example.com",
});
const request = (value?: string) =>
  new Request("https://letters.example.com/setup", {
    headers: value ? { "Cf-Access-Jwt-Assertion": value } : {},
  });

test.beforeEach(() => {
  resetAccessKeyCache();
  globalThis.fetch = (async () =>
    Response.json({ keys: [{ kid: "k1", kty: "RSA", n: jwk.n, e: jwk.e }] })) as typeof fetch;
});

test("a valid Access token returns the user's e-mail", async () => {
  assert.equal(await verifyAccessJwt(request(await token(good())), env), "admin@example.com");
});

test("a missing, forged, expired or foreign token is refused", async () => {
  assert.equal(await verifyAccessJwt(request(), env), null);
  assert.equal(await verifyAccessJwt(request("a.b.c"), env), null);
  assert.equal(await verifyAccessJwt(request(await token({ ...good(), exp: 1 })), env), null);
  assert.equal(await verifyAccessJwt(request(await token({ ...good(), aud: ["other"] })), env), null);
  assert.equal(await verifyAccessJwt(request(await token({ ...good(), iss: "https://evil.example.com" })), env), null);
  const valid = await token(good());
  const [head, body] = valid.split(".");
  assert.equal(await verifyAccessJwt(request(`${head}.${body}.${b64url("not a signature")}`), env), null);
});

test("a token without an e-mail (a service token) is refused", async () => {
  const claims: Record<string, unknown> = good();
  delete claims.email;
  assert.equal(await verifyAccessJwt(request(await token(claims)), env), null);
});

test("the wizard stays closed without Access settings", async () => {
  assert.equal(accessConfigured({}), false);
  assert.equal(accessConfigured({ ACCESS_AUD: AUD, ACCESS_TEAM_DOMAIN: "evil.example.com" }), false);
  assert.equal(await verifyAccessJwt(request(await token(good())), {}), null);
});

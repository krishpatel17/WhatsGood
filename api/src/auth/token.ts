// Profile tokens (red-team finding 1). Creating a profile returns a bearer token, "<profileId>.<signature>",
// where the signature is an HMAC-SHA256 of the profile ID under the Worker secret PROFILE_TOKEN_SECRET.
// Only the holder of the token can read or change that profile. Web Crypto works in Workers and Node.

const enc = new TextEncoder();
/** Secrets shorter than this are treated as unset, so a placeholder never protects anything. */
export const MIN_SECRET_LENGTH = 16;

const usable = (secret: string | undefined): secret is string => typeof secret === "string" && secret.length >= MIN_SECRET_LENGTH;

function b64url(bytes: ArrayBuffer): string {
  let s = "";
  for (const b of new Uint8Array(bytes)) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function unb64url(s: string): Uint8Array<ArrayBuffer> | null {
  if (!/^[A-Za-z0-9_-]+$/.test(s)) return null;
  const bin = atob(s.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - (s.length % 4)) % 4));
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

const key = (secret: string) => crypto.subtle.importKey("raw", enc.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign", "verify"]);
const payload = (profileId: string) => enc.encode(`wg-profile:v1:${profileId}`);

export async function signProfileToken(secret: string | undefined, profileId: string): Promise<string> {
  if (!usable(secret)) throw new Error("PROFILE_TOKEN_SECRET is not set");
  return `${profileId}.${b64url(await crypto.subtle.sign("HMAC", await key(secret), payload(profileId)))}`;
}

/** The profile ID a token was issued for, or null if it is missing, malformed or forged. */
export async function verifyProfileToken(secret: string | undefined, token: string | undefined): Promise<string | null> {
  if (!usable(secret) || !token) return null;
  const dot = token.lastIndexOf(".");
  if (dot <= 0) return null;
  const profileId = token.slice(0, dot);
  const sig = unb64url(token.slice(dot + 1));
  if (!sig) return null;
  // crypto.subtle.verify compares in constant time.
  return (await crypto.subtle.verify("HMAC", await key(secret), sig, payload(profileId))) ? profileId : null;
}

/** Constant-time check of the X-Admin-Token header against ADMIN_TOKEN. An unset or short ADMIN_TOKEN admits nobody. */
export async function isAdminToken(expected: string | undefined, given: string | undefined): Promise<boolean> {
  if (!usable(expected) || !given) return false;
  // Compare HMACs of both values so neither length nor content leaks through timing.
  const k = await crypto.subtle.importKey("raw", crypto.getRandomValues(new Uint8Array(32)), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const [a, b] = await Promise.all([crypto.subtle.sign("HMAC", k, enc.encode(expected)), crypto.subtle.sign("HMAC", k, enc.encode(given))]);
  const x = new Uint8Array(a);
  const y = new Uint8Array(b);
  let diff = 0;
  for (let i = 0; i < x.length; i++) diff |= x[i] ^ y[i];
  return diff === 0;
}

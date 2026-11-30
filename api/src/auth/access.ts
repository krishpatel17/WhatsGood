// Who is calling (red-team finding 1). Every request is read once: a valid profile bearer token names its
// profile; a valid X-Admin-Token header marks an admin. Routes then ask for the access they need.
import type { Context, MiddlewareHandler } from "hono";
import { HTTPException } from "hono/http-exception";
import type { AppEnv } from "../app";
import { isAdminToken, verifyProfileToken } from "./token";

export type Auth = { profileId: string | null; admin: boolean };

/** Rejects the request with a JSON error body. Thrown errors never reach the model or Apify. */
export function deny(status: 400 | 401 | 403 | 404 | 413 | 422 | 429 | 503, error: string): never {
  throw new HTTPException(status, { res: Response.json({ error }, { status }) });
}

export const readAuth: MiddlewareHandler<AppEnv> = async (c, next) => {
  const { authSecret, adminToken } = c.get("deps");
  const header = c.req.header("authorization") ?? "";
  const bearer = /^Bearer\s+(\S+)$/i.exec(header)?.[1];
  const [profileId, admin] = await Promise.all([verifyProfileToken(authSecret, bearer), isAdminToken(adminToken, c.req.header("x-admin-token"))]);
  c.set("auth", { profileId, admin });
  await next();
};

export const SIGN_IN = "Set up your profile first. This browser has no profile key for that request.";

/** The caller's own profile ID, or a 401. */
export function requireProfile(c: Context<AppEnv>): string {
  const { profileId } = c.get("auth");
  if (!profileId) deny(401, SIGN_IN);
  return profileId;
}

/** Only the token holder for `ownerId` may continue. Missing token: 401; someone else's: 403. */
export function requireOwner(c: Context<AppEnv>, ownerId: string): string {
  const profileId = requireProfile(c);
  if (profileId !== ownerId) deny(403, "That belongs to another profile.");
  return profileId;
}

/** A signed-in profile or an admin; returns the profile ID (null for an admin without one). */
export function requireProfileOrAdmin(c: Context<AppEnv>): string | null {
  const { profileId, admin } = c.get("auth");
  if (!profileId && !admin) deny(401, SIGN_IN);
  return profileId;
}

export const adminOnly: MiddlewareHandler<AppEnv> = async (c, next) => {
  if (!c.get("auth").admin) deny(403, "Admin only.");
  await next();
};

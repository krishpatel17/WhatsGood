import { Hono } from "hono";
import type { AppEnv } from "../app";
import { ProfilePatchSchema, ProfileSchema } from "./schema";
import { createProfile, getProfile, updateProfile } from "./repo";
import { pendingRating } from "../feedback/prompt";
import { deny, requireOwner } from "../auth/access";
import { signProfileToken } from "../auth/token";
import { clientIp, edgeLimit, limitsOf, rateLimit, windows } from "../limits/limits";

export const profileRoutes = new Hono<AppEnv>()
  .post("/", async (c) => {
    const { db, authSecret } = c.get("deps");
    // Fail closed: without a signing secret a profile could never be protected.
    if (!authSecret || authSecret.length < 16) deny(503, "Profiles are unavailable: the server has no PROFILE_TOKEN_SECRET.");
    const parsed = ProfileSchema.safeParse(await c.req.json().catch(() => ({})));
    if (!parsed.success) return c.json({ error: parsed.error.issues }, 400);
    const ip = clientIp(c);
    await edgeLimit(c.get("deps").edgeLimits?.signup, `profiles:ip:${ip}`);
    await rateLimit(db, `profiles:ip:${ip}`, limitsOf(c).profileCreatesPerIpPerHour, windows.HOUR);
    const id = await createProfile(db, parsed.data);
    // The token is the only key to this profile; it is returned once, here.
    return c.json({ id, token: await signProfileToken(authSecret, id), ...parsed.data }, 201);
  })
  .get("/:id", async (c) => {
    requireOwner(c, c.req.param("id"));
    const profile = await getProfile(c.get("deps").db, c.req.param("id"));
    return profile ? c.json({ id: c.req.param("id"), ...profile }) : c.json({ error: "not found" }, 404);
  })
  .get("/:id/pending-rating", async (c) => {
    requireOwner(c, c.req.param("id"));
    return c.json({ recommendation: await pendingRating(c.get("deps").db, c.req.param("id")) });
  })
  .patch("/:id", async (c) => {
    requireOwner(c, c.req.param("id"));
    const parsed = ProfilePatchSchema.safeParse(await c.req.json().catch(() => ({})));
    if (!parsed.success) return c.json({ error: parsed.error.issues }, 400);
    const profile = await updateProfile(c.get("deps").db, c.req.param("id"), parsed.data);
    return profile ? c.json({ id: c.req.param("id"), ...profile }) : c.json({ error: "not found" }, 404);
  });

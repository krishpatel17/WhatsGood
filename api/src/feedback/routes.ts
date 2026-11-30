import { Hono, type Context } from "hono";
import type { AppEnv } from "../app";
import { getRecommendation, rateMeal } from "./rating";
import { dismissPrompt } from "./prompt";
import { requireOwner, requireProfile } from "../auth/access";

/** The recommendation, if the caller's profile owns it. 401 without a token, 404 if missing, 403 if someone else's. */
async function ownRecommendation(c: Context<AppEnv>) {
  requireProfile(c);
  const rec = await getRecommendation(c.get("deps").db, c.req.param("id")!);
  if (rec) requireOwner(c, rec.profileId);
  return rec;
}

export const recommendationRoutes = new Hono<AppEnv>()
  .get("/:id", async (c) => {
    const rec = await ownRecommendation(c);
    return rec ? c.json(rec) : c.json({ error: "not found" }, 404);
  })
  .post("/:id/dismiss", async (c) => {
    if (!(await ownRecommendation(c))) return c.json({ error: "not found" }, 404);
    return (await dismissPrompt(c.get("deps").db, c.req.param("id"))) ? c.body(null, 204) : c.json({ error: "not found" }, 404);
  })
  .post("/:id/rating", async (c) => {
    if (!(await ownRecommendation(c))) return c.json({ error: "recommendation not found" }, 404);
    const result = await rateMeal(c.get("deps").db, c.req.param("id"), await c.req.json().catch(() => ({})));
    return result.ok ? c.json({ ratingId: result.ratingId }, 201) : c.json({ error: result.error }, result.status);
  });

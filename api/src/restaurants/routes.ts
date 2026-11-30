import { Hono } from "hono";
import { z } from "zod";
import type { AppEnv } from "../app";
import { createRestaurant, getRestaurant, listRestaurants, restaurantOwner } from "./repo";
import { searchRestaurants } from "./search";
import { scanMenu, validateUpload, VISION_TYPES } from "../menu/scan";
import { fetchReviews } from "../reviews/collect";
import { importFailureMessage, importMenu } from "../menu/import";
import { extractMentions } from "../reviews/mentions";
import { getProfile } from "../profile/repo";
import { quickFallback, recommend } from "../recommend/service";
import { adminOnly, deny, requireProfile, requireProfileOrAdmin } from "../auth/access";
import { limitsOf, paidGate, rateLimit, takeApifyRun, windows } from "../limits/limits";
import type { Context } from "hono";

/**
 * Who may load a menu (red-team finding 1): anyone signed in may add the first menu to a restaurant,
 * but a live, shared menu can only be replaced by the profile that added the restaurant or an admin.
 */
async function mayLoadMenu(c: Context<AppEnv>, restaurantId: string): Promise<string | null> {
  const profileId = requireProfileOrAdmin(c);
  const { db } = c.get("deps");
  const restaurant = await getRestaurant(db, restaurantId);
  if (!restaurant) deny(404, "not found");
  if (!c.get("auth").admin && restaurant.has_menu && (await restaurantOwner(db, restaurantId)) !== profileId) {
    deny(403, "This restaurant already has a menu. Only an admin can replace it.");
  }
  return profileId;
}

/** The caller's profile ID; a profileId sent in the request must match it. */
function ownProfileId(c: Context<AppEnv>, sent: unknown): string {
  const profileId = requireProfile(c);
  if (sent !== undefined && sent !== profileId) deny(403, "That belongs to another profile.");
  return profileId;
}

const NewRestaurantSchema = z.object({ name: z.string().min(1), address: z.string().min(1), area: z.string().optional(), mapsUrl: z.url().optional() });

export const restaurantRoutes = new Hono<AppEnv>()
  .get("/", async (c) => {
    const rows = await listRestaurants(c.get("deps").db);
    const q = c.req.query("q") ?? "";
    const results = q ? searchRestaurants(rows, q) : rows;
    return c.json(results.length ? { results } : { results, suggest: "scan_menu" });
  })
  .get("/:id", async (c) => {
    const row = await getRestaurant(c.get("deps").db, c.req.param("id"));
    return row ? c.json(row) : c.json({ error: "not found" }, 404);
  })
  .post("/:id/menu", async (c) => {
    const profileId = await mayLoadMenu(c, c.req.param("id"));
    const body = z.object({ url: z.url() }).safeParse(await c.req.json().catch(() => ({})));
    if (!body.success) return c.json({ error: "send { url } with the menu page, PDF or ordering page" }, 400);
    await paidGate(c, "menu_import", profileId);
    const deps = c.get("deps");
    const result = await importMenu(deps, { restaurantId: c.req.param("id"), url: body.data.url });
    if (result.status === "needs_review") return c.json({ ...result, error: importFailureMessage(result.failures) }, 422);
    return c.json(result, 201);
  })
  .post("/:id/reviews/fetch", adminOnly, async (c) => {
    const { db, fetch, apifyToken } = c.get("deps");
    if (!(await getRestaurant(db, c.req.param("id")))) return c.json({ error: "not found" }, 404);
    await takeApifyRun(c);
    return c.json(await fetchReviews({ db, fetch, apifyToken }, c.req.param("id")));
  })
  .post("/:id/reviews/extract", adminOnly, async (c) => {
    if (!(await getRestaurant(c.get("deps").db, c.req.param("id")))) return c.json({ error: "not found" }, 404);
    await paidGate(c, "review_mentions", null);
    const { db, llm } = c.get("deps");
    return c.json(await extractMentions({ db, llm }, c.req.param("id")));
  })
  .post("/:id/recommend", async (c) => {
    const body = (await c.req.json().catch(() => ({}))) as { profileId?: unknown };
    const profileId = ownProfileId(c, body?.profileId);
    const { db } = c.get("deps");
    const [restaurant, profile] = await Promise.all([getRestaurant(db, c.req.param("id")), getProfile(db, profileId)]);
    if (!restaurant || !profile) return c.json({ error: restaurant ? "profile not found" : "restaurant not found" }, 404);
    if (!restaurant.has_menu) return c.json({ error: "no menu loaded", suggest: "scan_menu" }, 409);
    await paidGate(c, "recommend", profileId);
    return c.json(await recommend({ db, llm: c.get("deps").llm }, restaurant.id, profileId, profile));
  })
  .get("/:id/fallback", async (c) => {
    // The profile comes from the token, never the URL, so links don't carry profile IDs.
    const profileId = ownProfileId(c, c.req.query("profileId"));
    const { db } = c.get("deps");
    const [restaurant, profile] = await Promise.all([getRestaurant(db, c.req.param("id")), getProfile(db, profileId)]);
    if (!restaurant || !profile) return c.json({ error: "not found" }, 404);
    return c.json(await quickFallback(db, restaurant.id, profile));
  })
  .post("/:id/scan", async (c) => {
    const profileId = await mayLoadMenu(c, c.req.param("id"));
    const body = await c.req.parseBody();
    const photo = body.photo;
    if (!(photo instanceof File)) return c.json({ error: "Attach the photo as the 'photo' field." }, 400);
    const problem = validateUpload(photo);
    if (problem) return c.json({ error: problem }, 400);
    const mediaType = VISION_TYPES.find((t) => t === photo.type);
    if (!mediaType) return c.json({ error: "HEIC photos must be converted to JPEG before upload." }, 415);
    await paidGate(c, "menu_scan", profileId);
    const { db, blobs, llm } = c.get("deps");
    const result = await scanMenu({ db, blobs, llm }, { restaurantId: c.req.param("id"), bytes: new Uint8Array(await photo.arrayBuffer()), mediaType });
    return c.json(result, result.status === "retake" ? 422 : 201);
  })
  .post("/", async (c) => {
    const profileId = requireProfileOrAdmin(c);
    const parsed = NewRestaurantSchema.safeParse(await c.req.json().catch(() => ({})));
    if (!parsed.success) return c.json({ error: parsed.error.issues }, 400);
    if (!c.get("auth").admin) await rateLimit(c.get("deps").db, `restaurants:profile:${profileId}`, limitsOf(c).restaurantCreatesPerHour, windows.HOUR);
    const id = await createRestaurant(c.get("deps").db, { ...parsed.data, createdBy: profileId });
    return c.json({ id, ...parsed.data }, 201);
  });

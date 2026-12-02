import { Hono } from "hono";
import { z } from "zod";
import type { AppEnv } from "../app";
import { catalogExclusions } from "./catalog";
import { createRestaurant, getRestaurant, listRestaurants, restaurantOwner } from "./repo";
import { searchRestaurants } from "./search";
import { PDF_TYPE, scanMenu, validateUpload, VISION_TYPES } from "../menu/scan";
import { fetchReviews } from "../reviews/collect";
import { importFailureMessage, importMenu, importSource } from "../menu/import";
import { extractMentions } from "../reviews/mentions";
import { getProfile } from "../profile/repo";
import { quickFallback, recommend } from "../recommend/service";
import { adminOnly, deny, requireProfile, requireProfileOrAdmin } from "../auth/access";
import { limitsOf, paidGate, rateLimit, takeApifyRun, windows } from "../limits/limits";
import type { Context } from "hono";
import { DEFAULT_PAGE_SIZE, httpUrl, idString, intParam, issueMessage, MAX_ADDRESS_CHARS, MAX_AREA_CHARS, MAX_NAME_CHARS, MAX_PAGE_SIZE, MAX_QUERY_CHARS } from "../http/input";
import { SourceRejectedError } from "../menu/fetcher";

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

const text = (max: number) => z.string({ error: (iss) => (iss.input === undefined ? "is required" : "must be text") }).trim().max(max, `must be at most ${max} characters`);
const NewRestaurantSchema = z.object({
  name: text(MAX_NAME_CHARS).min(1, "is required"),
  address: text(MAX_ADDRESS_CHARS).min(1, "is required"),
  area: text(MAX_AREA_CHARS).optional(),
  mapsUrl: httpUrl.optional(),
});
const ImportMenuSchema = z.object({ url: httpUrl });
/** Reroll: dish IDs the diner has already been shown. Capped so one request stays small. */
export const MAX_EXCLUDE = 200;
const ExcludeSchema = z.array(idString).max(MAX_EXCLUDE, `exclude may list at most ${MAX_EXCLUDE} dishes`);
const RecommendSchema = z.object({ profileId: idString, exclude: ExcludeSchema.optional() });
const SearchQuery = z.string().max(MAX_QUERY_CHARS, `q must be at most ${MAX_QUERY_CHARS} characters`);

/** Reads a JSON body; null when it is missing or not JSON, which every schema here rejects. */
const jsonBody = (c: { req: { json: () => Promise<unknown> } }) => c.req.json().catch(() => null);

export const restaurantRoutes = new Hono<AppEnv>()
  .get("/", async (c) => {
    const q = SearchQuery.safeParse(c.req.query("q") ?? "");
    if (!q.success) return c.json({ error: issueMessage(q.error) }, 400);
    const limit = intParam(c.req.query("limit"), DEFAULT_PAGE_SIZE, MAX_PAGE_SIZE);
    const offset = intParam(c.req.query("offset"), 0, Number.MAX_SAFE_INTEGER);
    if (limit === null || limit === 0 || offset === null) return c.json({ error: `limit must be 1-${MAX_PAGE_SIZE} and offset a whole number` }, 400);
    const { db, hiddenRestaurantIds } = c.get("deps");
    const rows = (await listRestaurants(db)).filter((row) => !catalogExclusions.has(row.id) && !hiddenRestaurantIds?.has(row.id));
    const matches = q.data ? searchRestaurants(rows, q.data) : rows;
    const results = matches.slice(offset, offset + limit);
    const page = { results, total: matches.length, limit, offset, nextOffset: offset + limit < matches.length ? offset + limit : null };
    return c.json(matches.length ? page : { ...page, suggest: "scan_menu" });
  })
  .get("/:id", async (c) => {
    const row = await getRestaurant(c.get("deps").db, c.req.param("id"));
    return row ? c.json(row) : c.json({ error: "not found" }, 404);
  })
  .post("/:id/menu", async (c) => {
    const profileId = await mayLoadMenu(c, c.req.param("id"));
    const body = ImportMenuSchema.safeParse(await jsonBody(c));
    if (!body.success) return c.json({ error: `send { url } with the menu page, PDF or ordering page (${issueMessage(body.error)})` }, 400);
    await paidGate(c, "menu_import", profileId);
    const deps = c.get("deps");
    let result;
    try {
      result = await importMenu(deps, { restaurantId: c.req.param("id"), url: body.data.url });
    } catch (e) {
      if (e instanceof SourceRejectedError) return c.json({ error: e.message }, e.status);
      throw e;
    }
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
    const parsed = RecommendSchema.safeParse(await jsonBody(c));
    if (!parsed.success) return c.json({ error: `send { profileId, exclude? } with text IDs (${issueMessage(parsed.error)})` }, 400);
    // The profile comes from the key; a profileId in the body must match it.
    const profileId = ownProfileId(c, parsed.data.profileId);
    const { db } = c.get("deps");
    const [restaurant, profile] = await Promise.all([getRestaurant(db, c.req.param("id")), getProfile(db, profileId)]);
    if (!restaurant || !profile) return c.json({ error: restaurant ? "profile not found" : "restaurant not found" }, 404);
    if (!restaurant.has_menu) return c.json({ error: "no menu loaded", suggest: "scan_menu" }, 409);
    await paidGate(c, "recommend", profileId);
    return c.json(await recommend({ db, llm: c.get("deps").llm }, restaurant.id, profileId, profile, parsed.data.exclude));
  })
  .get("/:id/fallback", async (c) => {
    // The profile comes from the token, never the URL, so links don't carry profile IDs.
    const profileId = ownProfileId(c, c.req.query("profileId"));
    const { db } = c.get("deps");
    const [restaurant, profile] = await Promise.all([getRestaurant(db, c.req.param("id")), getProfile(db, profileId)]);
    if (!restaurant || !profile) return c.json({ error: "not found" }, 404);
    const raw = c.req.query("exclude");
    const exclude = ExcludeSchema.safeParse(raw ? raw.split(",") : []);
    if (!exclude.success) return c.json({ error: `exclude must be comma-separated dish IDs (${issueMessage(exclude.error)})` }, 400);
    return c.json(await quickFallback(db, restaurant.id, profile, exclude.data));
  })
  .post("/:id/scan", async (c) => {
    const profileId = await mayLoadMenu(c, c.req.param("id"));
    const body = await c.req.parseBody();
    const photo = body.photo;
    if (!(photo instanceof File)) return c.json({ error: "Attach the photo as the 'photo' field." }, 400);
    const problem = validateUpload(photo);
    if (problem) return c.json({ error: problem }, 400);
    if (photo.type === PDF_TYPE) {
      // An uploaded PDF goes through the same checks and reader as a PDF link (page cap, text first, verified names).
      await paidGate(c, "menu_import", profileId);
      const deps = c.get("deps");
      const bytes = new Uint8Array(await photo.arrayBuffer());
      const src = { url: "uploaded PDF", kind: "pdf" as const, contentType: PDF_TYPE, bytes };
      const result = await importSource(deps, { restaurantId: c.req.param("id"), src, sourceUrl: null });
      if (result.status === "needs_review") return c.json({ ...result, error: importFailureMessage(result.failures) }, 422);
      return c.json(result, 201);
    }
    const mediaType = VISION_TYPES.find((t) => t === photo.type);
    if (!mediaType) return c.json({ error: "HEIC photos must be converted to JPEG before upload." }, 415);
    await paidGate(c, "menu_scan", profileId);
    const { db, blobs, llm } = c.get("deps");
    const result = await scanMenu({ db, blobs, llm }, { restaurantId: c.req.param("id"), bytes: new Uint8Array(await photo.arrayBuffer()), mediaType });
    return c.json(result, result.status === "retake" ? 422 : 201);
  })
  .post("/", async (c) => {
    const profileId = requireProfileOrAdmin(c);
    const parsed = NewRestaurantSchema.safeParse(await jsonBody(c));
    if (!parsed.success) return c.json({ error: issueMessage(parsed.error), issues: parsed.error.issues }, 400);
    if (!c.get("auth").admin) await rateLimit(c.get("deps").db, `restaurants:profile:${profileId}`, limitsOf(c).restaurantCreatesPerHour, windows.HOUR);
    const id = await createRestaurant(c.get("deps").db, { ...parsed.data, createdBy: profileId });
    return c.json({ id, ...parsed.data }, 201);
  });

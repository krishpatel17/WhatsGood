import { Hono } from "hono";
import { z } from "zod";
import type { AppEnv } from "../app";
import { catalogExclusions } from "./catalog";
import { createRestaurant, deleteRestaurant, getRestaurant, listRestaurants, restaurantOwner, unlistedRestaurantIds, unlistRestaurant } from "./repo";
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

type Outcome = { status: 201 | 400 | 415 | 422; body: Record<string, unknown>; active: boolean };
type Upload = { kind: "pdf" } | { kind: "image"; mediaType: (typeof VISION_TYPES)[number] };

/** Checks an uploaded menu file; a string is the reason it was refused (with its status). */
function readUpload(photo: unknown): Upload | { error: string; status: 400 | 415 } {
  if (!(photo instanceof File)) return { error: "Attach the photo or PDF as the 'photo' field.", status: 400 };
  const problem = validateUpload(photo);
  if (problem) return { error: problem, status: 400 };
  if (photo.type === PDF_TYPE) return { kind: "pdf" };
  const mediaType = VISION_TYPES.find((t) => t === photo.type);
  if (!mediaType) return { error: "HEIC photos must be converted to JPEG before upload.", status: 415 };
  return { kind: "image", mediaType };
}

/** Reads an uploaded menu into a restaurant. A PDF goes through the PDF-link reader (page cap, text first, verified names). */
async function runUpload(c: Context<AppEnv>, restaurantId: string, file: File, upload: Upload): Promise<Outcome> {
  const deps = c.get("deps");
  const bytes = new Uint8Array(await file.arrayBuffer());
  if (upload.kind === "pdf") {
    const src = { url: "uploaded PDF", kind: "pdf" as const, contentType: PDF_TYPE, bytes };
    const result = await importSource(deps, { restaurantId, src, sourceUrl: null });
    if (result.status === "needs_review") return { status: 422, body: { ...result, error: importFailureMessage(result.failures) }, active: false };
    return { status: 201, body: result, active: true };
  }
  const result = await scanMenu(deps, { restaurantId, bytes, mediaType: upload.mediaType });
  return { status: result.status === "retake" ? 422 : 201, body: result, active: result.status === "active" };
}

/** Imports a menu link into a restaurant. */
async function runImport(c: Context<AppEnv>, restaurantId: string, url: string): Promise<Outcome> {
  let result;
  try {
    result = await importMenu(c.get("deps"), { restaurantId, url });
  } catch (e) {
    if (e instanceof SourceRejectedError) return { status: e.status as 400 | 422, body: { error: e.message }, active: false };
    throw e;
  }
  if (result.status === "needs_review") return { status: 422, body: { ...result, error: importFailureMessage(result.failures) }, active: false };
  return { status: 201, body: result, active: true };
}

/**
 * A new restaurant exists only if its first menu reads: it is created, its menu is read, and on any failure (a
 * retake, a held menu, an error) it is deleted again with everything stored under it. A diner's new restaurant also
 * stays out of the public list until an admin approves it; the diner opens it by its link meanwhile.
 */
async function createWithMenu(
  c: Context<AppEnv>,
  fields: { name: string; address: string },
  task: "menu_scan" | "menu_import",
  read: (restaurantId: string) => Promise<Outcome>,
) {
  const profileId = requireProfileOrAdmin(c);
  const { db } = c.get("deps");
  const admin = c.get("auth").admin;
  if (!admin) await rateLimit(db, `restaurants:profile:${profileId}`, limitsOf(c).restaurantCreatesPerHour, windows.HOUR);
  await paidGate(c, task, profileId);
  const id = await createRestaurant(db, { ...fields, createdBy: profileId });
  if (!admin) await unlistRestaurant(db, id);
  let outcome: Outcome;
  try {
    outcome = await read(id);
  } catch (e) {
    await deleteRestaurant(db, id);
    throw e;
  }
  if (!outcome.active) {
    await deleteRestaurant(db, id);
    return c.json({ ...outcome.body, created: false }, outcome.status);
  }
  return c.json({ ...outcome.body, id, name: fields.name, listed: admin, created: true }, 201);
}

const NewWithMenuSchema = z.object({
  name: text(MAX_NAME_CHARS).min(1, "is required"),
  address: text(MAX_ADDRESS_CHARS).min(1).optional(),
});

export const restaurantRoutes = new Hono<AppEnv>()
  .get("/", async (c) => {
    const q = SearchQuery.safeParse(c.req.query("q") ?? "");
    if (!q.success) return c.json({ error: issueMessage(q.error) }, 400);
    const limit = intParam(c.req.query("limit"), DEFAULT_PAGE_SIZE, MAX_PAGE_SIZE);
    const offset = intParam(c.req.query("offset"), 0, Number.MAX_SAFE_INTEGER);
    if (limit === null || limit === 0 || offset === null) return c.json({ error: `limit must be 1-${MAX_PAGE_SIZE} and offset a whole number` }, 400);
    const { db, hiddenRestaurantIds } = c.get("deps");
    // Two independent reads: in parallel, so the list costs one database round trip, not two.
    const [unlisted, all] = await Promise.all([unlistedRestaurantIds(db), listRestaurants(db)]);
    const rows = all.filter((row) => !catalogExclusions.has(row.id) && !hiddenRestaurantIds?.has(row.id) && !unlisted.has(row.id));
    const matches = q.data ? searchRestaurants(rows, q.data) : rows;
    const results = matches.slice(offset, offset + limit);
    const page = { results, total: matches.length, limit, offset, nextOffset: offset + limit < matches.length ? offset + limit : null };
    // The list changes only when an admin adds or approves a restaurant, so browsers may reuse it for a minute and
    // show a stale copy while refetching for ten more. Searches are cheap to repeat and are not cached.
    if (!q.data) c.header("Cache-Control", "public, max-age=60, stale-while-revalidate=600");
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
    const out = await runImport(c, c.req.param("id"), body.data.url);
    return c.json(out.body, out.status);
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
    const upload = readUpload(body.photo);
    if ("error" in upload) return c.json({ error: upload.error }, upload.status);
    await paidGate(c, upload.kind === "pdf" ? "menu_import" : "menu_scan", profileId);
    const out = await runUpload(c, c.req.param("id"), body.photo as File, upload);
    return c.json(out.body, out.status);
  })
  // New restaurant + its first menu in one request: nothing is kept unless the menu reads (see createWithMenu).
  .post("/scan", async (c) => {
    const body = await c.req.parseBody();
    const fields = NewWithMenuSchema.safeParse({ name: body.name, address: body.address || undefined });
    if (!fields.success) return c.json({ error: `send the restaurant name as 'name' (${issueMessage(fields.error)})` }, 400);
    const upload = readUpload(body.photo);
    if ("error" in upload) return c.json({ error: upload.error }, upload.status);
    const address = fields.data.address ?? (upload.kind === "pdf" ? "Added from a menu PDF" : "Added from a menu photo");
    return createWithMenu(c, { name: fields.data.name, address }, upload.kind === "pdf" ? "menu_import" : "menu_scan", (id) =>
      runUpload(c, id, body.photo as File, upload),
    );
  })
  .post("/import", async (c) => {
    const parsed = NewWithMenuSchema.extend({ url: httpUrl }).safeParse(await jsonBody(c));
    if (!parsed.success) return c.json({ error: `send { name, url } (${issueMessage(parsed.error)})` }, 400);
    const { name, url } = parsed.data;
    return createWithMenu(c, { name, address: parsed.data.address ?? "Added from a menu link" }, "menu_import", (id) => runImport(c, id, url));
  })
  .post("/", async (c) => {
    const profileId = requireProfileOrAdmin(c);
    const parsed = NewRestaurantSchema.safeParse(await jsonBody(c));
    if (!parsed.success) return c.json({ error: issueMessage(parsed.error), issues: parsed.error.issues }, 400);
    if (!c.get("auth").admin) await rateLimit(c.get("deps").db, `restaurants:profile:${profileId}`, limitsOf(c).restaurantCreatesPerHour, windows.HOUR);
    const id = await createRestaurant(c.get("deps").db, { ...parsed.data, createdBy: profileId });
    // A diner's restaurant waits for an admin before it appears in the public list.
    if (!c.get("auth").admin) await unlistRestaurant(c.get("deps").db, id);
    return c.json({ id, ...parsed.data, listed: c.get("auth").admin }, 201);
  });

import { Hono } from "hono";
import { z } from "zod";
import type { AppEnv } from "../app";
import { createRestaurant, getRestaurant, listRestaurants } from "./repo";
import { searchRestaurants } from "./search";
import { scanMenu, validateUpload, VISION_TYPES } from "../menu/scan";
import { fetchReviews } from "../reviews/collect";
import { importFailureMessage, importMenu } from "../menu/import";
import { extractMentions } from "../reviews/mentions";
import { getProfile } from "../profile/repo";
import { quickFallback, recommend } from "../recommend/service";
import { DEFAULT_PAGE_SIZE, httpUrl, idString, intParam, issueMessage, MAX_ADDRESS_CHARS, MAX_AREA_CHARS, MAX_NAME_CHARS, MAX_PAGE_SIZE, MAX_QUERY_CHARS } from "../http/input";
import { SourceRejectedError } from "../menu/fetcher";

const text = (max: number) => z.string({ error: (iss) => (iss.input === undefined ? "is required" : "must be text") }).trim().max(max, `must be at most ${max} characters`);
const NewRestaurantSchema = z.object({
  name: text(MAX_NAME_CHARS).min(1, "is required"),
  address: text(MAX_ADDRESS_CHARS).min(1, "is required"),
  area: text(MAX_AREA_CHARS).optional(),
  mapsUrl: httpUrl.optional(),
});
const ImportMenuSchema = z.object({ url: httpUrl });
const RecommendSchema = z.object({ profileId: idString });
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
    const rows = await listRestaurants(c.get("deps").db);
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
    const deps = c.get("deps");
    if (!(await getRestaurant(deps.db, c.req.param("id")))) return c.json({ error: "not found" }, 404);
    const body = ImportMenuSchema.safeParse(await jsonBody(c));
    if (!body.success) return c.json({ error: `send { url } with the menu page, PDF or ordering page (${issueMessage(body.error)})` }, 400);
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
  .post("/:id/reviews/fetch", async (c) => {
    const { db, fetch, apifyToken } = c.get("deps");
    if (!(await getRestaurant(db, c.req.param("id")))) return c.json({ error: "not found" }, 404);
    return c.json(await fetchReviews({ db, fetch, apifyToken }, c.req.param("id")));
  })
  .post("/:id/reviews/extract", async (c) => {
    const { db, llm } = c.get("deps");
    if (!(await getRestaurant(db, c.req.param("id")))) return c.json({ error: "not found" }, 404);
    return c.json(await extractMentions({ db, llm }, c.req.param("id")));
  })
  .post("/:id/recommend", async (c) => {
    const { db, llm } = c.get("deps");
    const parsed = RecommendSchema.safeParse(await jsonBody(c));
    if (!parsed.success) return c.json({ error: `send { profileId } as text (${issueMessage(parsed.error)})` }, 400);
    const body = parsed.data;
    const [restaurant, profile] = await Promise.all([getRestaurant(db, c.req.param("id")), getProfile(db, body.profileId)]);
    if (!restaurant || !profile) return c.json({ error: restaurant ? "profile not found" : "restaurant not found" }, 404);
    if (!restaurant.has_menu) return c.json({ error: "no menu loaded", suggest: "scan_menu" }, 409);
    return c.json(await recommend({ db, llm }, restaurant.id, body.profileId, profile));
  })
  .get("/:id/fallback", async (c) => {
    const { db } = c.get("deps");
    const [restaurant, profile] = await Promise.all([getRestaurant(db, c.req.param("id")), getProfile(db, c.req.query("profileId") ?? "")]);
    if (!restaurant || !profile) return c.json({ error: "not found" }, 404);
    return c.json(await quickFallback(db, restaurant.id, profile));
  })
  .post("/:id/scan", async (c) => {
    const { db, blobs, llm } = c.get("deps");
    if (!(await getRestaurant(db, c.req.param("id")))) return c.json({ error: "not found" }, 404);
    const body = await c.req.parseBody();
    const photo = body.photo;
    if (!(photo instanceof File)) return c.json({ error: "Attach the photo as the 'photo' field." }, 400);
    const problem = validateUpload(photo);
    if (problem) return c.json({ error: problem }, 400);
    const mediaType = VISION_TYPES.find((t) => t === photo.type);
    if (!mediaType) return c.json({ error: "HEIC photos must be converted to JPEG before upload." }, 415);
    const result = await scanMenu({ db, blobs, llm }, { restaurantId: c.req.param("id"), bytes: new Uint8Array(await photo.arrayBuffer()), mediaType });
    return c.json(result, result.status === "retake" ? 422 : 201);
  })
  .post("/", async (c) => {
    const parsed = NewRestaurantSchema.safeParse(await jsonBody(c));
    if (!parsed.success) return c.json({ error: issueMessage(parsed.error), issues: parsed.error.issues }, 400);
    const id = await createRestaurant(c.get("deps").db, parsed.data);
    return c.json({ id, ...parsed.data }, 201);
  });

// Red-team finding 1: profiles, ratings, dismissals and pending ratings belong to the profile token
// that created them; shared menus, review fetches and the audit are admin-only.
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createApp } from "../src/app";
import { createProfile } from "../src/profile/repo";
import { ProfileSchema } from "../src/profile/schema";
import { isAdminToken, signProfileToken, verifyProfileToken } from "../src/auth/token";
import { testDb } from "./helpers/db";
import { mockLlm } from "./helpers/llm";
import { fakeFetch, memoryBlobs } from "./helpers/blobs";
import { seedRecommendation } from "./helpers/recommendation";
import { easyMenu } from "./fixtures/menus";
import { asAdmin, asProfile, authDeps, TEST_ADMIN, TEST_SECRET } from "./helpers/auth";
import { readFileSync } from "node:fs";

const html = readFileSync(import.meta.dirname + "/fixtures/menu-easy.html", "utf8");
const JSON_HEADERS = { "content-type": "application/json" };

describe("RT-01 profile tokens", () => {
  it("[ai] RT01-U1 unit: a token verifies only for its own profile and secret", async () => {
    const token = await signProfileToken(TEST_SECRET, "p1");
    expect(await verifyProfileToken(TEST_SECRET, token)).toBe("p1");
    expect(await verifyProfileToken("a-different-secret-0123456789", token)).toBeNull();
    // Swapping in another profile ID breaks the signature.
    expect(await verifyProfileToken(TEST_SECRET, token.replace(/^p1\./, "p2."))).toBeNull();
    for (const bad of [undefined, "", "p1", ".sig", "p1.not*base64", "p1.AAAA"]) expect(await verifyProfileToken(TEST_SECRET, bad)).toBeNull();
    // A missing or placeholder secret protects nothing, so nothing verifies and nothing is signed.
    expect(await verifyProfileToken("short", token)).toBeNull();
    await expect(signProfileToken(undefined, "p1")).rejects.toThrow(/PROFILE_TOKEN_SECRET/);
  });

  it("[ai] RT01-U2 unit: the admin check needs the exact configured token", async () => {
    expect(await isAdminToken(TEST_ADMIN, TEST_ADMIN)).toBe(true);
    expect(await isAdminToken(TEST_ADMIN, TEST_ADMIN + "x")).toBe(false);
    expect(await isAdminToken(TEST_ADMIN, undefined)).toBe(false);
    expect(await isAdminToken(undefined, "anything-at-all-0123456789")).toBe(false);
    expect(await isAdminToken("short", "short")).toBe(false);
  });

  it("[ai] RT01-I1 integration: with no signing secret, profiles can't be created", async () => {
    const db = testDb();
    const res = await createApp({ db }).request("/profiles", { method: "POST", headers: JSON_HEADERS, body: "{}" });
    expect(res.status).toBe(503);
    expect(db.raw.prepare("SELECT COUNT(*) AS n FROM profiles").get()).toEqual({ n: 0 });
  });
});

describe("RT-01 a diner's profile can only be read or changed with its token", () => {
  let db: ReturnType<typeof testDb>;
  let app: ReturnType<typeof createApp>;
  let id: string;
  let token: string;
  let otherToken: string;
  const stored = () => (db.raw.prepare("SELECT data, updated_at FROM profiles WHERE id = ?").get(id) as { data: string; updated_at: string });

  beforeEach(async () => {
    db = testDb();
    app = createApp({ ...authDeps, db });
    const created = (await (await app.request("/profiles", { method: "POST", headers: JSON_HEADERS, body: JSON.stringify({ allergies: ["peanut"] }) })).json()) as { id: string; token: string };
    ({ id, token } = created);
    otherToken = ((await (await app.request("/profiles", { method: "POST", headers: JSON_HEADERS, body: "{}" })).json()) as { token: string }).token;
  });

  it("[ai] RT01-I2 integration: the red-team repro, an anonymous PATCH removing a peanut allergy, is rejected and the DB is unchanged", async () => {
    const before = stored();
    const patch = (headers: Record<string, string>) => app.request(`/profiles/${id}`, { method: "PATCH", headers: { ...JSON_HEADERS, ...headers }, body: JSON.stringify({ allergies: [] }) });
    expect((await patch({})).status).toBe(401);
    expect((await patch({ authorization: "Bearer not-a-token" })).status).toBe(401);
    expect((await patch({ authorization: `Bearer ${id}.forgedsignature` })).status).toBe(401);
    expect((await patch({ authorization: `Bearer ${otherToken}` })).status).toBe(403);
    expect(stored()).toEqual(before);
    expect(JSON.parse(stored().data).allergies).toEqual(["peanut"]);
    // The real owner still can.
    const own = await patch({ authorization: `Bearer ${token}` });
    expect(own.status).toBe(200);
    expect(JSON.parse(stored().data).allergies).toEqual([]);
  });

  it("[ai] RT01-I3 integration: GET of a profile and its pending rating need the owner's token", async () => {
    for (const path of [`/profiles/${id}`, `/profiles/${id}/pending-rating`]) {
      expect((await app.request(path)).status).toBe(401);
      expect((await app.request(path, { headers: { authorization: `Bearer ${otherToken}` } })).status).toBe(403);
      expect((await app.request(path, { headers: { authorization: `Bearer ${token}` } })).status).toBe(200);
    }
  });
});

describe("RT-01 ratings, dismissals and pending ratings belong to the recommendation's profile", () => {
  let db: ReturnType<typeof testDb>;
  let app: ReturnType<typeof createApp>;
  let s: Awaited<ReturnType<typeof seedRecommendation>>;
  let stranger: Record<string, string>;
  const state = () => db.raw.prepare("SELECT dismissed_at, prompted_at, (SELECT COUNT(*) FROM ratings) AS ratings, (SELECT COUNT(*) FROM events WHERE type IN ('pick_ordered','rating_submitted')) AS events FROM recommendations WHERE id = ?").get(s.recommendationId);

  beforeEach(async () => {
    db = testDb();
    s = await seedRecommendation(db);
    app = createApp({ ...authDeps, db });
    stranger = await asProfile(await createProfile(db, ProfileSchema.parse({})));
    db.raw.prepare("UPDATE recommendations SET created_at = ?").run("2020-01-01T00:00:00Z");
  });

  it("[ai] RT01-I4 integration: anonymous and other-user requests are rejected and change nothing", async () => {
    const before = state();
    const rating = JSON.stringify({ dishId: s.dishId("Dan Dan Noodles"), rating: 1 });
    for (const headers of [{}, stranger]) {
      const want = Object.keys(headers).length ? 403 : 401;
      expect((await app.request(`/recommendations/${s.recommendationId}`, { headers })).status).toBe(want);
      expect((await app.request(`/recommendations/${s.recommendationId}/dismiss`, { method: "POST", headers })).status).toBe(want);
      expect((await app.request(`/recommendations/${s.recommendationId}/rating`, { method: "POST", headers: { ...JSON_HEADERS, ...headers }, body: rating })).status).toBe(want);
      expect((await app.request(`/profiles/${s.profileId}/pending-rating`, { headers })).status).toBe(want);
    }
    // A pending-rating poll by someone else must not use up the owner's one prompt.
    expect(state()).toEqual(before);
  });

  it("[ai] RT01-I5 integration: the owner still reads, rates and dismisses", async () => {
    const owner = await asProfile(s.profileId);
    expect((await app.request(`/recommendations/${s.recommendationId}`, { headers: owner })).status).toBe(200);
    const pending = (await (await app.request(`/profiles/${s.profileId}/pending-rating`, { headers: owner })).json()) as { recommendation: { id: string } | null };
    expect(pending.recommendation?.id).toBe(s.recommendationId);
    const rated = await app.request(`/recommendations/${s.recommendationId}/rating`, { method: "POST", headers: { ...JSON_HEADERS, ...owner }, body: JSON.stringify({ dishId: s.dishId("Dan Dan Noodles"), rating: 5 }) });
    expect(rated.status).toBe(201);
    expect((await app.request(`/recommendations/${s.recommendationId}/dismiss`, { method: "POST", headers: owner })).status).toBe(204);
    expect((await app.request(`/recommendations/missing/dismiss`, { method: "POST", headers: owner })).status).toBe(404);
    expect((await app.request(`/recommendations/missing/rating`, { method: "POST", headers: { ...JSON_HEADERS, ...owner }, body: "{}" })).status).toBe(404);
    expect((await app.request(`/recommendations/missing`, { headers: owner })).status).toBe(404);
  });

  it("[ai] RT01-I6 integration: picks and the quick list come from the token's profile, never another profile ID in the request", async () => {
    const llm = mockLlm([]);
    const picks = createApp({ ...authDeps, db, llm });
    expect((await picks.request("/restaurants/r1/recommend", { method: "POST", headers: JSON_HEADERS, body: JSON.stringify({ profileId: s.profileId }) })).status).toBe(401);
    expect((await picks.request("/restaurants/r1/recommend", { method: "POST", headers: { ...JSON_HEADERS, ...stranger }, body: JSON.stringify({ profileId: s.profileId }) })).status).toBe(403);
    expect((await picks.request(`/restaurants/r1/fallback?profileId=${s.profileId}`)).status).toBe(401);
    expect((await picks.request(`/restaurants/r1/fallback?profileId=${s.profileId}`, { headers: stranger })).status).toBe(403);
    expect(llm.calls).toHaveLength(0);
    // No profile ID in the URL: the token alone says whose quick list it is.
    expect((await picks.request("/restaurants/r1/fallback", { headers: await asProfile(s.profileId) })).status).toBe(200);
  });
});

describe("RT-01 admin-only routes", () => {
  let db: ReturnType<typeof testDb>;
  let diner: Record<string, string>;
  beforeEach(async () => {
    db = testDb();
    await seedRecommendation(db);
    db.raw.prepare("UPDATE restaurants SET maps_url = 'https://maps.example/r1'").run();
    diner = await asProfile(await createProfile(db, ProfileSchema.parse({})));
  });

  it("[ai] RT01-I7 integration: audit, review fetch and review extraction reject non-admins before Apify or the model", async () => {
    const apify = vi.fn(async () => Response.json([]));
    const llm = mockLlm([]);
    const app = createApp({ ...authDeps, db, llm, fetch: apify as unknown as typeof fetch, apifyToken: "t" });
    const reviews = () => db.raw.prepare("SELECT COUNT(*) AS n FROM reviews").get();
    const before = reviews();
    for (const headers of [{}, diner, { "x-admin-token": "wrong-admin-token-0123456789" }]) {
      expect((await app.request("/admin/audit", { headers })).status).toBe(403);
      expect((await app.request("/restaurants/r1/reviews/fetch", { method: "POST", headers })).status).toBe(403);
      expect((await app.request("/restaurants/r1/reviews/extract", { method: "POST", headers })).status).toBe(403);
    }
    expect(apify).not.toHaveBeenCalled();
    expect(llm.calls).toHaveLength(0);
    expect(reviews()).toEqual(before);
    expect((await app.request("/admin/audit", { headers: asAdmin() })).status).toBe(200);
    expect((await app.request("/restaurants/nope/reviews/fetch", { method: "POST", headers: asAdmin() })).status).toBe(404);
    expect((await app.request("/restaurants/nope/reviews/extract", { method: "POST", headers: asAdmin() })).status).toBe(404);
  });

  it("[ai] RT01-I8 integration: with no ADMIN_TOKEN configured, admin routes stay closed", async () => {
    const res = await createApp({ db, authSecret: TEST_SECRET }).request("/admin/audit", { headers: asAdmin() });
    expect(res.status).toBe(403);
  });

  it("[ai] RT01-I9 integration: admins may run review extraction", async () => {
    const llm = mockLlm([{ mentions: [] }]);
    const res = await createApp({ ...authDeps, db, llm }).request("/restaurants/r1/reviews/extract", { method: "POST", headers: asAdmin() });
    expect(res.status).toBe(200);
    expect(llm.calls).toHaveLength(1);
  });
});

describe("RT-01 shared menus", () => {
  const menuFetch = () => vi.fn(fakeFetch({ "https://t.example/menu": { body: html, contentType: "text/html" } }));
  const post = (app: ReturnType<typeof createApp>, path: string, headers: Record<string, string>, body: unknown) =>
    app.request(path, { method: "POST", headers: { ...JSON_HEADERS, ...headers }, body: JSON.stringify(body) });
  const activeMenus = (db: ReturnType<typeof testDb>, id: string) => db.raw.prepare("SELECT id FROM menus WHERE restaurant_id = ? AND status = 'active'").all(id);

  it("[ai] RT01-I10 integration: a diner can't replace a live shared menu, and nothing is fetched or sent to the model", async () => {
    const db = testDb();
    await seedRecommendation(db);
    const before = activeMenus(db, "r1");
    const llm = mockLlm([]);
    const fetcher = menuFetch();
    const app = createApp({ ...authDeps, db, llm, blobs: memoryBlobs(), fetch: fetcher });
    const diner = await asProfile(await createProfile(db, ProfileSchema.parse({})));
    expect((await post(app, "/restaurants/r1/menu", {}, { url: "https://t.example/menu" })).status).toBe(401);
    expect((await post(app, "/restaurants/r1/menu", diner, { url: "https://t.example/menu" })).status).toBe(403);
    const form = new FormData();
    form.append("photo", new File([new Uint8Array([0xff, 0xd8, 0xff])], "menu.jpg", { type: "image/jpeg" }));
    expect((await app.request("/restaurants/r1/scan", { method: "POST", headers: diner, body: form })).status).toBe(403);
    expect(fetcher).not.toHaveBeenCalled();
    expect(llm.calls).toHaveLength(0);
    expect(activeMenus(db, "r1")).toEqual(before);
  });

  it("[ai] RT01-I11 integration: a diner adds a restaurant and its first menu; only they or an admin can replace it", async () => {
    const db = testDb();
    const app = createApp({ ...authDeps, db, llm: mockLlm([easyMenu, easyMenu, easyMenu]), blobs: memoryBlobs(), fetch: menuFetch() });
    const owner = await asProfile(await createProfile(db, ProfileSchema.parse({})));
    const other = await asProfile(await createProfile(db, ProfileSchema.parse({})));
    expect((await post(app, "/restaurants", {}, { name: "New Place", address: "2 Main St" })).status).toBe(401);
    const { id } = (await (await post(app, "/restaurants", owner, { name: "New Place", address: "2 Main St" })).json()) as { id: string };
    expect((await post(app, `/restaurants/${id}/menu`, owner, { url: "https://t.example/menu" })).status).toBe(201);
    const live = activeMenus(db, id);
    expect((await post(app, `/restaurants/${id}/menu`, other, { url: "https://t.example/menu" })).status).toBe(403);
    expect(activeMenus(db, id)).toEqual(live);
    expect((await post(app, `/restaurants/${id}/menu`, owner, { url: "https://t.example/menu" })).status).toBe(201);
    expect((await post(app, `/restaurants/${id}/menu`, asAdmin(), { url: "https://t.example/menu" })).status).toBe(201);
    expect((await post(app, `/restaurants/missing/menu`, owner, { url: "https://t.example/menu" })).status).toBe(404);
  });
});

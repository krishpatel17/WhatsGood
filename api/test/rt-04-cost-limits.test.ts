// Red-team finding 4: per-profile and global rate limits, a daily cap on paid model and Apify calls,
// a per-request retry budget, PDF checks and a smaller review fetch. Rejected requests never reach the
// model or Apify mocks.
import { beforeEach, describe, expect, it, vi } from "vitest";
import { PDFDocument } from "pdf-lib";
import { createApp, depsFromEnv, type Env } from "../src/app";
import { createProfile } from "../src/profile/repo";
import { createRestaurant } from "../src/restaurants/repo";
import { ProfileSchema } from "../src/profile/schema";
import { bump, DEFAULT_LIMITS, type Limits, MAX_PDF_PAGES, meteredLlm, peek, windows } from "../src/limits/limits";
import { checkPdf } from "../src/menu/pdf-check";
import { importMenu } from "../src/menu/import";
import { APIFY_ACTOR, MAX_REVIEWS } from "../src/reviews/collect";
import { testDb } from "./helpers/db";
import { mockLlm } from "./helpers/llm";
import { fakeFetch, memoryBlobs } from "./helpers/blobs";
import { seedRecommendation } from "./helpers/recommendation";
import { easyMenu } from "./fixtures/menus";
import { asAdmin, asProfile, authDeps } from "./helpers/auth";

const JSON_HEADERS = { "content-type": "application/json" };
const limits = (over: Partial<Limits>): Limits => ({ ...DEFAULT_LIMITS, ...over, callsPerRequest: { ...DEFAULT_LIMITS.callsPerRequest, ...over.callsPerRequest } });
const goodPicks = { picks: [{ dish: "Dan Dan Noodles", reason: "Most loved.", quotes: ["Best dan dan noodles in town"], mention_count: 1 }] };

async function pdfWithPages(n: number): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  for (let i = 0; i < n; i++) doc.addPage([200, 200]).drawText(`Page ${i + 1}`);
  return doc.save();
}

describe("RT-04 counters", () => {
  it("[ai] RT04-U1 unit: fixed-window counters count up per window and reset in the next", async () => {
    const db = testDb();
    const t = Date.UTC(2026, 10, 30, 12, 0, 30);
    expect(await peek(db, "x", windows.MINUTE, t)).toBe(0);
    expect(await bump(db, "x", windows.MINUTE, t)).toBe(1);
    expect(await bump(db, "x", windows.MINUTE, t + 1000)).toBe(2);
    expect(await peek(db, "x", windows.MINUTE, t)).toBe(2);
    expect(await bump(db, "x", windows.MINUTE, t + windows.MINUTE)).toBe(1);
    expect(await bump(db, "y", windows.MINUTE, t)).toBe(1);
  });

  it("[ai] RT04-U2 unit: the metered model stops at the per-request budget and the daily cap without calling the model", async () => {
    const db = testDb();
    const llm = mockLlm([{}, {}, {}]);
    const req = { task: "t", system: "s", messages: [], schema: {} as never };
    const perRequest = meteredLlm(llm, db, 100, 2);
    await perRequest.json(req);
    await perRequest.json(req);
    await expect(perRequest.json(req)).rejects.toMatchObject({ status: 429 });
    expect(llm.calls).toHaveLength(2);
    // Two calls already count against today's cap of 2.
    await expect(meteredLlm(llm, db, 2, 5).json(req)).rejects.toMatchObject({ status: 429 });
    expect(llm.calls).toHaveLength(2);
  });

  it("[ai] RT04-U3 unit: daily caps can be set from the Worker env; anything else keeps the defaults", () => {
    const env = { ANTHROPIC_API_KEY: "x", DAILY_MODEL_CALL_CAP: "40", DAILY_APIFY_RUN_CAP: "3" } as unknown as Env;
    expect(depsFromEnv(env).limits).toMatchObject({ dailyModelCalls: 40, dailyApifyRuns: 3, profilePaidPerHour: DEFAULT_LIMITS.profilePaidPerHour });
    expect(depsFromEnv({ ...env, DAILY_APIFY_RUN_CAP: undefined } as Env).limits).toMatchObject({ dailyModelCalls: 40, dailyApifyRuns: DEFAULT_LIMITS.dailyApifyRuns });
    expect(depsFromEnv({ ...env, DAILY_MODEL_CALL_CAP: "lots", DAILY_APIFY_RUN_CAP: undefined } as Env).limits).toBeUndefined();
  });
});

describe("RT-04 picks are rate limited and capped before the model", () => {
  let db: ReturnType<typeof testDb>;
  let s: Awaited<ReturnType<typeof seedRecommendation>>;
  beforeEach(async () => {
    db = testDb();
    s = await seedRecommendation(db);
  });
  const recommend = async (app: ReturnType<typeof createApp>, profileId: string) =>
    app.request("/restaurants/r1/recommend", { method: "POST", headers: await asProfile(profileId, JSON_HEADERS), body: JSON.stringify({ profileId }) });

  it("[ai] RT04-I1 integration: one profile over its hourly limit gets 429 and the model is not called", async () => {
    const llm = mockLlm([goodPicks, goodPicks]);
    const app = createApp({ ...authDeps, db, llm, limits: limits({ profilePaidPerHour: 2 }) });
    expect((await recommend(app, s.profileId)).status).toBe(200);
    expect((await recommend(app, s.profileId)).status).toBe(200);
    const over = await recommend(app, s.profileId);
    expect(over.status).toBe(429);
    expect(((await over.json()) as { error: string }).error).toMatch(/too many/i);
    expect(llm.calls).toHaveLength(2);
    // The free quick list still works for that diner.
    expect((await app.request("/restaurants/r1/fallback", { headers: await asProfile(s.profileId) })).status).toBe(200);
  });

  it("[ai] RT04-I2 integration: the global limit holds across profiles", async () => {
    const llm = mockLlm([goodPicks]);
    const app = createApp({ ...authDeps, db, llm, limits: limits({ globalPaidPerMinute: 1 }) });
    const other = await createProfile(db, ProfileSchema.parse({}));
    expect((await recommend(app, s.profileId)).status).toBe(200);
    expect((await recommend(app, other)).status).toBe(429);
    expect(llm.calls).toHaveLength(1);
  });

  it("[ai] RT04-I3 integration: once today's model calls are used up, paid requests are 429 before the model", async () => {
    const llm = mockLlm([goodPicks]);
    const app = createApp({ ...authDeps, db, llm, limits: limits({ dailyModelCalls: 1 }) });
    expect((await recommend(app, s.profileId)).status).toBe(200);
    const spent = await recommend(app, s.profileId);
    expect(spent.status).toBe(429);
    expect(((await spent.json()) as { error: string }).error).toMatch(/today/i);
    expect(llm.calls).toHaveLength(1);
    expect(await peek(db, "model:day", windows.DAY)).toBe(1);
  });

  it("[ai] RT04-I4 integration: the retry budget caps model calls in one request; picks fall back to the quick list", async () => {
    const llm = mockLlm([{ raw: "not json" }, { raw: "not json" }, { raw: "not json" }]);
    const app = createApp({ ...authDeps, db, llm, limits: limits({ callsPerRequest: { recommend: 1 } as Limits["callsPerRequest"] }) });
    const res = await recommend(app, s.profileId);
    expect(res.status).toBe(200);
    expect(((await res.json()) as { mode: string }).mode).toBe("fallback");
    expect(llm.calls).toHaveLength(1);
  });

  it("[ai] RT04-I5 integration: admins skip the request-rate limits but not the daily cap", async () => {
    const llm = mockLlm([{ mentions: [] }, { mentions: [] }]);
    const app = createApp({ ...authDeps, db, llm, limits: limits({ profilePaidPerHour: 0, globalPaidPerMinute: 0, dailyModelCalls: 1 }) });
    expect((await app.request("/restaurants/r1/reviews/extract", { method: "POST", headers: asAdmin() })).status).toBe(200);
    expect((await app.request("/restaurants/r1/reviews/extract", { method: "POST", headers: asAdmin() })).status).toBe(429);
    expect(llm.calls).toHaveLength(1);
  });
});

describe("RT-04 menus and reviews", () => {
  let db: ReturnType<typeof testDb>;
  let diner: string;
  beforeEach(async () => {
    db = testDb();
    diner = await createProfile(db, ProfileSchema.parse({}));
    await createRestaurant(db, { id: "r1", name: "PDF Place", address: "1 Main St", mapsUrl: "https://maps.example/r1", createdBy: diner });
  });
  const importUrl = async (app: ReturnType<typeof createApp>, url: string) =>
    app.request("/restaurants/r1/menu", { method: "POST", headers: await asProfile(diner, JSON_HEADERS), body: JSON.stringify({ url }) });
  const menus = () => db.raw.prepare("SELECT COUNT(*) AS n FROM menus").get();

  it("[ai] RT04-I6 integration: a PDF over the page cap is rejected with 413 before the model, and nothing is stored", async () => {
    const llm = mockLlm([]);
    const blobs = memoryBlobs();
    const app = createApp({ ...authDeps, db, llm, blobs, fetch: fakeFetch({ "https://pdf.example/menu.pdf": { body: await pdfWithPages(MAX_PDF_PAGES + 1), contentType: "application/pdf" } }) });
    const res = await importUrl(app, "https://pdf.example/menu.pdf");
    expect(res.status).toBe(413);
    expect(((await res.json()) as { error: string }).error).toContain(`limited to ${MAX_PDF_PAGES}`);
    expect(llm.calls).toHaveLength(0);
    expect(blobs.store.size).toBe(0);
    expect(menus()).toEqual({ n: 0 });
  });

  it("[ai] RT04-I7 integration: a file served as a PDF that isn't one is rejected with 422 before the model", async () => {
    const llm = mockLlm([]);
    const app = createApp({ ...authDeps, db, llm, blobs: memoryBlobs(), fetch: fakeFetch({ "https://pdf.example/menu.pdf": { body: "<html>not a pdf</html>", contentType: "application/pdf" } }) });
    expect((await importUrl(app, "https://pdf.example/menu.pdf")).status).toBe(422);
    expect(llm.calls).toHaveLength(0);
  });

  it("[ai] RT04-U4 unit: PDFs at the cap pass; damaged PDFs are counted from their page objects", async () => {
    expect(await checkPdf(await pdfWithPages(MAX_PDF_PAGES))).toBe(MAX_PDF_PAGES);
    const damaged = new TextEncoder().encode("%PDF-1.4\n" + "<< /Type /Page >>\n".repeat(MAX_PDF_PAGES + 5) + "%%EOF");
    await expect(checkPdf(damaged)).rejects.toMatchObject({ status: 413 });
    // Bulk imports outside the routes get the same check.
    const fetcher = fakeFetch({ "https://pdf.example/big.pdf": { body: damaged, contentType: "application/pdf" } });
    const llm = mockLlm([]);
    await expect(importMenu({ db, blobs: memoryBlobs(), llm, fetch: fetcher }, { restaurantId: "r1", url: "https://pdf.example/big.pdf" })).rejects.toMatchObject({ status: 413 });
    expect(llm.calls).toHaveLength(0);
  });

  it("[ai] RT04-I8 integration: menu imports and scans over the limits never fetch the page or call the model", async () => {
    const fetcher = vi.fn(fakeFetch({}));
    const llm = mockLlm([]);
    const app = createApp({ ...authDeps, db, llm, blobs: memoryBlobs(), fetch: fetcher, limits: limits({ profilePaidPerHour: 0 }) });
    expect((await importUrl(app, "https://t.example/menu")).status).toBe(429);
    const form = new FormData();
    form.append("photo", new File([new Uint8Array([0xff, 0xd8, 0xff])], "menu.jpg", { type: "image/jpeg" }));
    expect((await app.request("/restaurants/r1/scan", { method: "POST", headers: await asProfile(diner), body: form })).status).toBe(429);
    expect(fetcher).not.toHaveBeenCalled();
    expect(llm.calls).toHaveLength(0);
    expect(menus()).toEqual({ n: 0 });
  });

  it("[ai] RT04-I9 integration: a long PDF import stops at its retry budget", async () => {
    // Every page answer fails validation, so each page would retry; the budget ends the import first.
    const llm = mockLlm(Array(20).fill({ raw: "not json" }));
    const app = createApp({
      ...authDeps, db, llm, blobs: memoryBlobs(),
      fetch: fakeFetch({ "https://pdf.example/menu.pdf": { body: await pdfWithPages(3), contentType: "application/pdf" } }),
      limits: limits({ callsPerRequest: { menu_import: 4 } as Limits["callsPerRequest"] }),
    });
    expect((await importUrl(app, "https://pdf.example/menu.pdf")).status).toBe(429);
    expect(llm.calls.length).toBeLessThanOrEqual(4);
  });

  it("[ai] RT04-I10 integration: Apify review runs stop at the daily cap, and each run asks for at most MAX_REVIEWS", async () => {
    expect(MAX_REVIEWS).toBeLessThanOrEqual(100);
    const apify = vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) => Response.json([]));
    const app = createApp({ ...authDeps, db, fetch: apify as unknown as typeof fetch, apifyToken: "t", limits: limits({ dailyApifyRuns: 1 }) });
    expect((await app.request("/restaurants/r1/reviews/fetch", { method: "POST", headers: asAdmin() })).status).toBe(200);
    expect((await app.request("/restaurants/r1/reviews/fetch", { method: "POST", headers: asAdmin() })).status).toBe(429);
    expect(apify).toHaveBeenCalledOnce();
    expect(String(apify.mock.calls[0][0])).toContain(APIFY_ACTOR);
    expect(JSON.parse(String(apify.mock.calls[0][1]?.body)).maxReviews).toBe(MAX_REVIEWS);
  });

  it("[ai] RT04-I11 integration: new profiles per IP and new restaurants per profile are limited", async () => {
    const app = createApp({ ...authDeps, db, limits: limits({ profileCreatesPerIpPerHour: 1, restaurantCreatesPerHour: 1 }) });
    const create = (ip: string) => app.request("/profiles", { method: "POST", headers: { ...JSON_HEADERS, "cf-connecting-ip": ip }, body: "{}" });
    expect((await create("203.0.113.1")).status).toBe(201);
    expect((await create("203.0.113.1")).status).toBe(429);
    expect((await create("203.0.113.2")).status).toBe(201);
    const add = async () => app.request("/restaurants", { method: "POST", headers: await asProfile(diner, JSON_HEADERS), body: JSON.stringify({ name: "A", address: "B" }) });
    expect((await add()).status).toBe(201);
    expect((await add()).status).toBe(429);
    // Admins load restaurants in bulk.
    expect((await app.request("/restaurants", { method: "POST", headers: asAdmin(JSON_HEADERS), body: JSON.stringify({ name: "C", address: "D" }) })).status).toBe(201);
  });

  it("[ai] RT04-I12 integration: a normal diner import still works within the limits", async () => {
    const html = (await import("node:fs")).readFileSync(import.meta.dirname + "/fixtures/menu-easy.html", "utf8");
    const llm = mockLlm([easyMenu]);
    const app = createApp({ ...authDeps, db, llm, blobs: memoryBlobs(), fetch: fakeFetch({ "https://t.example/menu": { body: html, contentType: "text/html" } }) });
    expect((await importUrl(app, "https://t.example/menu")).status).toBe(201);
    expect(await peek(db, "model:day", windows.DAY)).toBe(1);
  });
});

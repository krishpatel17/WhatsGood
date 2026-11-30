// Red-team finding 8: bad request input and non-web Maps links.
import { describe, expect, it, vi } from "vitest";
import { createApp } from "../src/app";
import { fetchReviews } from "../src/reviews/collect";
import { createRestaurant } from "../src/restaurants/repo";
import { ManifestEntrySchema } from "../src/validation/benchmark-set";
import { isHttpUrl } from "../src/http/url";
import { memoryBlobs } from "./helpers/blobs";
import { testDb } from "./helpers/db";
import { mockLlm } from "./helpers/llm";
import { asAdmin, authDeps } from "./helpers/auth";

const NON_WEB = ["javascript:alert(document.cookie)", "JaVaScRiPt:alert(1)", "data:text/html,<script>alert(1)</script>", "file:///etc/passwd", "intent://maps#Intent;end", "comgooglemaps://?q=pho", "maps:?q=pho", "ftp://maps.example/", "//maps.google.com/x", "maps.google.com/?q=pho", "not a url"];
const json = (body: unknown) => ({ method: "POST", headers: asAdmin({ "content-type": "application/json" }), body: typeof body === "string" ? body : JSON.stringify(body) });
const errorOf = async (res: Response) => ((await res.json()) as { error: string }).error;

describe("RT-08 only web links are stored", () => {
  it.each(NON_WEB)("[ai] isHttpUrl refuses %s", (url) => expect(isHttpUrl(url)).toBe(false));

  it.each(["https://maps.google.com/?q=pho", "http://maps.app.goo.gl/abc", "HTTPS://www.google.com/maps/place/Pho"])("[ai] isHttpUrl accepts %s", (url) =>
    expect(isHttpUrl(url)).toBe(true));

  it("[ai] POST /restaurants rejects every non-web mapsUrl with a 400 naming the field, and stores nothing", async () => {
    const db = testDb();
    const app = createApp({ ...authDeps, db });
    for (const mapsUrl of NON_WEB) {
      const res = await app.request("/restaurants", json({ name: "Pho 79", address: "1 Main", mapsUrl }));
      expect(res.status, mapsUrl).toBe(400);
      expect(await errorOf(res)).toMatch(/mapsUrl: must be an http:\/\/ or https:\/\/ link/);
    }
    expect((await db.prepare("SELECT COUNT(*) AS n FROM restaurants").first<{ n: number }>())!.n).toBe(0);
    const ok = await app.request("/restaurants", json({ name: "Pho 79", address: "1 Main", mapsUrl: "https://maps.google.com/?q=pho" }));
    expect(ok.status).toBe(201);
  });

  it("[ai] the repository refuses a non-web mapsUrl from scripts too, and review collection refuses one already stored", async () => {
    const db = testDb();
    await expect(createRestaurant(db, { name: "A", address: "B", mapsUrl: "javascript:alert(1)" })).rejects.toThrow(/http/);
    await createRestaurant(db, { id: "r1", name: "A", address: "B" });
    await db.prepare("UPDATE restaurants SET maps_url = ? WHERE id = 'r1'").bind("file:///etc/passwd").run();
    const network = vi.fn();
    await expect(fetchReviews({ db, fetch: network, apifyToken: "t" }, "r1")).rejects.toThrow(/not an http\(s\) link/);
    expect(network).not.toHaveBeenCalled();
  });

  it("[ai] the benchmark manifest rejects a non-web maps_url", () => {
    const entry = { id: "a", survey_id: "s", name: "n", tier: "easy", source_type: "html", menu_url: "", review_source: "google", maps_url: "https://maps.google.com/?q=a" };
    expect(ManifestEntrySchema.safeParse(entry).success).toBe(true);
    expect(ManifestEntrySchema.safeParse({ ...entry, maps_url: "javascript:alert(1)" }).success).toBe(false);
  });
});

describe("RT-08 request bodies are validated with clear 4xx answers", () => {
  const setup = async () => {
    const db = testDb();
    await createRestaurant(db, { id: "r1", name: "Food", address: "Main" });
    const llm = mockLlm([]);
    const network = vi.fn();
    return { db, llm, network, app: createApp({ ...authDeps, db, llm, blobs: memoryBlobs(), fetch: network }) };
  };

  it.each([
    ["a null body", "null", /profileId/],
    ["an empty object", {}, /profileId: is required/],
    ["a null profileId", { profileId: null }, /profileId: must be a text id/],
    ["a numeric profileId", { profileId: 42 }, /profileId: must be a text id/],
    ["an object profileId", { profileId: { $ne: "" } }, /profileId: must be a text id/],
    ["a blank profileId", { profileId: "   " }, /profileId: is required/],
    ["an over-long profileId", { profileId: "p".repeat(65) }, /profileId: is too long/],
    ["an array body", "[1,2]", /profileId/],
    ["malformed JSON", "{profileId:", /profileId/],
  ])("[ai] POST /restaurants/:id/recommend with %s is a 400 that never reaches the model", async (_name, body, message) => {
    const { app, llm } = await setup();
    const res = await app.request("/restaurants/r1/recommend", json(body));
    expect(res.status).toBe(400);
    expect(await errorOf(res)).toMatch(message);
    expect(llm.calls).toHaveLength(0);
  });

  it.each([
    ["a null body", "null", 400, /url/],
    ["a missing url", {}, 400, /url: is required/],
    ["a null url", { url: null }, 400, /url: must be a text URL/],
    ["a numeric url", { url: 7 }, 400, /url: must be a text URL/],
    ["a javascript: url", { url: "javascript:alert(1)" }, 400, /http:\/\/ or https:\/\//],
    ["a file: url", { url: "file:///etc/passwd" }, 400, /http:\/\/ or https:\/\//],
    ["an over-long url", { url: `https://menu.example/${"a".repeat(2048)}` }, 400, /at most 2048/],
    ["a loopback url", { url: "http://127.0.0.1/menu" }, 400, /public website hostname/],
    ["a url with credentials", { url: "https://u:p@menu.example/" }, 400, /no credentials/],
  ])("[ai] POST /restaurants/:id/menu with %s answers %i before any fetch or model call", async (_name, body, status, message) => {
    const { app, llm, network } = await setup();
    const res = await app.request("/restaurants/r1/menu", json(body));
    expect(res.status).toBe(status);
    expect(await errorOf(res)).toMatch(message);
    expect(network).not.toHaveBeenCalled();
    expect(llm.calls).toHaveLength(0);
  });

  it("[ai] menu source download failures map to 413/415/502 instead of a 500", async () => {
    const cases: [Response, number, RegExp][] = [
      [new Response("{}", { headers: { "content-type": "application/json" } }), 415, /content-type/i],
      [new Response(null, { headers: { "content-type": "text/html", "content-length": String(11 * 1024 * 1024) } }), 413, /too large/],
      [new Response("gone", { status: 404 }), 502, /HTTP 404/],
    ];
    for (const [response, status, message] of cases) {
      const db = testDb();
      await createRestaurant(db, { id: "r1", name: "Food", address: "Main" });
      const llm = mockLlm([]);
      const app = createApp({ ...authDeps, db, llm, blobs: memoryBlobs(), fetch: vi.fn().mockResolvedValue(response) });
      const res = await app.request("/restaurants/r1/menu", json({ url: "https://menu.example/" }));
      expect(res.status).toBe(status);
      expect(await errorOf(res)).toMatch(message);
      expect(llm.calls).toHaveLength(0);
    }
  });

  it.each([
    ["a null body", "null"],
    ["a missing name", { address: "Main" }],
    ["a numeric name", { name: 5, address: "Main" }],
    ["a null address", { name: "Food", address: null }],
    ["a blank name", { name: "  ", address: "Main" }],
  ])("[ai] POST /restaurants with %s is a 400 with a readable error string", async (_name, body) => {
    const res = await createApp({ ...authDeps, db: testDb() }).request("/restaurants", json(body));
    expect(res.status).toBe(400);
    const parsed = (await res.json()) as { error: unknown; issues: unknown[] };
    expect(typeof parsed.error).toBe("string");
    expect(parsed.issues.length).toBeGreaterThan(0);
  });
});

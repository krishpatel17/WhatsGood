import { beforeEach, describe, expect, it } from "vitest";
import { createApp } from "../src/app";
import { createProfile } from "../src/profile/repo";
import { ProfileSchema } from "../src/profile/schema";
import { edgeLimit, type EdgeLimiter } from "../src/limits/limits";
import { asProfile, authDeps } from "./helpers/auth";
import { testDb } from "./helpers/db";
import { mockLlm } from "./helpers/llm";
import { seedRestaurant } from "./helpers/seed";

/** A stand-in for Cloudflare's in-memory limiter: allows `max` hits per key, remembers every key it saw. */
function fakeLimiter(max: number): EdgeLimiter & { keys: string[] } {
  const counts = new Map<string, number>();
  const keys: string[] = [];
  return {
    keys,
    async limit({ key }) {
      keys.push(key);
      const n = (counts.get(key) ?? 0) + 1;
      counts.set(key, n);
      return { success: n <= max };
    },
  };
}
const JSON_HEADERS = { "content-type": "application/json" };
const fromIp = (ip: string) => ({ ...JSON_HEADERS, "cf-connecting-ip": ip });
const counterRows = (db: ReturnType<typeof testDb>) => (db.raw.prepare("SELECT COUNT(*) AS n FROM usage_counters").get() as { n: number }).n;

describe("Edge limiter: per-IP limits checked before any D1 write", () => {
  it("[ai] unit: allows up to the limit, then rejects with 429; no binding means no limit", async () => {
    const limiter = fakeLimiter(1);
    await expect(edgeLimit(limiter, "k")).resolves.toBeUndefined();
    await expect(edgeLimit(limiter, "k")).rejects.toMatchObject({ status: 429 });
    await expect(edgeLimit(undefined, "k")).resolves.toBeUndefined();
  });

  it("[ai] integration: profile sign-up spam from one IP is turned away without writing D1 counters", async () => {
    const db = testDb();
    const signup = fakeLimiter(2);
    const app = createApp({ ...authDeps, db, edgeLimits: { signup } });
    const post = (ip: string) => app.request("/profiles", { method: "POST", headers: fromIp(ip), body: "{}" });
    expect((await post("203.0.113.7")).status).toBe(201);
    expect((await post("203.0.113.7")).status).toBe(201);
    const before = counterRows(db);
    const spam = await post("203.0.113.7");
    expect(spam.status).toBe(429);
    expect(counterRows(db)).toBe(before);
    // Another address is unaffected.
    expect((await post("198.51.100.9")).status).toBe(201);
    expect(signup.keys.every((k) => k.startsWith("profiles:ip:"))).toBe(true);
  });

  describe("paid routes (DeepSeek picks)", () => {
    let db: ReturnType<typeof testDb>;
    let profileId: string;
    beforeEach(async () => {
      db = testDb();
      await seedRestaurant(db);
      profileId = await createProfile(db, ProfileSchema.parse({}));
    });

    it("[ai] integration: over the per-IP limit, picks get 429 before the model is called or a D1 counter is written", async () => {
      const paid = fakeLimiter(0);
      const llm = mockLlm([]); // any model call would throw "unexpected call"
      const app = createApp({ ...authDeps, db, llm, edgeLimits: { paid } });
      const before = counterRows(db);
      const res = await app.request("/restaurants/r1/recommend", {
        method: "POST",
        headers: { ...fromIp("203.0.113.7"), ...(await asProfile(profileId)) },
        body: JSON.stringify({ profileId }),
      });
      expect(res.status).toBe(429);
      expect(llm.calls).toHaveLength(0);
      expect(counterRows(db)).toBe(before);
      expect(paid.keys).toEqual(["paid:ip:203.0.113.7"]);
    });
  });
});

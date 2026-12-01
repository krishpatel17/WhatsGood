import { beforeEach, describe, expect, it } from "vitest";
import { createApp } from "../src/app";
import { createProfile } from "../src/profile/repo";
import { ProfileSchema } from "../src/profile/schema";
import { buildPrompt, loadContext } from "../src/recommend/context";
import { fallbackRanking } from "../src/recommend/generate";
import { validatePicks } from "../src/recommend/validate";
import { asProfile, authDeps } from "./helpers/auth";
import { testDb } from "./helpers/db";
import { mockLlm } from "./helpers/llm";
import { seedRestaurant } from "./helpers/seed";

type Seed = Awaited<ReturnType<typeof seedRestaurant>>;

/** Positive mentions for every dish at r1, so a full top 3 is possible on each round. */
function seedMentions(db: ReturnType<typeof testDb>, seed: Seed, names: string[]) {
  const insert = db.raw.prepare("INSERT INTO mentions (id, restaurant_id, review_id, dish_id, mention, sentiment, quote, score) VALUES (?, 'r1', ?, ?, 'x', ?, ?, 1)");
  names.forEach((name, i) => {
    for (const [j, review] of ["google:1", "google:2", "google:3"].entries()) {
      insert.run(`m${i}-${j}`, seed.reviewId(review), seed.dishId(name), 0.9 - i * 0.1, `${name} was great ${j}`);
    }
  });
}

describe("Reroll: three different picks", () => {
  let db: ReturnType<typeof testDb>;
  let seed: Seed;
  let profileId: string;
  let names: string[];
  beforeEach(async () => {
    db = testDb();
    seed = await seedRestaurant(db);
    names = (db.raw.prepare("SELECT name FROM dishes WHERE restaurant_id = 'r1' ORDER BY name").all() as { name: string }[]).map((r) => r.name);
    seedMentions(db, seed, names);
    profileId = await createProfile(db, ProfileSchema.parse({}));
  });

  it("[ai] excluded dishes are not offered to the model and not in the fallback ranking", async () => {
    const first = fallbackRanking(await loadContext(db, "r1", ProfileSchema.parse({})));
    const shown = first.map((p) => p.dishId);
    expect(shown).toHaveLength(3);

    const ctx = await loadContext(db, "r1", ProfileSchema.parse({}), shown);
    const prompt = (buildPrompt(ctx)[0] as { text: string }).text;
    for (const p of first) expect(prompt).not.toContain(`- ${p.name} (`);
    const second = fallbackRanking(ctx);
    expect(second.length).toBeGreaterThan(0);
    for (const p of second) expect(shown).not.toContain(p.dishId);
  });

  it("[ai] a model pick of an already-shown dish fails validation, so it is regenerated", async () => {
    const shownName = names[0];
    const ctx = await loadContext(db, "r1", ProfileSchema.parse({}), [seed.dishId(shownName)]);
    const { errors } = validatePicks({ picks: [{ dish: shownName, reason: "r", quotes: [`${shownName} was great 0`], mention_count: 3 }] }, ctx);
    expect(errors.join("\n")).toContain("already shown");
  });

  it("[ai] skipping one listing of a dish listed twice skips its twin too", async () => {
    const id = seed.dishId(names[0]);
    db.raw
      .prepare("INSERT INTO dishes (id, menu_id, restaurant_id, name, section, price, description, tags) SELECT 'lunch-twin', menu_id, restaurant_id, name, 'Lunch', price, description, tags FROM dishes WHERE id = ?")
      .run(id);
    const ctx = await loadContext(db, "r1", ProfileSchema.parse({}), [id]);
    expect(ctx.plan.candidates).not.toContain("lunch-twin");
    expect(ctx.exclude?.has("lunch-twin")).toBe(true);
  });

  it("[ai] once every fitting dish has been shown, nothing is picked and the diner is told to start over", async () => {
    const all = (db.raw.prepare("SELECT id FROM dishes WHERE restaurant_id = 'r1'").all() as { id: string }[]).map((r) => r.id);
    const ctx = await loadContext(db, "r1", ProfileSchema.parse({}), all);
    expect(ctx.plan.maxPicks).toBe(0);
    expect(ctx.plan.explanation).toContain("seen every dish");
    expect(fallbackRanking(ctx)).toEqual([]);
  });

  it("[ai] POST /recommend with exclude returns different dishes; GET /fallback takes ?exclude=", async () => {
    const shown = [seed.dishId(names[0]), seed.dishId(names[1])];
    const app = createApp({ ...authDeps, db, llm: mockLlm([{ raw: "not json" }, { raw: "not json" }, { raw: "not json" }]) });
    const headers = await asProfile(profileId, { "content-type": "application/json" });

    const res = await app.request("/restaurants/r1/recommend", { method: "POST", headers, body: JSON.stringify({ profileId, exclude: shown }) });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { picks: { dishId: string }[] };
    expect(body.picks.length).toBeGreaterThan(0);
    for (const p of body.picks) expect(shown).not.toContain(p.dishId);

    const fb = await app.request(`/restaurants/r1/fallback?exclude=${shown.join(",")}`, { headers });
    expect(fb.status).toBe(200);
    for (const p of ((await fb.json()) as { picks: { dishId: string }[] }).picks) expect(shown).not.toContain(p.dishId);
  });

  it("[ai] exclude is validated: too many IDs are rejected", async () => {
    const app = createApp({ ...authDeps, db, llm: mockLlm([]) });
    const headers = await asProfile(profileId, { "content-type": "application/json" });
    const res = await app.request("/restaurants/r1/recommend", { method: "POST", headers, body: JSON.stringify({ profileId, exclude: Array.from({ length: 201 }, (_, i) => `d${i}`) }) });
    expect(res.status).toBe(400);
  });
});

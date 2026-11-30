// Loads one benchmark case into a fresh in-memory database, the same tables the live app reads.
import { newId } from "../db";
import { storeMenu } from "../menu/import";
import { createRestaurant } from "../restaurants/repo";
import { saveReviews } from "../reviews/collect";
import { localDb } from "../validation/localdb";
import type { BenchCase } from "./cases";

export const RESTAURANT_ID = "bench";

/** A mention row as US-07 stores it, keyed by the case's review id and dish name. */
export type MentionRow = { reviewId: string; dish: string | null; mention: string; sentiment: number; quote: string; score: number };

export type Seeded = {
  db: ReturnType<typeof localDb>;
  /** Case review id to database review id. */
  reviewIds: Map<string, string>;
  /** Dish name to database id (first listing when a name appears twice). */
  dishIds: Map<string, string>;
};

/** Hand-labelled mentions, used unless the run extracts them with the model. */
export function goldMentions(c: BenchCase): MentionRow[] {
  return c.reviews.flatMap((r) => r.mentions.map((m) => ({ reviewId: r.id, dish: m.dish, mention: m.dish, sentiment: m.sentiment, quote: m.quote, score: 1 })));
}

/** Restaurant, menu and reviews; mentions too when given (null leaves the table empty for extraction). */
export async function seedCase(c: BenchCase, mentions: MentionRow[] | null): Promise<Seeded> {
  const db = localDb();
  await createRestaurant(db, { id: RESTAURANT_ID, name: c.restaurant.name, address: "Charlottesville, VA", area: c.restaurant.area ?? undefined });
  await storeMenu(db, { restaurantId: RESTAURANT_ID, sourceUrl: null, sourceType: "html", snapshotKey: `bench/${c.id}`, status: "active", attempts: 1, dishes: c.menu });
  await saveReviews(db, RESTAURANT_ID, c.reviews.map((r) => ({ source_id: r.id, source: "google", rating: r.rating, date: r.date, text: r.text })));

  const reviewIds = new Map(
    db.raw.prepare("SELECT source_id, id FROM reviews WHERE restaurant_id = ?").all(RESTAURANT_ID).map((r) => [String(r.source_id), String(r.id)] as const),
  );
  const dishIds = new Map<string, string>();
  for (const r of db.raw.prepare("SELECT id, name FROM dishes WHERE restaurant_id = ? ORDER BY rowid").all(RESTAURANT_ID)) {
    if (!dishIds.has(String(r.name))) dishIds.set(String(r.name), String(r.id));
  }

  const insert = db.raw.prepare("INSERT INTO mentions (id, restaurant_id, review_id, dish_id, mention, sentiment, quote, score) VALUES (?, ?, ?, ?, ?, ?, ?, ?)");
  for (const m of mentions ?? []) {
    const reviewId = reviewIds.get(m.reviewId);
    if (!reviewId) throw new Error(`case ${c.id}: mention for unknown review ${m.reviewId}`);
    insert.run(newId(), RESTAURANT_ID, reviewId, m.dish === null ? null : dishIds.get(m.dish) ?? null, m.mention, m.sentiment, m.quote, m.score);
  }
  return { db, reviewIds, dishIds };
}

/** The mentions currently stored, in case terms, so model-extracted evidence can be scored and reused. */
export function storedMentions(s: Seeded): MentionRow[] {
  const reviewBack = new Map([...s.reviewIds].map(([k, v]) => [v, k]));
  const dishBack = new Map([...s.dishIds].map(([k, v]) => [v, k]));
  const rows = s.db.raw
    .prepare("SELECT d.name AS dish_name, m.review_id, m.dish_id, m.mention, m.sentiment, m.quote, m.score FROM mentions m LEFT JOIN dishes d ON d.id = m.dish_id WHERE m.restaurant_id = ?")
    .all(RESTAURANT_ID);
  return rows.map((r) => ({
    reviewId: reviewBack.get(String(r.review_id))!,
    // A second listing of the same name maps back to the name, which is all a case knows.
    dish: r.dish_id === null ? null : String(r.dish_name ?? dishBack.get(String(r.dish_id))),
    mention: String(r.mention),
    sentiment: Number(r.sentiment),
    quote: String(r.quote),
    score: Number(r.score),
  }));
}

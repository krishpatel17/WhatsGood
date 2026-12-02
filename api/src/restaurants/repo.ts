import { type Db, newId, nowIso } from "../db";
import type { RestaurantRow } from "./search";
import { isHttpUrl } from "../http/url";

export type NewRestaurant = { id?: string; name: string; address: string; area?: string; mapsUrl?: string; createdBy?: string | null };

export async function createRestaurant(db: Db, r: NewRestaurant): Promise<string> {
  // Every write path (API, seed scripts, coverage runs) goes through here: only web links are stored.
  if (r.mapsUrl && !isHttpUrl(r.mapsUrl)) throw new Error("mapsUrl must be an http:// or https:// link");
  const id = r.id ?? newId();
  await db
    .prepare("INSERT INTO restaurants (id, name, address, area, maps_url, created_at, created_by) VALUES (?, ?, ?, ?, ?, ?, ?)")
    .bind(id, r.name, r.address, r.area ?? null, r.mapsUrl ?? null, nowIso(), r.createdBy ?? null)
    .run();
  return id;
}

const WITH_FLAGS = `
  SELECT r.id, r.name, r.address, r.review_count, r.reviews_fetched_at,
    EXISTS (SELECT 1 FROM menus m WHERE m.restaurant_id = r.id AND m.status = 'active') AS has_menu,
    r.review_count > 0 AS has_reviews
  FROM restaurants r`;

type FlagRow = Omit<RestaurantRow, "has_menu" | "has_reviews"> & {
  has_menu: number;
  has_reviews: number;
  review_count: number;
  reviews_fetched_at: string | null;
};

const toRow = (r: FlagRow) => ({ ...r, has_menu: !!r.has_menu, has_reviews: !!r.has_reviews });

export async function listRestaurants(db: Db) {
  const { results } = await db.prepare(WITH_FLAGS).all<FlagRow>();
  return results.map(toRow);
}

export async function getRestaurant(db: Db, id: string) {
  const row = await db.prepare(`${WITH_FLAGS} WHERE r.id = ?`).bind(id).first<FlagRow>();
  return row ? toRow(row) : null;
}

export async function setReviewStats(db: Db, id: string, count: number, fetchedAt = nowIso()): Promise<void> {
  await db.prepare("UPDATE restaurants SET review_count = ?, reviews_fetched_at = ? WHERE id = ?").bind(count, fetchedAt, id).run();
}

/** The profile that added a restaurant, or null for seeded and admin-added ones. */
export async function restaurantOwner(db: Db, id: string): Promise<string | null> {
  const row = await db.prepare("SELECT created_by FROM restaurants WHERE id = ?").bind(id).first<{ created_by: string | null }>();
  return row?.created_by ?? null;
}

/** Keeps a restaurant out of the public list and search until an admin approves it. */
export async function unlistRestaurant(db: Db, id: string): Promise<void> {
  await db.prepare("INSERT OR IGNORE INTO unlisted_restaurants (restaurant_id, created_at) VALUES (?, ?)").bind(id, nowIso()).run();
}

export async function unlistedRestaurantIds(db: Db): Promise<Set<string>> {
  const { results } = await db.prepare("SELECT restaurant_id FROM unlisted_restaurants").all<{ restaurant_id: string }>();
  return new Set(results.map((r) => r.restaurant_id));
}

/** Restaurants waiting for review, oldest first, with what an admin needs to judge them. */
export async function pendingRestaurants(db: Db) {
  const { results } = await db
    .prepare(
      `SELECT r.id, r.name, r.address, r.created_by, u.created_at AS added_at,
         (SELECT COUNT(*) FROM dishes d JOIN menus m ON m.id = d.menu_id WHERE m.restaurant_id = r.id AND m.status = 'active') AS dish_count,
         (SELECT m.source_type FROM menus m WHERE m.restaurant_id = r.id AND m.status = 'active' ORDER BY m.created_at DESC LIMIT 1) AS source_type,
         (SELECT m.source_url FROM menus m WHERE m.restaurant_id = r.id AND m.status = 'active' ORDER BY m.created_at DESC LIMIT 1) AS source_url
       FROM unlisted_restaurants u JOIN restaurants r ON r.id = u.restaurant_id
       ORDER BY u.created_at`,
    )
    .all<{ id: string; name: string; address: string; created_by: string | null; added_at: string; dish_count: number; source_type: string | null; source_url: string | null }>();
  return results;
}

/** Lists an unlisted restaurant. False when it was not waiting for review. */
export async function approveRestaurant(db: Db, id: string): Promise<boolean> {
  const waiting = await db.prepare("SELECT 1 AS ok FROM unlisted_restaurants WHERE restaurant_id = ?").bind(id).first();
  if (!waiting) return false;
  await db.prepare("DELETE FROM unlisted_restaurants WHERE restaurant_id = ?").bind(id).run();
  return true;
}

/**
 * Removes a restaurant and everything stored under it, children first (D1 enforces foreign keys). Used when a new
 * restaurant's first menu fails (so a failed scan leaves nothing behind) and when an admin rejects an unlisted one.
 */
export async function deleteRestaurant(db: Db, id: string): Promise<void> {
  const where = "WHERE restaurant_id = ?";
  await db.batch([
    db.prepare(`DELETE FROM ratings ${where}`).bind(id),
    db.prepare(`DELETE FROM recommendations ${where}`).bind(id),
    db.prepare(`DELETE FROM mentions ${where}`).bind(id),
    db.prepare(`DELETE FROM reviews ${where}`).bind(id),
    db.prepare(`DELETE FROM dishes ${where}`).bind(id),
    db.prepare(`DELETE FROM menus ${where}`).bind(id),
    db.prepare(`DELETE FROM menu_import_attempts ${where}`).bind(id),
    db.prepare(`DELETE FROM unlisted_restaurants ${where}`).bind(id),
    db.prepare("DELETE FROM restaurants WHERE id = ?").bind(id),
  ]);
}

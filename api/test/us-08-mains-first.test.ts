import { describe, expect, it } from "vitest";
import { courseOf, mealPool } from "../src/recommend/courses";

const d = (name: string, section: string) => ({ name, section });

describe("US-08 Picks are meals: mains first", () => {
  it("[ai] MAIN-01 Kanak (live case): breads, sides, drinks and kids' plates are extras, shared plates are starters, curries are mains", () => {
    expect(courseOf(d("Garlic Naan", "Breads"))).toBe("extra");
    expect(courseOf(d("Vegetable Samosa", "Shared Plates"))).toBe("starter");
    expect(courseOf(d("Mango Lassi Togo", "Beverages"))).toBe("extra");
    expect(courseOf(d("Mango Chutney 8 oz", "Sides"))).toBe("extra");
    expect(courseOf(d("Kids Fried Chicken Dinner", "Kids Menu"))).toBe("extra");
    expect(courseOf(d("Lamb Rogan Josh [GF]", "Meat Dishes"))).toBe("main");
    expect(courseOf(d("Biryani Lunch", "Lunch Classics"))).toBe("main"); // "classics" is not "lassi"
    expect(courseOf(d("Chana Masala [V] [GF]", "Vegetarian"))).toBe("main");
  });

  it("[ai] MAIN-02 sections that look like extras but hold meals stay mains", () => {
    expect(courseOf(d("Panang Curry", "Red Curry"))).toBe("main");
    expect(courseOf(d("Za'atar Manousheh", "Manousheh (Flat Bread)"))).toBe("main");
    expect(courseOf(d("Pho Ga (Chicken)", "Pho Noodles Soup"))).toBe("main");
    expect(courseOf(d("Grilled Salmon Salad", "Salads"))).toBe("main");
    expect(courseOf(d("Xiao Long Bao", "Dim Sum"))).toBe("main");
    expect(courseOf(d("Power Wrap", "The Healthier Side"))).toBe("main");
    expect(courseOf(d("Caesar Salad", "Salads"))).toBe("starter");
    expect(courseOf(d("Miso Soup", "Soups"))).toBe("starter");
  });

  it("[ai] MAIN-03 in a generic section the name decides, without catching mains named after a sauce or drink", () => {
    expect(courseOf(d("French Fries", "Featured Items"))).toBe("extra");
    expect(courseOf(d("Chocolate Cake", "Our Menu"))).toBe("extra");
    expect(courseOf(d("Diet Coke", "Featured Items"))).toBe("extra");
    expect(courseOf(d("Edamame", "Featured Items"))).toBe("starter");
    expect(courseOf(d("Chicken with Garlic Sauce", "Chicken"))).toBe("main");
    expect(courseOf(d("Beer-Battered Fish Tacos", "Featured Items"))).toBe("main");
    expect(courseOf(d("Crab Cakes", "Featured Items"))).toBe("main");
    expect(courseOf(d("Steak & Fries", "Featured Items"))).toBe("main");
  });

  it("[ai] MAIN-04 the pool is mains when 3+ fit, widening to starters, then to everything, only when needed", () => {
    const kanak = [d("Garlic Naan", "Breads"), d("Vegetable Samosa", "Shared Plates"), d("Butter Chicken", "Classics Dinner"), d("Lamb Vindaloo", "Meat Dishes"), d("Chana Masala", "Vegetarian"), d("Mango Lassi", "Beverages")];
    expect(mealPool(kanak, 3)).toEqual({ pool: [kanak[2], kanak[3], kanak[4]], widened: false });
    const tapas = [d("Patatas Bravas", "Tapas"), d("Gambas al Ajillo", "Tapas"), d("Paella", "Mains"), d("Flan", "Desserts")];
    expect(mealPool(tapas, 3)).toEqual({ pool: [tapas[0], tapas[1], tapas[2]], widened: true });
    const bakery = [d("Croissant", "Pastries"), d("Brownie", "Desserts"), d("Latte", "Coffee")];
    expect(mealPool(bakery, 3)).toEqual({ pool: bakery, widened: true });
  });
});

import { storeMenu } from "../src/menu/import";
import { loadContext } from "../src/recommend/context";
import { validatePicks } from "../src/recommend/validate";
import { createRestaurant } from "../src/restaurants/repo";
import { saveReviews } from "../src/reviews/collect";
import { ProfileSchema } from "../src/profile/schema";
import { testDb } from "./helpers/db";

describe("US-08 Mains first in a recommendation", () => {
  it("[ai] MAIN-05 praised naan and samosas are not offered while mains fit, and a naan pick is refused", async () => {
    const db = testDb();
    await createRestaurant(db, { id: "k", name: "Kanak Test", address: "1 Main" });
    const dish = (name: string, section: string) => ({ name, section, price: 12, description: `${name}, house style`, tags: [] });
    await storeMenu(db, { restaurantId: "k", sourceUrl: null, sourceType: "html", snapshotKey: "s", status: "active", attempts: 1, dishes: [
      dish("Garlic Naan", "Breads"), dish("Vegetable Samosa", "Shared Plates"), dish("Butter Chicken", "Classics Dinner"),
      dish("Lamb Rogan Josh", "Meat Dishes"), dish("Chana Masala", "Vegetarian"), dish("Mango Lassi", "Beverages"),
    ] });
    await saveReviews(db, "k", [1, 2, 3, 4].map((i) => ({ source_id: `g${i}`, source: "google", rating: 5, date: "2026-11-01", text: "The garlic naan and vegetable samosa are amazing." })));
    const reviews = db.raw.prepare("SELECT id FROM reviews").all() as { id: string }[];
    const ids = Object.fromEntries((db.raw.prepare("SELECT id, name FROM dishes").all() as { id: string; name: string }[]).map((r) => [r.name, r.id]));
    const insert = db.raw.prepare("INSERT INTO mentions (id, restaurant_id, review_id, dish_id, mention, sentiment, quote, score) VALUES (?, 'k', ?, ?, ?, 0.9, 'The garlic naan and vegetable samosa are amazing.', 0.9)");
    reviews.forEach((r, i) => { insert.run(`n${i}`, r.id, ids["Garlic Naan"], "garlic naan"); insert.run(`s${i}`, r.id, ids["Vegetable Samosa"], "samosa"); });

    const ctx = await loadContext(db, "k", ProfileSchema.parse({}));
    const offered = ctx.allowed.filter((d) => ctx.plan.candidates.includes(d.id)).map((d) => d.name);
    expect(offered).toEqual(["Butter Chicken", "Lamb Rogan Josh", "Chana Masala"]);
    const naan = validatePicks({ picks: [{ dish: "Garlic Naan", reason: "Fluffy and garlicky.", quotes: [], mention_count: 4 }] }, ctx);
    expect(naan.errors).toContain('item[0] "Garlic Naan" was not offered; pick a dish from MENU');
  });
});

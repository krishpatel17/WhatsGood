import { beforeEach, describe, expect, it } from "vitest";
import { filterForProfile, strictDiets, undescribedMenu } from "../src/guardrails/restrictions";
import { storeMenu } from "../src/menu/import";
import { ProfileSchema, type Profile } from "../src/profile/schema";
import { createProfile } from "../src/profile/repo";
import { loadContext } from "../src/recommend/context";
import { validatePicks } from "../src/recommend/validate";
import type { MenuDish } from "../src/recommend/types";
import { createRestaurant } from "../src/restaurants/repo";
import { createApp } from "../src/app";
import { asProfile, authDeps } from "./helpers/auth";
import { testDb } from "./helpers/db";
import { mockLlm } from "./helpers/llm";

// Modelled on the live los toltecos menu (2026-12-02): 120 dishes, no descriptions, many untagged.
const names: [string, string][] = [
  ["Taco Salad", "Salads & More"],
  ["Mole Ranchero", "Main Course"],
  ["Toltecos Sampler", "Appetizers"],
  ["Garden Fajitas", "Vegetarian - Vegetariano"],
  ["Spinach Enchiladas", "Enchiladas"],
  ["Cheese Dip (Queso Dip)", "Appetizers"],
  ["Plantains", "Sides"],
  ["Camarones a la Diabla", "Mariscos"],
  ["Chile Relleno", "Vegetarian - Vegetariano"],
  ["Burrito Supreme", "Burritos"],
];
const dish = ([name, section]: [string, string], description: string | null = null): MenuDish => ({
  id: name.toLowerCase().replace(/\W+/g, "-"),
  name,
  section,
  price: 12,
  description,
  tags: [],
});
const undescribed = names.map((n) => dish(n));
const describedMenu = names.map((n) => dish(n, "House recipe served with rice and beans."));
const profile = (p: Partial<Profile>) => ProfileSchema.parse(p);
const allowedNames = (menu: MenuDish[], p: Profile) => filterForProfile(menu, p).allowed.map((d) => d.name);

describe("US-10 Meat-free diets on menus without descriptions", () => {
  it("[ai] DIET-U01 a menu is undescribed when under 20% of dishes say what is in them", () => {
    expect(undescribedMenu(undescribed)).toBe(true);
    expect(undescribedMenu(describedMenu)).toBe(false);
    expect(undescribedMenu([...describedMenu.slice(0, 2), ...undescribed.slice(2)])).toBe(false);
    expect(undescribedMenu([...describedMenu.slice(0, 1), ...undescribed.slice(1)])).toBe(true);
    expect(undescribedMenu([])).toBe(false);
  });

  it("[ai] DIET-U02 vegetarians only get dishes the menu marks as plant-based", () => {
    const veg = profile({ diets: ["vegetarian"] });
    expect(strictDiets(undescribed, veg)).toEqual(["vegetarian"]);
    expect(allowedNames(undescribed, veg)).toEqual(["Garden Fajitas", "Spinach Enchiladas", "Cheese Dip (Queso Dip)", "Plantains", "Chile Relleno"]);
  });

  it("[ai] DIET-U03 vegans also lose dishes that state dairy; pescatarians keep named seafood", () => {
    // "Chile Relleno" sits in a Vegetarian section: vegetarian isn't vegan (it is usually cheese-stuffed).
    expect(allowedNames(undescribed, profile({ diets: ["vegan"] }))).toEqual(["Garden Fajitas", "Spinach Enchiladas", "Plantains"]);
    expect(allowedNames(undescribed, profile({ diets: ["pescatarian"] }))).toEqual([
      "Garden Fajitas", "Spinach Enchiladas", "Cheese Dip (Queso Dip)", "Plantains", "Camarones a la Diabla", "Chile Relleno",
    ]);
  });

  it("[ai] DIET-U04 described menus and other diets keep the usual filter", () => {
    expect(strictDiets(describedMenu, profile({ diets: ["vegetarian"] }))).toEqual([]);
    expect(allowedNames(describedMenu, profile({ diets: ["vegetarian"] }))).toContain("Taco Salad");
    expect(strictDiets(undescribed, profile({ diets: ["no_pork", "gluten_free"], allergies: ["peanut"] }))).toEqual([]);
    expect(allowedNames(undescribed, profile({ diets: ["no_pork"] }))).toContain("Mole Ranchero");
  });

  it("[ai] DIET-U08 real-menu traps from the live check: restaurant names, side lists, combos, mapo tofu, vegan sweets", () => {
    const menu = (rows: [string, string][]) => rows.map((n) => dish(n));
    const veg = profile({ diets: ["vegetarian"] });
    const vegan = profile({ diets: ["vegan"] });
    const eastGarden = menu([["East Garden Fried Rice", "Fried Rice"], ["East Garden Lo Mein", "Lo Mein"], ["Vegetable Lo Mein", "Lo Mein"], ["Mapo Tofu", "Bean Curd"], ["Vegetarian Mapo Tofu", "Bean Curd"]]);
    expect(allowedNames(eastGarden, veg)).toEqual(["Vegetable Lo Mein", "Vegetarian Mapo Tofu"]);
    const plates = menu([["TACO, RICE BEANS", "Kids"], ["ENCHILADA, RICE BEANS", "Kids"], ["Bean Burrito, Rice", "Burritos"], ["Pancake Flight Combo", "Breakfast"], ["Stuffed French Toast BreakFEAST", "Breakfast"], ["Create Your Own Vegetarian Combo", "Combos"], ["Happy Face Pancake", "Kids"], ["Seasonal Fresh Fruit", "Sides"]]);
    expect(allowedNames(plates, veg)).toEqual(["Bean Burrito, Rice", "Create Your Own Vegetarian Combo", "Happy Face Pancake", "Seasonal Fresh Fruit"]);
    expect(allowedNames(plates, vegan)).toEqual(["Bean Burrito, Rice", "Seasonal Fresh Fruit"]);
  });

  describe("recommendations", () => {
    let db: ReturnType<typeof testDb>;
    beforeEach(async () => {
      db = testDb();
      await createRestaurant(db, { id: "lt", name: "Los Test", address: "1 Main St" });
      await storeMenu(db, { restaurantId: "lt", sourceUrl: null, sourceType: "pdf", snapshotKey: "s", status: "active", attempts: 1, dishes: undescribed.map(({ id: _id, ...d }) => d) });
    });

    it("[ai] DIET-U05 the picks explain the short list, and a pick the rule removed is refused", async () => {
      const ctx = await loadContext(db, "lt", profile({ diets: ["vegetarian"] }));
      expect(ctx.plan.explanation).toMatch(/^This menu doesn’t describe its dishes, so for your vegetarian diet we only pick dishes it marks as plant-based\. Ask your server about the rest\./);
      expect(ctx.allowed.map((d) => d.name)).not.toContain("Taco Salad");
      const bad = validatePicks({ picks: [{ dish: "Taco Salad", reason: "A fresh, crunchy salad.", quotes: [], mention_count: 0 }] }, ctx);
      expect(bad.errors).toContain('item[0] "Taco Salad" doesn\'t fit the user\'s profile; pick a dish from MENU');
      const good = validatePicks({ picks: [{ dish: "Garden Fajitas", reason: "Sizzling peppers and onions.", quotes: [], mention_count: 0 }] }, ctx);
      expect(good.errors).toEqual([]);
    });

    it("[ai] DIET-U06 with nothing marked, there are no picks and the diner is told to ask", async () => {
      db.raw.exec("UPDATE dishes SET name = 'Plato ' || rowid, section = 'Main Course' WHERE restaurant_id = 'lt'");
      const ctx = await loadContext(db, "lt", profile({ diets: ["vegan"] }));
      expect(ctx.plan.maxPicks).toBe(0);
      expect(ctx.plan.explanation).toBe("This menu doesn’t describe its dishes and marks none as vegan, so we can’t pick for your diet here. Ask your server what fits.");
    });

    it("[ai] DIET-U07 integration: the live route returns only marked dishes with the note", async () => {
      const profileId = await createProfile(db, profile({ diets: ["vegetarian"] }));
      const llm = mockLlm([{ picks: [{ dish: "Garden Fajitas", reason: "Sizzling peppers and onions.", quotes: [], mention_count: 0 }] }]);
      const app = createApp({ ...authDeps, db, llm });
      const res = await app.request("/restaurants/lt/recommend", {
        method: "POST",
        headers: await asProfile(profileId, { "content-type": "application/json" }),
        body: JSON.stringify({ profileId }),
      });
      expect(res.status).toBe(200);
      const body = (await res.json()) as { picks: { name: string }[]; explanation: string };
      expect(body.picks.map((p) => p.name)).toEqual(["Garden Fajitas"]);
      expect(body.explanation).toMatch(/only pick dishes it marks as plant-based/);
      const prompt = JSON.stringify(llm.calls[0].messages);
      expect(prompt).not.toContain("Taco Salad");
      expect(prompt).toContain("Chile Relleno");
    });
  });
});

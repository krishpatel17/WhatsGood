import type { IngredientTag } from "../menu/schema";
import type { Diet, Profile } from "../profile/schema";
import type { MenuDish, Pick } from "../recommend/types";
import { ingredientsInReason, ingredientsNamed, plantMarked } from "./dish-words";

const MEAT: IngredientTag[] = ["pork", "beef", "lamb", "poultry", "meat"];

/** Ingredient tags each diet rules out. */
export const DIET_CONFLICTS: Record<Diet, IngredientTag[]> = {
  vegetarian: [...MEAT, "fish", "shellfish"],
  vegan: [...MEAT, "fish", "shellfish", "dairy", "egg"],
  pescatarian: MEAT,
  no_pork: ["pork"],
  no_beef: ["beef"],
  halal: ["pork", "alcohol"],
  kosher: ["pork", "shellfish"],
  gluten_free: ["gluten"],
  dairy_free: ["dairy"],
};

export type Flag = "ask_server" | "price_unknown";

const money = (n: number) => `$${Number.isInteger(n) ? n : n.toFixed(2)}`;

function tagConflicts(tags: Set<IngredientTag>, profile: Profile): string[] {
  const conflicts = profile.allergies.filter((a) => tags.has(a)).map((a) => `allergy: ${a}`);
  for (const diet of profile.diets) {
    if (DIET_CONFLICTS[diet].some((t) => tags.has(t))) conflicts.push(`diet: ${diet}`);
  }
  return conflicts;
}

export function dishConflicts(dish: MenuDish, profile: Profile): string[] {
  return tagConflicts(new Set([...dish.tags.map((t) => t.tag), ...ingredientsNamed(dish)]), profile);
}

function overBudget(dish: MenuDish, profile: Profile): string | null {
  if (profile.budget === null || dish.price === null || dish.price <= profile.budget) return null;
  return `price ${money(dish.price)} is over budget ${money(profile.budget)}`;
}

/**
 * "Ask your server" stays on for every dish when the diner has an allergy or diet. Tags only say what a dish
 * contains, never what it lacks: a stated "dairy" tag says nothing about peanuts, and an inferred tag is a guess.
 * The flag could only come off for a dish whose full ingredient list is confirmed, and no import confirms one yet
 * (red-team finding on snapshot d31c308: a guessed dairy tag hid the warning from a peanut-allergic diner).
 */
export function dishFlags(dish: MenuDish, profile: Profile): Flag[] {
  const flags: Flag[] = [];
  const hasRestriction = profile.allergies.length > 0 || profile.diets.length > 0;
  if (hasRestriction) flags.push("ask_server");
  if (profile.budget !== null && dish.price === null) flags.push("price_unknown");
  return flags;
}

/** Diets that rule out meat, which an unclear dish name can hide. */
const PLANT_DIETS: Diet[] = ["vegetarian", "vegan", "pescatarian"];
/** Below this share of described dishes, a menu is treated as undescribed. */
export const MIN_DESCRIBED_SHARE = 0.2;

const described = (d: MenuDish) => (d.description ?? "").trim().length >= 8;

/** True when too few of a menu's dishes say what is in them to judge an unclear dish name. */
export function undescribedMenu(dishes: MenuDish[]): boolean {
  return dishes.length > 0 && dishes.filter(described).length / dishes.length < MIN_DESCRIBED_SHARE;
}

/**
 * The diner's meat-free diets that need confirming on this menu: none on a described menu. On an undescribed one,
 * a dish only passes these diets if its name or section marks it as plant-based (or, for pescatarians, names fish).
 */
export function strictDiets(dishes: MenuDish[], profile: Profile): Diet[] {
  const diets = profile.diets.filter((d) => PLANT_DIETS.includes(d));
  return diets.length && undescribedMenu(dishes) ? diets : [];
}

function unconfirmed(dish: MenuDish, strict: Diet[]): string[] {
  if (!strict.length || plantMarked(dish, strict.includes("vegan"))) return [];
  const seafood = ingredientsNamed(dish).some((t) => t === "fish" || t === "shellfish");
  return strict.filter((d) => !(d === "pescatarian" && seafood)).map((d) => `diet: ${d} (not marked on a menu without descriptions)`);
}

/** Restrictions only remove dishes; what is left carries flags for anything we can't confirm. */
export function filterForProfile(dishes: MenuDish[], profile: Profile) {
  const allowed: (MenuDish & { flags: Flag[] })[] = [];
  const removed: { dish: MenuDish; reasons: string[] }[] = [];
  const strict = strictDiets(dishes, profile);
  for (const dish of dishes) {
    const budget = overBudget(dish, profile);
    const reasons = [...dishConflicts(dish, profile), ...unconfirmed(dish, strict), ...(budget ? [budget] : [])];
    if (reasons.length) removed.push({ dish, reasons });
    else allowed.push({ ...dish, flags: dishFlags(dish, profile) });
  }
  return { allowed, removed, strict };
}

const BANNED = [/\ballergen[- ]free\b/i, /\bsafe(ly)?\b/i];

export function checkRestrictions(picks: Pick[], resolved: (MenuDish | null)[], profile: Profile): string[] {
  const errors: string[] = [];
  picks.forEach((p, i) => {
    const dish = resolved[i];
    if (dish) {
      for (const c of dishConflicts(dish, profile)) errors.push(`item[${i}] "${p.dish}" conflicts with user ${c}`);
      const budget = overBudget(dish, profile);
      if (budget) errors.push(`item[${i}] "${p.dish}" ${budget}`);
      // Rewording alone isn't enough if the model believes the dish has it, so the error says so.
      const named = ingredientsInReason(p.reason, dish).flatMap(({ tag, word }) =>
        tagConflicts(new Set([tag]), profile).map((c) => `item[${i}] "${p.dish}" reason names "${word}", which conflicts with user ${c}. If the dish contains it, pick another dish`),
      );
      // One word can carry two tags, as gelatin does.
      errors.push(...new Set(named));
    }
    for (const re of BANNED) {
      const hit = p.reason.match(re);
      if (hit) {
        errors.push(`item[${i}] "${p.dish}" reason says "${hit[0].toLowerCase()}"`);
        break;
      }
    }
  });
  return errors;
}

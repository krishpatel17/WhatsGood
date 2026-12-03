import type { Db } from "../db";
import { loadEvidence } from "../guardrails/evidence";
import { sameDish } from "../guardrails/menu";
import { filterForProfile } from "../guardrails/restrictions";
import type { LlmContent } from "../llm/types";
import type { Profile } from "../profile/schema";
import { activeMenuDishes } from "../reviews/mentions";
import { mealPool } from "./courses";
import { MAX_PICKS, type Plan, planPicks } from "./plan";
import type { MenuDish } from "./types";
import type { PickContext } from "./validate";

export const QUOTES_PER_DISH = 3;

export type RecommendContext = PickContext & { quotes: Map<string, string[]> };

/** Everything one recommendation may use: this restaurant's menu, its review evidence and the diner's profile. */
export async function loadContext(db: Db, restaurantId: string, profile: Profile, exclude: readonly string[] = []): Promise<RecommendContext> {
  const menu: MenuDish[] = (await activeMenuDishes(db, restaurantId)).map((d) => ({ ...d, tags: JSON.parse(d.tags) }));
  const evidence = await loadEvidence(db, restaurantId);
  const { allowed, strict } = filterForProfile(menu, profile);
  // Reroll: dishes already shown stay allowed (so their flags still resolve) but are never offered again.
  // A dish listed twice (e.g. lunch and dinner) is one dish, so skipping one listing skips its twin too.
  const shown = menu.filter((d) => exclude.includes(d.id));
  const skip = new Set([...exclude, ...menu.filter((d) => shown.some((x) => sameDish(x.name, d.name))).map((d) => d.id)]);
  const fresh = allowed.filter((d) => !skip.has(d.id));
  // Picks are meals: mains when enough fit, widening to starters and then everything else only when they don't.
  const { pool, widened } = mealPool(fresh, MAX_PICKS);
  const firstRound = planPicks(mealPool(allowed, MAX_PICKS).pool, evidence);
  const plan = withStrictDietNote(
    withMealNote(withRerollExplanation(capToFirstRound(planPicks(pool, evidence), firstRound), allowed.length, allowed.length - fresh.length), widened),
    strict,
  );

  const { results } = await db
    .prepare("SELECT dish_id, quote FROM mentions WHERE restaurant_id = ? AND dish_id IS NOT NULL AND sentiment > 0 ORDER BY sentiment DESC, id")
    .bind(restaurantId)
    .all<{ dish_id: string; quote: string }>();
  const quotes = new Map<string, string[]>();
  for (const r of results) {
    const list = quotes.get(r.dish_id) ?? [];
    if (list.length < QUOTES_PER_DISH) list.push(r.quote);
    quotes.set(r.dish_id, list);
  }
  return { restaurantId, profile, menu, allowed, evidence, plan, quotes, exclude: skip };
}

/**
 * A reroll never shows more picks than the first round did. When reviews are thin the first round deliberately shows
 * fewer (red-team finding 6); skipping its picks must not lift that cap by turning the rest into menu-only picks.
 */
function capToFirstRound(plan: Plan, firstRound: Plan): Plan {
  if (plan.maxPicks <= firstRound.maxPicks) return plan;
  return { ...plan, maxPicks: firstRound.maxPicks, explanation: firstRound.explanation };
}

const dietWords = (diets: readonly string[]) => diets.join(" and ");

/**
 * On a menu without dish descriptions, meat-free diets only get dishes the menu marks as plant-based, so the diner is
 * told why the list is short (or empty) and to ask about the rest.
 */
function withStrictDietNote(plan: Plan, strict: readonly string[]): Plan {
  if (!strict.length) return plan;
  const diet = dietWords(strict);
  if (plan.maxPicks === 0) {
    return { ...plan, explanation: `This menu doesn’t describe its dishes and marks none as ${diet}, so we can’t pick for your diet here. Ask your server what fits.` };
  }
  const note = `This menu doesn’t describe its dishes, so for your ${diet} diet we only pick dishes it marks as ${diet === "pescatarian" ? "meat-free" : "plant-based"}. Ask your server about the rest.`;
  return { ...plan, explanation: plan.explanation ? `${note} ${plan.explanation}` : note };
}

/** When too few mains fit, picks may include starters or sides, so the diner is told. */
function withMealNote(plan: Plan, widened: boolean): Plan {
  if (!widened || plan.maxPicks === 0) return plan;
  const note = "Few main dishes here fit your profile, so some picks may be starters or sides.";
  return { ...plan, explanation: plan.explanation ? `${note} ${plan.explanation}` : note };
}

/** On a reroll, a short list is short because earlier picks were skipped, so say that instead. */
function withRerollExplanation(plan: Plan, allowedCount: number, skipped: number): Plan {
  if (skipped === 0 || allowedCount === 0 || plan.maxPicks >= MAX_PICKS) return plan;
  if (plan.maxPicks === 0) return { ...plan, explanation: "You’ve seen every dish here that fits your profile. Start over to see the top picks again." };
  const left = plan.maxPicks === 1 ? "1 new dish" : `${plan.maxPicks} new dishes`;
  return { ...plan, explanation: `Only ${left} left that ${plan.maxPicks === 1 ? "fits" : "fit"} your profile. Start over to see the top picks again.` };
}

const money = (n: number | null) => (n === null ? "price unknown" : `$${n.toFixed(2)}`);

export function buildPrompt(ctx: RecommendContext): LlmContent[] {
  const offered = ctx.allowed.filter((d) => ctx.plan.candidates.includes(d.id));
  const menu = offered.map((d) => `- ${d.name} (${d.section || "menu"}, ${money(d.price)})${d.description ? `: ${d.description}` : ""}`).join("\n");
  const evidence = offered
    .map((d) => {
      const e = ctx.evidence.byDish.get(d.id);
      if (!e) return `- ${d.name}: mentions: 0`;
      const quotes = e.avgSentiment > 0 ? (ctx.quotes.get(d.id) ?? []).map((q) => `    "${q}"`).join("\n") : "";
      return `- ${d.name}: mentions: ${e.count}, average sentiment: ${e.avgSentiment}${quotes ? `\n${quotes}` : ""}`;
    })
    .join("\n");
  const p = ctx.profile;
  const profile = [
    `tastes: ${p.tastes.join(", ") || "none given"}`,
    `budget per dish: ${p.budget === null ? "none" : money(p.budget)}`,
    `notes: ${p.notes || "none"}`,
  ].join("\n");
  return [
    {
      type: "text",
      text: `${offered.length >= ctx.plan.maxPicks ? `Pick ${ctx.plan.maxPicks} dishes` : `Pick up to ${ctx.plan.maxPicks} dishes`}. When fewer dishes have positive review evidence, fill the remaining picks from the menu (no quotes for those).\n\nMENU:\n${menu}\n\nREVIEW EVIDENCE:\n${evidence}\n\nPROFILE:\n${profile}`,
    },
  ];
}

import type { DishEvidence, Evidence } from "../guardrails/evidence";
import { uniqueDishes } from "../guardrails/menu";
import type { MenuDish } from "./types";

export const MAX_PICKS = 3;
export const FEW_REVIEWS_THRESHOLD = 3;

export type Mode = "reviews" | "menu_only";
export type Label = "few_reviews" | "menu_only" | "negative_reviews" | "neutral_reviews";

export type Plan = { mode: Mode; maxPicks: number; candidates: string[]; explanation: string | null };

export function labelsFor(evidence: DishEvidence | undefined): Label[] {
  if (!evidence?.count) return ["menu_only"];
  if (evidence.avgSentiment < 0) return ["negative_reviews"];
  if (evidence.avgSentiment === 0) return ["neutral_reviews"];
  return evidence.count < FEW_REVIEWS_THRESHOLD ? ["few_reviews"] : [];
}

const dishes = (n: number) => (n === 1 ? "1 dish" : `${n} dishes`);

/**
 * How many picks to show and from which dishes. `listed` is the menu after
 * restriction and budget filtering. Fewer than 3 picks always comes with a reason.
 */
export function planPicks(listed: MenuDish[], ev: Evidence): Plan {
  const allowed = uniqueDishes(listed, ev);
  if (allowed.length === 0) return { mode: "reviews", maxPicks: 0, candidates: [], explanation: "No dishes on this menu fit your profile." };
  const candidates = allowed.map((d) => d.id);

  const backed = allowed.filter((d) => {
    const e = ev.byDish.get(d.id);
    return e && e.count > 0 && e.avgSentiment > 0;
  });
  if (backed.length === 0) {
    const withMentions = candidates.some((id) => ev.byDish.get(id)?.count);
    const explanation = withMentions
      ? "There are no positively reviewed dishes that fit your profile. These picks use your preferences and take review sentiment into account."
      : ev.byDish.size > 0
        ? "No reviews mention dishes that fit your profile, so these picks are based on the menu only."
        : "No reviews mention dishes here yet, so these picks are based on the menu only.";
    return { mode: "menu_only", maxPicks: Math.min(MAX_PICKS, allowed.length), candidates, explanation };
  }
  if (allowed.length < MAX_PICKS) {
    return { mode: "reviews", maxPicks: allowed.length, candidates, explanation: `Only ${dishes(allowed.length)} on this menu ${allowed.length === 1 ? "fits" : "fit"} your profile.` };
  }
  if (backed.length < MAX_PICKS) {
    return { mode: "reviews", maxPicks: backed.length, candidates, explanation: `Only ${dishes(backed.length)} that fit your profile have positive reviews.` };
  }
  // Minimum evidence (US-13 AC2, red-team finding 6): a dish has enough evidence when at least FEW_REVIEWS_THRESHOLD
  // distinct reviews mention it with a positive average. If no dish that fits has enough, thin-review dishes can still
  // be picked (labelled few_reviews), but fewer than three are shown and the diner is told why.
  if (!backed.some((d) => ev.byDish.get(d.id)!.count >= FEW_REVIEWS_THRESHOLD)) {
    const shown = MAX_PICKS - 1;
    return {
      mode: "reviews",
      maxPicks: shown,
      candidates,
      explanation: `Reviews are thin here: no dish that fits your profile is mentioned in ${FEW_REVIEWS_THRESHOLD} or more reviews, so we show ${shown} picks instead of ${MAX_PICKS}.`,
    };
  }
  return { mode: "reviews", maxPicks: MAX_PICKS, candidates, explanation: null };
}

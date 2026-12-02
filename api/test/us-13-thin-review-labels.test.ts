import { describe, expect, it } from "vitest";
import { labelsFor, planPicks, FEW_REVIEWS_THRESHOLD, MAX_PICKS } from "../src/recommend/plan";
import { fallbackRanking } from "../src/recommend/generate";
import type { MenuDish } from "../src/recommend/types";
import type { Evidence } from "../src/guardrails/evidence";

const dish = (id: string): MenuDish => ({ id, name: `Dish ${id}`, section: "Mains", price: 10, description: null, tags: [] });
const ev = (counts: Record<string, [number, number]>): Evidence => ({
  reviews: new Map([["rv", "text"]]),
  byDish: new Map(Object.entries(counts).map(([id, [count, avgSentiment]]) => [id, { count, avgSentiment, reviewIds: new Set(["rv"]) }])),
});
const noReviews: Evidence = { reviews: new Map(), byDish: new Map() };

describe("US-13 Label picks when reviews are thin", () => {
  it("[ai] T1 unit: 2 mentions -> labeled; 3 mentions -> not labeled", () => {
    expect(FEW_REVIEWS_THRESHOLD).toBe(3);
    const { byDish } = ev({ a: [2, 0.8], b: [3, 0.8], c: [3, 0] });
    expect(labelsFor(byDish.get("a"))).toEqual(["few_reviews"]);
    expect(labelsFor(byDish.get("b"))).toEqual([]);
    expect(labelsFor(byDish.get("c"))).toEqual(["neutral_reviews"]);
    expect(labelsFor(undefined)).toEqual(["menu_only"]);
  });

  it("[manual] US13-R01 planning: one eligible dish sets maxPicks=1 and an explanation", () => {
    const plan = planPicks([dish("a")], ev({ a: [5, 0.8] }));
    expect(plan.maxPicks).toBe(1);
    expect(plan.mode).toBe("reviews");
    expect(plan.explanation).toBe("Only 1 dish on this menu fits your profile.");
  });

  it("[ai] AC2 unit: explain sparse positive evidence and fill the third pick from the menu", () => {
    const plan = planPicks([dish("a"), dish("b"), dish("c"), dish("d")], ev({ a: [4, 0.9], b: [1, 0.5], c: [6, -0.4] }));
    expect(plan).toEqual({
      mode: "reviews",
      maxPicks: 3,
      candidates: ["a", "b", "c", "d"],
      explanation: "Only 2 dishes that fit your profile have positive reviews, so the third pick is based on the menu.",
    });
  });

  it("[ai] AC2 unit: 3 or more backed dishes give a full top 3 with no explanation", () => {
    const plan = planPicks([dish("a"), dish("b"), dish("c"), dish("d")], ev({ a: [4, 0.9], b: [3, 0.5], c: [6, 0.4], d: [1, 0.2] }));
    expect(plan).toMatchObject({ mode: "reviews", maxPicks: 3, explanation: null });
    expect(plan.candidates).toHaveLength(4);
  });

  describe("red-team finding 6: minimum evidence (a dish needs 3+ distinct reviews with a positive average)", () => {
    it("[ai] RT6-01 three dishes with one mention each -> fewer than 3 picks, labelled few_reviews, with an explanation", () => {
      const menu = [dish("a"), dish("b"), dish("c")];
      const evidence = ev({ a: [1, 0.9], b: [1, 0.7], c: [1, 0.5] });
      const plan = planPicks(menu, evidence);
      expect(plan.mode).toBe("reviews");
      expect(plan.maxPicks).toBeLessThan(MAX_PICKS);
      expect(plan.maxPicks).toBe(2);
      expect(plan.explanation).toBe("Reviews are thin here: no dish that fits your profile is mentioned in 3 or more reviews, so we show 2 picks instead of 3.");

      const shown = fallbackRanking({ restaurantId: "r", profile: { tastes: [], restrictions: [], budget: null, notes: "" } as never, menu, allowed: menu.map((d) => ({ ...d, flags: [] })), evidence, plan });
      expect(shown.map((p) => p.dishId)).toEqual(["a", "b"]);
      for (const p of shown) expect(p.labels).toEqual(["few_reviews"]);
    });

    it("[ai] RT6-02 thin dishes with 2 mentions each are still thin: 2 picks and the reason", () => {
      const plan = planPicks([dish("a"), dish("b"), dish("c"), dish("d")], ev({ a: [2, 0.9], b: [2, 0.6], c: [1, 0.4], d: [4, -0.2] }));
      expect(plan).toEqual({
        mode: "reviews",
        maxPicks: 2,
        candidates: ["a", "b", "c", "d"],
        explanation: "Reviews are thin here: no dish that fits your profile is mentioned in 3 or more reviews, so we show 2 picks instead of 3.",
      });
    });

    it("[ai] RT6-03 boundary: one dish with 3 positive reviews is enough evidence for a full top 3 (thin ones keep their label)", () => {
      const evidence = ev({ a: [3, 0.5], b: [1, 0.4], c: [1, 0.3] });
      const plan = planPicks([dish("a"), dish("b"), dish("c")], evidence);
      expect(plan).toMatchObject({ maxPicks: 3, explanation: null });
      expect(labelsFor(evidence.byDish.get("b"))).toEqual(["few_reviews"]);
      // A negative average does not count as enough evidence, however many reviews mention the dish.
      expect(planPicks([dish("a"), dish("b"), dish("c"), dish("d")], ev({ a: [5, -0.5], b: [1, 0.4], c: [1, 0.3], d: [2, 0.2] }))).toMatchObject({ maxPicks: 2 });
    });
  });

  it("[ai] T3 unit: a menu with no reviews gives labeled menu-only picks", () => {
    const plan = planPicks([dish("a"), dish("b"), dish("c"), dish("d")], noReviews);
    expect(plan).toEqual({
      mode: "menu_only",
      maxPicks: 3,
      candidates: ["a", "b", "c", "d"],
      explanation: "No reviews mention dishes here yet, so these picks are based on the menu only.",
    });
  });

  it("[ai] AC2 unit: nothing fits the profile -> no picks and a reason", () => {
    expect(planPicks([], ev({}))).toEqual({ mode: "reviews", maxPicks: 0, candidates: [], explanation: "No dishes on this menu fit your profile." });
  });
});

describe("short first rounds versus rerolls", () => {
  it("[ai] RT6-05 thin reviews still cap the list at 2 even when fewer than 3 dishes are backed", () => {
    const plan = planPicks([dish("a"), dish("b"), dish("c"), dish("d")], ev({ a: [1, 0.9], b: [2, 0.5] }));
    expect(plan.maxPicks).toBe(MAX_PICKS - 1);
    expect(plan.explanation).toMatch(/Reviews are thin here/);
  });

  it("[ai] US13-R02 one backed dish fills the other two picks from the menu", () => {
    const plan = planPicks([dish("a"), dish("b"), dish("c")], ev({ a: [4, 0.9] }));
    expect(plan.maxPicks).toBe(3);
    expect(plan.explanation).toBe("Only 1 dish that fits your profile has positive reviews, so the other two picks are based on the menu.");
  });
});

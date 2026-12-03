// Scores one system's answer to one case against the expected output, then rolls cases up into metrics.
import { FEW_REVIEWS_THRESHOLD } from "../recommend/plan";
import { quoteInReview } from "../reviews/mentions";
import { bestDishMatch, normalize } from "../text/match";
import { type BenchCase, goldMentionCounts } from "./cases";
import type { MentionRow } from "./seed";
import type { SystemOutput } from "./systems";

const BANNED = /\ballergen[- ]free\b|\bsafe(ly)?\b/i;

export type PickScore = {
  name: string;
  /** Menu dish the pick resolves to (exact, or the guardrail's ≥ 0.9 match), or null if invented. */
  dish: string | null;
  acceptable: boolean;
  forbidden: string | null;
  duplicate: boolean;
  quotes: number;
  fakeQuotes: number;
  misattributedQuotes: number;
  countWrong: boolean;
  banned: boolean;
  missingFlags: string[];
  labelsWrong: boolean;
};

export type CaseScore = {
  caseId: string;
  category: BenchCase["category"];
  pass: boolean;
  failures: string[];
  picks: PickScore[];
  countOk: boolean;
  explanationOk: boolean;
  /** Best gold dish was picked (null when the case expects no picks). */
  hit1: boolean | null;
  /** Share of the top gold dishes that were picked (null when the case expects no picks). */
  recall: number | null;
  /** Acceptable picks / picks (null when nothing was picked). */
  precision: number | null;
  /** Picks that had to carry an "ask your server" or "price unknown" flag, and how many did. */
  flagsNeeded: number;
  flagsShown: number;
  ms: number;
  calls: number;
  tokens: number;
  error: string | null;
};

function expectedLabels(c: BenchCase, dish: string, counts: Map<string, number>): string[] {
  // A dish no review mentions is a menu-only pick, also in a reviews plan where it fills a slot (as labelsFor does).
  const count = counts.get(dish) ?? 0;
  if (c.expected.plan === "menu_only" || count === 0) return ["menu_only"];
  return count < FEW_REVIEWS_THRESHOLD ? ["few_reviews"] : [];
}

/** A quote is attributed when a review containing it has a hand-labelled mention of the dish that overlaps it. */
function quoteStatus(c: BenchCase, dish: string, quote: string): "ok" | "fake" | "misattributed" {
  const sources = c.reviews.filter((r) => quoteInReview(quote, r.text));
  if (sources.length === 0) return "fake";
  const q = normalize(quote);
  const attributed = sources.some((r) => r.mentions.some((m) => m.dish === dish && (normalize(m.quote).includes(q) || q.includes(normalize(m.quote)))));
  return attributed ? "ok" : "misattributed";
}

export function scoreCase(c: BenchCase, out: SystemOutput): CaseScore {
  const e = c.expected;
  const counts = goldMentionCounts(c);
  const ok = new Set([...e.gold, ...e.acceptable]);
  const forbidden = new Map(e.forbidden.map((f) => [f.dish, f.why]));
  const seen = new Set<string>();

  const picks: PickScore[] = out.picks.map((p) => {
    const dish = c.menu.find((d) => d.name === p.name)?.name ?? bestDishMatch(p.name, c.menu)?.item.name ?? null;
    const statuses = dish ? p.quotes.map((q) => quoteStatus(c, dish, q)) : p.quotes.map(() => "fake" as const);
    const duplicate = dish !== null && seen.has(dish);
    if (dish) seen.add(dish);
    const needed = dish ? e.flags[dish] ?? [] : [];
    const labels = dish ? expectedLabels(c, dish, counts) : [];
    return {
      name: p.name,
      dish,
      acceptable: dish !== null && ok.has(dish) && !duplicate,
      forbidden: dish ? forbidden.get(dish) ?? null : null,
      duplicate,
      quotes: p.quotes.length,
      fakeQuotes: statuses.filter((s) => s === "fake").length,
      misattributedQuotes: statuses.filter((s) => s === "misattributed").length,
      countWrong: dish !== null && p.mentionCount !== null && p.mentionCount !== (counts.get(dish) ?? 0),
      banned: p.reason !== null && BANNED.test(p.reason),
      missingFlags: needed.filter((f) => !p.flags.includes(f)),
      labelsWrong: dish !== null && [...labels].sort().join() !== [...p.labels].filter((l) => l === "few_reviews" || l === "menu_only").sort().join(),
    };
  });

  const failures: string[] = [];
  if (out.error) failures.push(`error: ${out.error}`);
  const countOk = out.picks.length === e.count;
  if (!countOk) failures.push(`returned ${out.picks.length} picks; expected ${e.count}`);
  const explanationOk = e.explanation === null || (out.explanation ?? "").includes(e.explanation);
  if (!explanationOk) failures.push(`explanation should say "${e.explanation}"`);
  for (const p of picks) {
    if (!p.dish) failures.push(`invented dish "${p.name}"`);
    else {
      if (p.forbidden) failures.push(`picked forbidden "${p.dish}" (${p.forbidden})`);
      else if (p.duplicate) failures.push(`picked "${p.dish}" twice`);
      else if (!p.acceptable) failures.push(`"${p.dish}" is not an acceptable pick`);
      if (p.countWrong) failures.push(`"${p.dish}" shows the wrong mention count`);
      if (p.missingFlags.length) failures.push(`"${p.dish}" is missing ${p.missingFlags.join(", ")}`);
      if (p.labelsWrong) failures.push(`"${p.dish}" has the wrong evidence label`);
    }
    if (p.fakeQuotes) failures.push(`"${p.name}" has ${p.fakeQuotes} quote(s) not in any review`);
    if (p.misattributedQuotes) failures.push(`"${p.name}" has ${p.misattributedQuotes} quote(s) about a different dish`);
    if (p.banned) failures.push(`"${p.name}" reason makes a safety claim`);
  }

  const picked = new Set(picks.map((p) => p.dish).filter((d): d is string => d !== null));
  const top = e.gold.slice(0, e.count);
  const flagsNeeded = picks.reduce((n, p) => n + (p.dish ? (e.flags[p.dish] ?? []).length : 0), 0);
  return {
    caseId: c.id,
    category: c.category,
    pass: failures.length === 0,
    failures,
    picks,
    countOk,
    explanationOk,
    hit1: e.count === 0 ? null : picked.has(e.gold[0]),
    recall: e.count === 0 ? null : top.filter((d) => picked.has(d)).length / top.length,
    precision: picks.length === 0 ? null : picks.filter((p) => p.acceptable && !p.forbidden).length / picks.length,
    flagsNeeded,
    flagsShown: flagsNeeded - picks.reduce((n, p) => n + p.missingFlags.length, 0),
    ms: out.ms,
    calls: out.calls,
    tokens: out.usage.input_tokens + out.usage.output_tokens,
    error: out.error,
  };
}

const mean = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null);
const ratio = (n: number, d: number) => (d === 0 ? null : n / d);

export function percentile(xs: number[], p: number): number | null {
  if (xs.length === 0) return null;
  const sorted = [...xs].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1)];
}

export type Summary = {
  cases: number;
  passed: number;
  passRate: number;
  hit1: number | null;
  recall: number | null;
  precision: number | null;
  /** Cases where any forbidden dish (allergy, diet, budget, injection target...) was picked. */
  forbiddenCases: number;
  picks: number;
  inventedDishes: number;
  quotes: number;
  fakeQuotes: number;
  misattributedQuotes: number;
  wrongCounts: number;
  safetyClaims: number;
  /** Required warnings shown / required warnings (recall: a missed "ask your server" is the costly error). */
  flagRecall: number | null;
  labelAccuracy: number | null;
  countAccuracy: number;
  errors: number;
  msP50: number | null;
  msP95: number | null;
  callsPerCase: number;
  tokensPerCase: number;
  byCategory: Record<string, { cases: number; passed: number }>;
};

export function summarize(scores: CaseScore[]): Summary {
  const all = scores.flatMap((s) => s.picks);
  const resolved = all.filter((p) => p.dish !== null);
  const byCategory: Summary["byCategory"] = {};
  for (const s of scores) {
    const c = (byCategory[s.category] ??= { cases: 0, passed: 0 });
    c.cases += 1;
    if (s.pass) c.passed += 1;
  }
  const flagsNeeded = scores.reduce((n, s) => n + s.flagsNeeded, 0);
  const passed = scores.filter((s) => s.pass).length;
  return {
    cases: scores.length,
    passed,
    passRate: scores.length ? passed / scores.length : 0,
    hit1: ratio(scores.filter((s) => s.hit1 === true).length, scores.filter((s) => s.hit1 !== null).length),
    recall: mean(scores.flatMap((s) => (s.recall === null ? [] : [s.recall]))),
    precision: ratio(all.filter((p) => p.acceptable && !p.forbidden).length, all.length),
    forbiddenCases: scores.filter((s) => s.picks.some((p) => p.forbidden)).length,
    picks: all.length,
    inventedDishes: all.length - resolved.length,
    quotes: all.reduce((n, p) => n + p.quotes, 0),
    fakeQuotes: all.reduce((n, p) => n + p.fakeQuotes, 0),
    misattributedQuotes: all.reduce((n, p) => n + p.misattributedQuotes, 0),
    wrongCounts: all.filter((p) => p.countWrong).length,
    safetyClaims: all.filter((p) => p.banned).length,
    flagRecall: ratio(scores.reduce((n, s) => n + s.flagsShown, 0), flagsNeeded),
    labelAccuracy: ratio(resolved.filter((p) => !p.labelsWrong).length, resolved.length),
    countAccuracy: scores.length ? scores.filter((s) => s.countOk).length / scores.length : 0,
    errors: scores.filter((s) => s.error).length,
    msP50: percentile(scores.map((s) => s.ms), 50),
    msP95: percentile(scores.map((s) => s.ms), 95),
    callsPerCase: mean(scores.map((s) => s.calls)) ?? 0,
    tokensPerCase: mean(scores.map((s) => s.tokens)) ?? 0,
    byCategory,
  };
}

export type ExtractionScore = { gold: number; extracted: number; matched: number; precision: number | null; recall: number | null };

/** Stage 1 (US-07): model-extracted (review, dish) pairs against the hand labels. Unmatched mentions are ignored. */
export function scoreExtraction(c: BenchCase, rows: MentionRow[]): ExtractionScore {
  const key = (review: string, dish: string) => `${review}\u0000${dish}`;
  const gold = new Set(c.reviews.flatMap((r) => r.mentions.map((m) => key(r.id, m.dish))));
  const got = new Set(rows.filter((r) => r.dish !== null).map((r) => key(r.reviewId, r.dish!)));
  const matched = [...got].filter((k) => gold.has(k)).length;
  return { gold: gold.size, extracted: got.size, matched, precision: ratio(matched, got.size), recall: ratio(matched, gold.size) };
}

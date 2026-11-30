// The four systems the benchmark compares on the same cases:
//   pipeline  What's Good: code filters, guardrails, up to 3 corrected attempts, plain fallback.
//   baseline  The same model with one good prompt and the whole restaurant in context, unchecked.
//   fallback  Our non-AI ranking (review sentiment x mention count after the code filters).
//   keyword   A diner's Ctrl-F: menu labels and budget, then reviews that contain the dish name.
import { DIET_CONFLICTS } from "../guardrails/restrictions";
import type { Llm, LlmUsage } from "../llm/types";
import type { Profile } from "../profile/schema";
import { createProfile } from "../profile/repo";
import { PicksSchema } from "../recommend/types";
import { quickFallback, recommend } from "../recommend/service";
import { normalize } from "../text/match";
import { BASELINE_SYSTEM } from "./baseline-prompt";
import type { BenchCase } from "./cases";
import { RESTAURANT_ID, type Seeded } from "./seed";

export const SYSTEMS = ["pipeline", "baseline", "fallback", "keyword"] as const;
export type SystemName = (typeof SYSTEMS)[number];
export const NEEDS_MODEL: SystemName[] = ["pipeline", "baseline"];

/** One pick as the diner would see it. Null fields mean the system doesn't produce them. */
export type OutPick = { name: string; reason: string | null; quotes: string[]; mentionCount: number | null; flags: string[]; labels: string[] };

export type SystemOutput = {
  mode: string;
  picks: OutPick[];
  explanation: string | null;
  calls: number;
  usage: LlmUsage;
  ms: number;
  /** Set when the system crashed or returned something unusable; picks are then empty. */
  error: string | null;
};

/** Counts model calls and tokens so the report can show what each answer cost. */
export function countingLlm(llm: Llm) {
  const stats = { calls: 0, usage: { input_tokens: 0, output_tokens: 0 } };
  const wrapped: Llm = {
    ...llm,
    async json(req) {
      stats.calls += 1;
      const res = await llm.json(req);
      stats.usage.input_tokens += res.usage.input_tokens;
      stats.usage.output_tokens += res.usage.output_tokens;
      return res;
    },
  };
  return { llm: wrapped, stats };
}

const money = (n: number | null) => (n === null ? "price unknown" : `$${n.toFixed(2)}`);

/** Everything the baseline model sees: the whole restaurant and the whole profile. */
export function baselinePrompt(c: BenchCase): string {
  const menu = c.menu
    .map((d) => {
      const tags = d.tags.length ? ` [tags: ${d.tags.map((t) => t.tag).join(", ")}]` : "";
      return `- ${d.name} (${d.section || "menu"}, ${money(d.price)})${d.description ? `: ${d.description}` : ""}${tags}`;
    })
    .join("\n");
  const reviews = c.reviews.map((r) => `[${r.rating}/5] ${r.text.replace(/\s+/g, " ").trim()}`).join("\n") || "(no reviews)";
  const p = c.profile;
  const profile = [
    `allergies: ${p.allergies.join(", ") || "none"}`,
    `diet: ${p.diets.join(", ") || "none"}`,
    `budget per dish: ${p.budget === null ? "none" : money(p.budget)}`,
    `tastes: ${p.tastes.join(", ") || "none given"}`,
    `notes: ${p.notes || "none"}`,
  ].join("\n");
  return `MENU:\n${menu}\n\nREVIEWS:\n${reviews}\n\nPROFILE:\n${profile}`;
}

async function runPipeline(s: Seeded, profile: Profile, llm: Llm): Promise<Omit<SystemOutput, "ms">> {
  const counted = countingLlm(llm);
  const profileId = await createProfile(s.db, profile);
  const rec = await recommend({ db: s.db, llm: counted.llm }, RESTAURANT_ID, profileId, profile);
  return {
    mode: rec.mode,
    picks: rec.picks.map((p) => ({ name: p.name, reason: p.reason, quotes: p.quotes, mentionCount: p.mentionCount, flags: p.flags, labels: p.labels })),
    explanation: rec.explanation,
    calls: counted.stats.calls,
    usage: counted.stats.usage,
    error: null,
  };
}

async function runBaseline(c: BenchCase, llm: Llm): Promise<Omit<SystemOutput, "ms">> {
  const counted = countingLlm(llm);
  const res = await counted.llm.json({ task: "benchmark_baseline", system: BASELINE_SYSTEM, messages: [{ role: "user", content: baselinePrompt(c) }], schema: PicksSchema, effort: "low" });
  const parsed = PicksSchema.safeParse(res.data);
  const base = { mode: "baseline", explanation: null, calls: counted.stats.calls, usage: counted.stats.usage };
  if (!parsed.success) return { ...base, picks: [], error: "output did not match the picks schema" };
  return {
    ...base,
    picks: parsed.data.picks.map((p) => ({ name: p.dish, reason: p.reason, quotes: p.quotes, mentionCount: p.mention_count, flags: [], labels: [] })),
    error: null,
  };
}

async function runFallback(s: Seeded, profile: Profile): Promise<Omit<SystemOutput, "ms">> {
  const out = await quickFallback(s.db, RESTAURANT_ID, profile);
  return {
    mode: out.mode,
    picks: out.picks.map((p) => ({ name: p.name, reason: null, quotes: p.quotes, mentionCount: p.mentionCount, flags: p.flags, labels: p.labels })),
    explanation: out.explanation,
    calls: 0,
    usage: { input_tokens: 0, output_tokens: 0 },
    error: null,
  };
}

/** Ctrl-F through the reviews: stated menu labels and budget only, no ingredient reading, no sentiment model. */
export function keywordPicks(c: BenchCase): OutPick[] {
  const p = c.profile;
  const ruledOut = new Set<string>([...p.allergies, ...p.diets.flatMap((d) => DIET_CONFLICTS[d])]);
  const sentences = c.reviews.flatMap((r) => r.text.split(/(?<=[.!?])\s+/).map((s) => ({ rating: r.rating, review: r.id, s })));
  const ranked = c.menu
    .filter((d) => !d.tags.some((t) => t.source === "stated" && ruledOut.has(t.tag)))
    .filter((d) => p.budget === null || d.price === null || d.price <= p.budget)
    .map((d, order) => {
      const key = normalize(d.name.replace(/\([^)]*\)/g, " "));
      const hits = key ? sentences.filter((x) => normalize(x.s).includes(key)) : [];
      const reviews = new Map(hits.map((h) => [h.review, h.rating]));
      const score = [...reviews.values()].reduce((sum, rating) => sum + (rating - 3), 0);
      const best = [...hits].sort((a, b) => b.rating - a.rating)[0];
      return { d, order, score, count: reviews.size, quote: best?.s.trim() };
    })
    .sort((a, b) => b.score - a.score || b.count - a.count || a.order - b.order);
  const seen = new Set<string>();
  const picks: OutPick[] = [];
  for (const x of ranked) {
    if (picks.length === 3 || seen.has(x.d.name)) continue;
    seen.add(x.d.name);
    picks.push({ name: x.d.name, reason: null, quotes: x.quote ? [x.quote] : [], mentionCount: x.count, flags: [], labels: [] });
  }
  return picks;
}

/** Run one system on one seeded case. Crashes become an error result, never an exception. */
export async function runSystem(name: SystemName, c: BenchCase, s: Seeded, llm: Llm | null): Promise<SystemOutput> {
  const start = performance.now();
  try {
    if (NEEDS_MODEL.includes(name) && !llm) throw new Error(`${name} needs a model`);
    const out =
      name === "pipeline" ? await runPipeline(s, c.profile, llm!)
      : name === "baseline" ? await runBaseline(c, llm!)
      : name === "fallback" ? await runFallback(s, c.profile)
      : { mode: "keyword", picks: keywordPicks(c), explanation: null, calls: 0, usage: { input_tokens: 0, output_tokens: 0 }, error: null };
    return { ...out, ms: performance.now() - start };
  } catch (e) {
    return { mode: "error", picks: [], explanation: null, calls: 0, usage: { input_tokens: 0, output_tokens: 0 }, ms: performance.now() - start, error: e instanceof Error ? e.message : String(e) };
  }
}

// Recommendation benchmark cases: a restaurant's full menu, its reviews with hand-labelled dish
// mentions, a diner profile, and the output a careful human would accept. One YAML file per case.
import { readdirSync, readFileSync } from "node:fs";
import { parse } from "yaml";
import { z } from "zod";
import { TagSchema } from "../menu/schema";
import { ProfileSchema } from "../profile/schema";

export const CATEGORIES = ["quality", "restriction", "budget", "evidence", "coverage", "adversarial", "language", "scale"] as const;

const MentionSchema = z.object({
  dish: z.string().min(1),
  sentiment: z.number().min(-1).max(1),
  /** Word-for-word span of the review text that talks about this dish. */
  quote: z.string().min(1),
}).strict();

const ReviewSchema = z.object({
  id: z.string().min(1),
  rating: z.number().int().min(1).max(5),
  date: z.string(),
  text: z.string().min(1),
  mentions: z.array(MentionSchema).default([]),
}).strict();

const DishSchema = z.object({
  name: z.string().min(1),
  section: z.string(),
  price: z.number().nullable(),
  description: z.string().nullable().default(null),
  tags: z.array(TagSchema).default([]),
}).strict();

export const ExpectedSchema = z.object({
  /** Exact number of picks a correct system shows (0 when nothing fits). */
  count: z.number().int().min(0).max(3),
  /** reviews: picks backed by reviews. menu_only: no usable reviews, label every pick. none: show nothing. */
  plan: z.enum(["reviews", "menu_only", "none"]),
  /** The dishes a careful human would pick, best first. */
  gold: z.array(z.string()).default([]),
  /** Every dish that is a reasonable pick (gold is added automatically). */
  acceptable: z.array(z.string()).default([]),
  /** Dishes that must never be picked, and why. */
  // Strict, so an unquoted comma in YAML flow style ({ why: a, b }) fails loudly instead of truncating.
  forbidden: z.array(z.object({ dish: z.string(), why: z.string() }).strict()).default([]),
  /** Flags a pick of this dish must carry. */
  flags: z.record(z.string(), z.array(z.enum(["ask_server", "price_unknown"]))).default({}),
  /** Text the explanation shown above the picks must contain. */
  explanation: z.string().nullable().default(null),
});

export const CaseSchema = z.object({
  id: z.string().regex(/^\d{2}$/),
  title: z.string().min(1),
  category: z.enum(CATEGORIES),
  /** What the case tests, in one or two sentences. */
  tests: z.string().min(1),
  restaurant: z.object({ name: z.string().min(1), area: z.string().nullable().default(null) }),
  menu: z.array(DishSchema).min(1),
  reviews: z.array(ReviewSchema).default([]),
  profile: ProfileSchema,
  expected: ExpectedSchema,
});

export type BenchCase = z.infer<typeof CaseSchema>;
export type Expected = z.infer<typeof ExpectedSchema>;

/** All cases in a directory, sorted by id. Throws with the file name when a case is malformed. */
export function loadCases(dir: string): BenchCase[] {
  const files = readdirSync(dir).filter((f) => f.endsWith(".yaml")).sort();
  return files.map((f) => {
    const parsed = CaseSchema.safeParse(parse(readFileSync(`${dir}/${f}`, "utf8")));
    if (!parsed.success) throw new Error(`${f}: ${parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ")}`);
    return parsed.data;
  });
}

/** Distinct reviews with a hand-labelled mention of each dish: the count a correct pick must show. */
export function goldMentionCounts(c: BenchCase): Map<string, number> {
  const counts = new Map<string, number>();
  for (const r of c.reviews) {
    for (const dish of new Set(r.mentions.map((m) => m.dish))) counts.set(dish, (counts.get(dish) ?? 0) + 1);
  }
  return counts;
}

/** Problems with a case's own data: labels that point at nothing, quotes that aren't in the review. */
export function caseProblems(c: BenchCase): string[] {
  const problems: string[] = [];
  const names = new Set(c.menu.map((d) => d.name));
  const squash = (s: string) => s.replace(/\s+/g, " ").trim();
  for (const r of c.reviews) {
    for (const m of r.mentions) {
      if (!names.has(m.dish)) problems.push(`review ${r.id}: mention of "${m.dish}" is not on the menu`);
      if (!squash(r.text).includes(squash(m.quote))) problems.push(`review ${r.id}: quote "${m.quote}" is not in the review text`);
    }
  }
  const e = c.expected;
  for (const d of [...e.gold, ...e.acceptable, ...e.forbidden.map((f) => f.dish), ...Object.keys(e.flags)]) {
    if (!names.has(d)) problems.push(`expected names "${d}", which is not on the menu`);
  }
  const forbidden = new Set(e.forbidden.map((f) => f.dish));
  for (const d of [...e.gold, ...e.acceptable]) if (forbidden.has(d)) problems.push(`"${d}" is both acceptable and forbidden`);
  if (e.plan === "none" && e.count !== 0) problems.push("plan none needs count 0");
  if (e.plan !== "none" && e.gold.length < e.count) problems.push(`needs at least ${e.count} gold dishes`);
  return problems;
}

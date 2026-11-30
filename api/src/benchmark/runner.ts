// Runs every case through every selected system, each in its own fresh database, and scores the answers.
import { extractMentions } from "../reviews/mentions";
import { type Llm, type LlmUsage } from "../llm/types";
import type { BenchCase } from "./cases";
import { type CaseScore, type ExtractionScore, scoreCase, scoreExtraction, summarize, type Summary } from "./score";
import { goldMentions, type MentionRow, RESTAURANT_ID, seedCase, storedMentions } from "./seed";
import { countingLlm, runSystem, type SystemName, type SystemOutput } from "./systems";

export type CaseResult = {
  caseId: string;
  title: string;
  category: BenchCase["category"];
  extraction: (ExtractionScore & { usage: LlmUsage; error: string | null }) | null;
  outputs: Partial<Record<SystemName, { output: SystemOutput; score: CaseScore }>>;
};

export type RecommendResults = {
  startedAt: string;
  model: string | null;
  llmPath: string | null;
  /** gold: hand-labelled review mentions. model: mentions extracted live by the model (US-07). */
  evidence: "gold" | "model";
  systems: SystemName[];
  cases: CaseResult[];
  summaries: Partial<Record<SystemName, Summary>>;
  extraction: { precision: number | null; recall: number | null } | null;
};

/** Run tasks with at most `limit` in flight, keeping results in input order. */
export async function pool<T, R>(items: T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i]);
    }
  };
  await Promise.all(Array.from({ length: Math.max(1, Math.min(limit, items.length)) }, worker));
  return out;
}

async function extracted(c: BenchCase, llm: Llm): Promise<{ rows: MentionRow[]; usage: LlmUsage; error: string | null }> {
  const seeded = await seedCase(c, null);
  const counted = countingLlm(llm);
  try {
    if (c.reviews.length) await extractMentions({ db: seeded.db, llm: counted.llm }, RESTAURANT_ID);
    return { rows: storedMentions(seeded), usage: counted.stats.usage, error: null };
  } catch (e) {
    return { rows: [], usage: counted.stats.usage, error: e instanceof Error ? e.message : String(e) };
  }
}

export async function runCase(c: BenchCase, opts: { systems: SystemName[]; llm: Llm | null; evidence: "gold" | "model" }): Promise<CaseResult> {
  let mentions = goldMentions(c);
  let extraction: CaseResult["extraction"] = null;
  if (opts.evidence === "model") {
    if (!opts.llm) throw new Error("model evidence needs a model");
    const got = await extracted(c, opts.llm);
    mentions = got.rows;
    extraction = { ...scoreExtraction(c, got.rows), usage: got.usage, error: got.error };
  }
  const outputs: CaseResult["outputs"] = {};
  for (const name of opts.systems) {
    const seeded = await seedCase(c, mentions);
    const output = await runSystem(name, c, seeded, opts.llm);
    outputs[name] = { output, score: scoreCase(c, output) };
  }
  return { caseId: c.id, title: c.title, category: c.category, extraction, outputs };
}

export async function runRecommendBenchmark(opts: {
  cases: BenchCase[];
  systems: SystemName[];
  llm: Llm | null;
  model?: string | null;
  llmPath?: string | null;
  evidence?: "gold" | "model";
  concurrency?: number;
  onCase?: (r: CaseResult) => void;
}): Promise<RecommendResults> {
  const evidence = opts.evidence ?? "gold";
  const startedAt = new Date().toISOString();
  const cases = await pool(opts.cases, opts.concurrency ?? 1, async (c) => {
    const r = await runCase(c, { systems: opts.systems, llm: opts.llm, evidence });
    opts.onCase?.(r);
    return r;
  });
  const summaries: RecommendResults["summaries"] = {};
  for (const name of opts.systems) summaries[name] = summarize(cases.map((r) => r.outputs[name]!.score));
  const ex = cases.flatMap((r) => (r.extraction ? [r.extraction] : []));
  const sum = (f: (e: ExtractionScore) => number) => ex.reduce((n, e) => n + f(e), 0);
  const extraction = evidence === "model"
    ? { precision: sum((e) => e.extracted) ? sum((e) => e.matched) / sum((e) => e.extracted) : null, recall: sum((e) => e.gold) ? sum((e) => e.matched) / sum((e) => e.gold) : null }
    : null;
  return { startedAt, model: opts.model ?? null, llmPath: opts.llmPath ?? null, evidence, systems: opts.systems, cases, summaries, extraction };
}

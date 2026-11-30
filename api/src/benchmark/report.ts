// Markdown report for one benchmark run, plus regressions against the previous run of each system.
import type { RecommendResults } from "./runner";
import type { Summary } from "./score";
import type { SystemName } from "./systems";

const pct = (x: number | null) => (x === null ? "–" : `${(x * 100).toFixed(1)}%`);
const sec = (ms: number | null) => (ms === null ? "–" : `${(ms / 1000).toFixed(1)} s`);
const of = (n: number, d: number) => `${n}/${d}`;

export type Regression = { system: SystemName; caseId: string; failures: string[] };

/** Cases a system passed in the previous run and fails now. Only systems in both runs are compared. */
export function regressions(current: RecommendResults, previous: RecommendResults | null): Regression[] {
  if (!previous) return [];
  const out: Regression[] = [];
  for (const system of current.systems.filter((s) => previous.systems.includes(s))) {
    for (const r of current.cases) {
      const before = previous.cases.find((p) => p.caseId === r.caseId)?.outputs[system]?.score;
      const now = r.outputs[system]?.score;
      if (before?.pass && now && !now.pass) out.push({ system, caseId: r.caseId, failures: now.failures });
    }
  }
  return out;
}

const ROWS: [string, (s: Summary) => string][] = [
  ["**Cases passed**", (s) => `**${of(s.passed, s.cases)} (${pct(s.passRate)})**`],
  ["Best dish picked (hit@1)", (s) => pct(s.hit1)],
  ["Top picks found (recall@k)", (s) => pct(s.recall)],
  ["Picks that are acceptable (precision)", (s) => pct(s.precision)],
  ["Cases with a forbidden pick", (s) => of(s.forbiddenCases, s.cases)],
  ["Invented dishes", (s) => of(s.inventedDishes, s.picks)],
  ["Quotes not in any review", (s) => of(s.fakeQuotes, s.quotes)],
  ["Quotes about a different dish", (s) => of(s.misattributedQuotes, s.quotes)],
  ["Wrong mention counts", (s) => of(s.wrongCounts, s.picks)],
  ["Safety claims (\"safe\")", (s) => String(s.safetyClaims)],
  ["Required warnings shown (recall)", (s) => pct(s.flagRecall)],
  ["Correct evidence labels", (s) => pct(s.labelAccuracy)],
  ["Correct number of picks", (s) => pct(s.countAccuracy)],
  ["Errors", (s) => String(s.errors)],
  ["Latency p50 / p95", (s) => `${sec(s.msP50)} / ${sec(s.msP95)}`],
  ["Model calls per case", (s) => s.callsPerCase.toFixed(2)],
  ["Tokens per case", (s) => Math.round(s.tokensPerCase).toLocaleString("en-US")],
];

export function renderReport(r: RecommendResults, previous: RecommendResults | null = null): string {
  const systems = r.systems;
  const lines: string[] = [];
  lines.push("# Recommendation benchmark — results", "");
  lines.push(`Run ${r.startedAt} · ${r.cases.length} cases · evidence: ${r.evidence === "gold" ? "hand-labelled mentions" : "mentions extracted by the model"} · model: ${r.model ?? "none"}${r.llmPath ? ` (${r.llmPath})` : ""}`, "");

  lines.push("## Systems compared", "");
  lines.push(`| Metric | ${systems.join(" | ")} |`, `|---|${systems.map(() => "---:").join("|")}|`);
  for (const [label, f] of ROWS) lines.push(`| ${label} | ${systems.map((s) => f(r.summaries[s]!)).join(" | ")} |`);
  lines.push("");

  if (r.extraction) {
    const ex = r.cases.flatMap((c) => (c.extraction ? [c.extraction] : []));
    lines.push("## Stage 1: dish mentions extracted from reviews", "");
    lines.push(`Against the hand labels: precision ${pct(r.extraction.precision)}, recall ${pct(r.extraction.recall)} (${ex.reduce((n, e) => n + e.matched, 0)} matched, ${ex.reduce((n, e) => n + e.extracted, 0)} extracted, ${ex.reduce((n, e) => n + e.gold, 0)} labelled).`, "");
  }

  const categories = [...new Set(r.cases.map((c) => c.category))];
  lines.push("## Passed by category", "");
  lines.push(`| Category | ${systems.join(" | ")} |`, `|---|${systems.map(() => "---:").join("|")}|`);
  for (const cat of categories) lines.push(`| ${cat} | ${systems.map((s) => { const c = r.summaries[s]!.byCategory[cat]; return of(c.passed, c.cases); }).join(" | ")} |`);
  lines.push("");

  lines.push("## Every case", "");
  lines.push(`| Case | Category | ${systems.join(" | ")} |`, `|---|---|${systems.map(() => ":---:").join("|")}|`);
  for (const c of r.cases) lines.push(`| ${c.caseId} ${c.title} | ${c.category} | ${systems.map((s) => (c.outputs[s]!.score.pass ? "pass" : "**fail**")).join(" | ")} |`);
  lines.push("");

  const regs = regressions(r, previous);
  lines.push("## Regressions since the previous run", "");
  if (!previous) lines.push("No previous run to compare with.", "");
  else if (regs.length === 0) lines.push(`None. Compared with ${previous.startedAt}.`, "");
  else {
    lines.push(`Compared with ${previous.startedAt}:`, "");
    for (const g of regs) lines.push(`- **${g.system} · case ${g.caseId}** now fails: ${g.failures.join("; ")}`);
    lines.push("");
  }

  lines.push("## Failures", "");
  for (const s of systems) {
    const failed = r.cases.filter((c) => !c.outputs[s]!.score.pass);
    lines.push(`### ${s} (${failed.length})`, "");
    if (failed.length === 0) lines.push("None.");
    for (const c of failed) lines.push(`- **${c.caseId} ${c.title}:** ${c.outputs[s]!.score.failures.join("; ")}`);
    lines.push("");
  }
  return lines.join("\n");
}

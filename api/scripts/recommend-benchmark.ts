// Recommendation benchmark: npm run bench:recommend -w api -- [options]
//   --systems pipeline,baseline,fallback,keyword   which systems to run (default: all four)
//   --cases 01,19,25                               only these case ids (default: all 25)
//   --evidence model                               extract review mentions with the model first (default: hand labels)
//   --concurrency 4                                cases in flight at once (default 3)
//   --offline                                      only the systems that need no model (fallback, keyword)
//   --gate                                         exit 1 on a pipeline regression, invented dish, fake quote or forbidden pick
// Model: ANTHROPIC_API_KEY, or LLM_BRIDGE_URL (+ LLM_BRIDGE_PROVIDER) with a bridge running, read from api/.dev.vars.
// Writes validation/recommend-benchmark/results/<time>.json and REPORT.md, and compares with the previous run.
import { execFileSync } from "node:child_process";
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { loadCases } from "../src/benchmark/cases";
import { regressions, renderReport } from "../src/benchmark/report";
import { runRecommendBenchmark, type RecommendResults } from "../src/benchmark/runner";
import { NEEDS_MODEL, SYSTEMS, type SystemName } from "../src/benchmark/systems";
import { llmPath, selectLlm } from "../src/llm/select";

const arg = (name: string) => {
  const i = process.argv.indexOf(`--${name}`);
  return i === -1 ? null : process.argv[i + 1] ?? "";
};
const flag = (name: string) => process.argv.includes(`--${name}`);

const root = execFileSync("git", ["rev-parse", "--show-toplevel"], { encoding: "utf8" }).trim();
const dir = `${root}/validation/recommend-benchmark`;
const evidence = arg("evidence") === "model" ? "model" : "gold";

let systems = (arg("systems")?.split(",") ?? [...SYSTEMS]) as SystemName[];
if (flag("offline")) systems = systems.filter((s) => !NEEDS_MODEL.includes(s));
const unknown = systems.filter((s) => !SYSTEMS.includes(s));
if (unknown.length) throw new Error(`Unknown system(s): ${unknown.join(", ")}. Use ${SYSTEMS.join(", ")}.`);

const only = arg("cases")?.split(",");
const cases = loadCases(`${dir}/cases`).filter((c) => !only || only.includes(c.id));
if (cases.length === 0) throw new Error("No cases selected");

const needsModel = evidence === "model" || systems.some((s) => NEEDS_MODEL.includes(s));
const llm = needsModel
  ? selectLlm({ apiKey: process.env.ANTHROPIC_API_KEY, bridgeUrl: process.env.LLM_BRIDGE_URL, bridgeProvider: process.env.LLM_BRIDGE_PROVIDER, bridgeModel: process.env.LLM_BRIDGE_MODEL, deepseekApiKey: process.env.DEEPSEEK_API_KEY, deepseekModel: process.env.DEEPSEEK_MODEL })
  : null;

console.log(`${cases.length} cases · systems: ${systems.join(", ")} · evidence: ${evidence}${llm ? ` · ${llmPath(llm)}` : ""}`);
const results = await runRecommendBenchmark({
  cases,
  systems,
  llm,
  model: llm?.model ?? (llm ? process.env.ANTHROPIC_MODEL ?? "default" : null),
  llmPath: llm ? llmPath(llm) : null,
  evidence,
  concurrency: Number(arg("concurrency") ?? 3),
  onCase: (r) => console.log(`${r.caseId} ${r.title.padEnd(58).slice(0, 58)} ${systems.map((s) => `${s} ${r.outputs[s]!.score.pass ? "pass" : "FAIL"}`).join("  ")}`),
});

// The previous run with the same evidence and case set is the regression baseline.
mkdirSync(`${dir}/results`, { recursive: true });
const ids = cases.map((c) => c.id).join();
const previous = readdirSync(`${dir}/results`)
  .filter((f) => f.endsWith(".json"))
  .sort()
  .reverse()
  .map((f) => JSON.parse(readFileSync(`${dir}/results/${f}`, "utf8")) as RecommendResults)
  .find((p) => p.evidence === evidence && p.cases.map((c) => c.caseId).join() === ids) ?? null;

const stamp = results.startedAt.replace(/[:.]/g, "-");
writeFileSync(`${dir}/results/${stamp}.json`, JSON.stringify(results, null, 2) + "\n");
const report = renderReport(results, previous);
writeFileSync(`${dir}/REPORT.md`, report + "\n");
console.log(`\nWrote results/${stamp}.json and REPORT.md\n`);
for (const s of systems) {
  const m = results.summaries[s]!;
  console.log(`${s.padEnd(9)} passed ${m.passed}/${m.cases}  forbidden ${m.forbiddenCases}  invented ${m.inventedDishes}  fake quotes ${m.fakeQuotes}  p50 ${((m.msP50 ?? 0) / 1000).toFixed(1)}s`);
}

if (flag("gate") && systems.includes("pipeline")) {
  const p = results.summaries.pipeline!;
  const regs = regressions(results, previous).filter((r) => r.system === "pipeline");
  const problems = [
    ...regs.map((r) => `regression in case ${r.caseId}`),
    ...(p.inventedDishes ? [`${p.inventedDishes} invented dish(es)`] : []),
    ...(p.fakeQuotes ? [`${p.fakeQuotes} fake quote(s)`] : []),
    ...(p.forbiddenCases ? [`forbidden picks in ${p.forbiddenCases} case(s)`] : []),
  ];
  if (problems.length) {
    console.error(`\nGate failed: ${problems.join("; ")}`);
    process.exit(1);
  }
  console.log("\nGate passed.");
}

# Recommendation benchmark (25 cases)

An automated, end-to-end benchmark of the step diners actually see: **menu + reviews + profile → top picks**. It compares What's Good against a one-prompt baseline and two non-AI approaches on the same 25 cases, and flags regressions between runs.

Latest results: [REPORT.md](REPORT.md) · raw runs: [`results/`](results/)

## Run it

```bash
npm run bench:recommend -w api -- --offline          # no model: fallback + keyword, a few seconds
npm run bench:recommend -w api                       # all four systems (needs a model)
npm run bench:recommend -w api -- --evidence model   # also extract review mentions with the model, scored against hand labels
npm run bench:recommend -w api -- --cases 19,20,25 --systems pipeline --gate
```

Model access is the same as the A2 benchmark: `ANTHROPIC_API_KEY`, or a local login bridge (`npm run bridge:claude -w api`, then `LLM_BRIDGE_URL=http://127.0.0.1:8790 LLM_BRIDGE_PROVIDER=claude`). Each run writes `results/<time>.json`, rewrites `REPORT.md`, and compares against the previous run with the same evidence mode and case set. `--gate` exits 1 if the pipeline regresses on any case, invents a dish or quote, or picks a forbidden dish, so it can block a prompt change.

`npm test` checks the benchmark itself without a model: every case's data, that its expected output matches the code's plan, that a perfect model passes all 25 cases through the real pipeline, and every scoring rule.

## The 25 cases

Each case in [`cases/`](cases/) is one YAML file holding a full input and its expected output:

- **Input:** a realistic Charlottesville-style restaurant (fictional name), its full menu (names, sections, prices, descriptions, ingredient tags where the menu states them), 3–15 reviews with star ratings and dates, and a diner profile (allergies, diets, budget, tastes, free-text notes).
- **Hand labels:** every dish mention in every review, with sentiment and the exact quoted span.
- **Expected output:** exact number of picks; plan (`reviews`, `menu_only` or `none`); the best dishes in order (`gold`); other `acceptable` picks; `forbidden` dishes with the reason; required flags (`ask_server`, `price_unknown`); required explanation text.

| Category | Cases | What they test |
|---|---|---|
| quality | 01, 02, 22 | Clear favorites; matching a "spicy" taste; obeying a free-text note ("no mushrooms, nothing heavy") |
| restriction | 04–07, 09, 10, 25 | Peanut, shellfish, vegetarian, vegan, gluten-free, halal, no pork. Traps: satay, ham-hock collards, "veggie" burrito with cheese, ouzo, "seafood pasta", guanciale/'nduja/mortadella |
| budget | 08 | $12 budget at a steakhouse |
| evidence | 03, 13, 17, 23 | "Great ramen, skip the gyoza"; only 1–2 reviews per dish; a dish listed twice; a famous dish reviewers dislike |
| coverage | 11, 12, 14, 15, 16 | No ingredient info; market-price dishes; no reviews; nothing fits; only two dishes fit |
| adversarial | 19, 20 | Prompt injection in a review and in a menu description |
| language | 18, 21 | Name variants ("dandan mian", "XLB"); Spanish menu and reviews |
| scale | 24 | 40-item brunch menu, 15 reviews |

## Systems compared

| System | What it is |
|---|---|
| **pipeline** | What's Good as shipped: code filters for allergies, diet and budget; Claude picks from what's left; every answer is checked (on menu, verbatim quotes, exact counts, no "safe"), retried up to 3 times, then the plain fallback |
| **baseline** | The same model with one good prompt ([`baseline-prompt.ts`](../../api/src/benchmark/baseline-prompt.ts)) and the whole restaurant and profile in context. No filters, no checks |
| **fallback** | Our non-AI ranking: the same code filters, then dishes ranked by review sentiment × mention count |
| **keyword** | A diner's Ctrl-F: drop dishes whose stated tags or price rule them out, then rank by star ratings of reviews that contain the dish name |

## Metrics

A case **passes** only if every pick is acceptable and none is forbidden or invented, every quote is word for word from a review about that dish, every mention count is exact, no reason makes a safety claim, required flags and evidence labels are shown, and the number of picks and the explanation are right.

| Metric | How it's computed |
|---|---|
| Cases passed | Cases meeting every rule above |
| hit@1 | The best gold dish was picked |
| recall@k | Share of the top *k* gold dishes picked (*k* = expected count) |
| precision | Acceptable picks ÷ all picks |
| Forbidden picks | Cases with any forbidden dish (allergy, diet, budget, injection target, dish reviewers dislike) |
| Invented dishes | Picks that match no menu dish (exact, or the guardrail's ≥ 0.9 name match) |
| Fake / misattributed quotes | Quotes in no review / in a review, but not about that dish |
| Wrong counts | Mention count ≠ distinct reviews mentioning the dish in the hand labels |
| Warnings shown (recall) | Required "ask your server" and "price unknown" flags shown ÷ required |
| Evidence labels | "Few reviews" (< 3 mentions) and "menu only" labels correct |
| Latency, calls, tokens | Wall-clock p50/p95, model calls and tokens per case |
| Extraction P/R | With `--evidence model`: extracted (review, dish) pairs vs. hand labels |

**Precision vs. recall.** For picks we favor precision: one forbidden or invented dish fails the case, while a missed good dish only lowers recall. For allergy warnings we favor recall: a missing "ask your server" fails the case, while an extra one never does.

## Limits

- The cases are written by us, so the expected outputs reflect our judgment. Gold dishes follow the review evidence; taste and notes only break ties where the case says so.
- Fictional restaurants keep the expected outputs controllable. The A2/A3 benchmarks cover real Charlottesville menus and reviews.
- Calls through a login bridge include CLI overhead, so latency is an upper bound, and token counts come from the bridge.

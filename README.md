# What's Good

**At the restaurant. Menu in hand. What should I order?**

Pick a restaurant, take a menu photo, or upload a menu photo or PDF. Get up to three dishes for your preferences, with stored prices and checked review evidence. Thin evidence and fallback rankings are labelled.

[Try the live app](https://whats-good.pages.dev/) · [How it works](#how-it-works) · [Run locally](#run-locally) · [Tests & metrics](#tests--metrics) · [Product validation](#product-validation)

## How it works

**Set allergies, diet, budget & taste → choose / scan → get picks → rate your meal**

![Architecture: Next.js frontend calls the Hono Worker, which uses D1, R2 and Claude; Apify supplies restaurant reviews.](docs/assets/architecture.svg)

| Frontend · [`web/`](web/) | Backend · [`api/src/`](api/src/) |
|---|---|
| Next.js static export → Cloudflare Pages | Hono routes → Cloudflare Workers |
| Restaurant search; shared profile and menu upload dialogs; results and meal ratings | Photo and PDF menu extraction; review collection and dish-mention mining |
| Photos resized to ≤2400px and converted to JPEG before upload | D1 stores structured records; R2 stores source files |
| One loading card while model picks load (the plain ranking is shown only if they fail); stale responses are ignored | Menu, restriction, budget, quote-attribution and distinct-review-count checks |
| Keyboard navigation, focus restoration and responsive layouts | Up to 3 validation attempts, then plain ranking without generated reasons/quotes |

Confirm allergies with your server; ingredient data can be incomplete. Failed menu/evidence replacements preserve previous usable data.

## Run locally

**Node.js 22+ · npm · Microsoft Edge**. Tests use isolated fixtures/mocked model calls; no keys needed. Local D1/R2 need no Cloudflare account.

```bash
npm ci
npm test                         # API + web unit/integration tests
npm run e2e -w web               # Builds the web app; runs Edge browser tests
```

<details>
<summary>Run the live app with your own keys</summary>

Set `ANTHROPIC_API_KEY`, `APIFY_TOKEN`, `PROFILE_TOKEN_SECRET` and `ADMIN_TOKEN` in the copied, git-ignored file (the last two are any random 16+ character strings):

```bash
cp api/.dev.vars.example api/.dev.vars
# After filling in the keys, terminal 1:
cd api
npx wrangler d1 migrations apply whats-good --local
npm run dev
```

```bash
# Terminal 2, from the repository root:
ADMIN_TOKEN=<same as api/.dev.vars> node scripts/seed-demo.mjs http://localhost:8787  # Fetches real data; uses your service limits
NEXT_PUBLIC_API_URL=http://localhost:8787 npm run dev -w web
```

Open **[localhost:3000](http://localhost:3000)**; API: **8787**.

</details>

<details>
<summary>Optional: use your own Claude Code or Codex login locally</summary>

Run `npm run bridge:claude -w api` for Claude Code (port 8790), or sign in with `codex login` and run `npm run bridge:codex -w api` for Codex (port 8791). Both servers can run together. The existing `npm run bridge -w api` command still starts Claude.

Select one in the ignored `api/.dev.vars`, then restart the API:

```dotenv
LLM_BRIDGE_PROVIDER=codex
LLM_BRIDGE_URL=http://127.0.0.1:8791
# Optional: pin an available model with LLM_BRIDGE_MODEL.
```

For Claude use `LLM_BRIDGE_PROVIDER=claude` and port 8790; an existing URL without a provider still selects Claude. Run `npm run bridge:check -w api -- --media` to test text/image/PDF inputs using the selected login. These local-only calls use your plan limits; reviews still need Apify. Reports record the provider/model and do not estimate API charges for subscription calls. See [local bridge setup and limits](docs/local-bridges.md).

</details>

## Tests & metrics

**733 automated cases** · **713/713 unit + integration passed** · **20/20 browser passed**

Measured **2026-12-01** · [Passing CI](https://github.com/krishpatel17/WhatsGood/actions/runs/46733732137)

This is the published main-branch measurement. Dual-bridge validation results are recorded in [the bridge guide](docs/local-bridges.md#validation-record).

| Layer | Cases | How / what it checks |
|---|---:|---|
| API | 660 | Vitest: routes, rollback/concurrency, evidence, SDK/bridge contracts, benchmarks and their scoring. Includes **workerd + D1 + R2** integration. |
| Web components | 53 | Vitest + Testing Library/jsdom: request races, storage, recovery, dialogs and keyboard behavior. |
| Browser | 20 | Playwright: diner flows, synthetic-image decoding/JPEG upload, focus, responsive layouts, visual comparisons. **Edge locally; Chromium in CI.** |

**CI on every push:** `npm ci` → tracked-text credential scan → tests + V8 coverage → production web build + browser tests → coverage artifacts. A failed check fails the job.

| V8 coverage | API | Web |
|---|---:|---:|
| Measured lines | **97.86%** | **92.16%** |
| Minimum lines / statements | 90% / 90% | 75% / 75% |
| Minimum functions / branches | 85% / 80% | 70% / 65% |

**Line coverage = executed ÷ eligible instrumented lines.** Scope: `api/src/**` except declarations; `web/components/**` + `web/lib/**`. Browser tests exercise Next page wiring separately. These percentages exclude CLI/root scripts: [coverage scope & limits](docs/test-review.md#coverage-scope-and-enforcement).

```bash
npm run coverage                 # Runs tests and enforces all coverage minimums
npm run typecheck -w api
npx tsc --noEmit --incremental false -p web/tsconfig.json
node scripts/metrics.mjs > docs/metrics.md  # Refresh counts; also runs suites and queries GitHub
```

**Reporting tags: 573 `[ai]` / 158 `[manual]`.** Reviewed follow-ups count as manual by team request; implementation used AI assistance. [Metrics](docs/metrics.md) · [Scenarios & attribution](docs/test-review.md)

## Product validation

**Alpha verdict: Invalidated.** Import missed its target despite passing software tests. [Full report](validation/REPORT.md)

| Experiment | Measure | Recorded result |
|---|---|---|
| **A1 · Sources exist** | At least 24 of 30 restaurants have readable menu sources | **PASS · 25/30** |
| **A2 · Import works** | At least 8/10 menus pass; pooled dish-accuracy bootstrap lower bound ≥90% | **FAIL · 5/10**, lower bound **64.8%** |
| **A3 · Reviews mention dishes** | At least 8/10 restaurants have ≥3 dishes with ≥3 matched review mentions each | **PASS · 9/10** |

**10 scored menus = 5 medium + 5 hard**, plus one easy demo. [Tiers fixed before importing](validation/a2-benchmark/manifest.json):

| Tier | Source-format rule | In the set |
|---|---|---:|
| Easy | Clean HTML menu with prices | 1 demo, unscored |
| Medium | Text PDF or long HTML menu with 60+ items | 3 PDFs + 2 long HTML |
| Hard | Image-only menu or JavaScript ordering page | 1 image menu + 4 ordering pages |

**Difficulty describes source format, not import success.** A menu passes with **≥95% correct names/prices, zero invented dishes, <120 seconds, no manual fixes**. Accuracy = correct name/price matches ÷ answer-key dishes; unmatched extractions count as invented.

Humans copy answer keys and independently spot-check 20%. Prompts are Git-tag frozen. Statistics: exact restaurant-level intervals and 10,000 restaurant-cluster bootstrap resamples. Photo scanning is outside A2.

Benchmark commands, service requirements and human-labelling steps: [reproduce A2/A3](validation/a2-benchmark/README.md). Acceptance criteria: [PLAN.md](PLAN.md).

### Recommendation benchmark

25 test dinners, each with a full menu, reviews, a diner profile and an expected answer: allergies, hidden pork, prompt injection, market prices, thin reviews. One forbidden, invented or misquoted pick fails the case. Run 2026-11-30, same Claude model for both AI systems:

| System | Cases passed |
|---|---:|
| **What's Good** (Claude picks, code checks every one) | **25/25** |
| No AI: review scores only (our fallback) | 24/25 |
| Chatbot with one good prompt | 11/25 |
| Keyword review search | 3/25 |

`npm run bench:recommend -w api` · [Results](validation/recommend-benchmark/REPORT.md) · [Cases & metrics](validation/recommend-benchmark/README.md) · [Summary](benchmark.md). Case 25 (pork in Italian dish words) failed until the word-list fix in 5545c9c, so it is no longer a blind test.

<details>
<summary>Deploy API + frontend</summary>

Create D1 and put its ID in `api/wrangler.toml`:

```bash
cd api
npx wrangler d1 create whats-good
# Set database_id in wrangler.toml, then:
npx wrangler r2 bucket create whats-good-menus
npx wrangler d1 migrations apply whats-good --remote
npx wrangler secret put ANTHROPIC_API_KEY
npx wrangler secret put APIFY_TOKEN
npx wrangler secret put PROFILE_TOKEN_SECRET   # e.g. openssl rand -base64 32
npx wrangler secret put ADMIN_TOKEN            # e.g. openssl rand -base64 32
# Optional, instead of or alongside ANTHROPIC_API_KEY: DeepSeek. Text goes to deepseek-chat; photo scans go to
# deepseek-flash (vision) unless ANTHROPIC_API_KEY is set. Text PDFs are read as text; scanned (picture-only)
# PDFs still need ANTHROPIC_API_KEY, since DeepSeek's chat API takes no PDF bytes.
npx wrangler secret put DEEPSEEK_API_KEY
npm run deploy
```

New restaurants from diners:

- Uploading a photo or PDF for a new restaurant sends one request (`POST /restaurants/scan` with `name` and the file in `photo`). The restaurant is kept only if its menu reads. A retake, a held menu, or an error removes it and its associated data. The backend also retains URL import endpoints for scripts.
- A diner's new restaurant stays out of the public list and search until an admin approves it. The diner who added it opens it by its link (`/results/?r=<id>`) as usual.
- Review queue (needs `ADMIN_TOKEN`):

```bash
API=https://whats-good-api.openheart.workers.dev
curl -s -H "X-Admin-Token: $ADMIN_TOKEN" $API/admin/restaurants/pending            # name, dishes, source, who added it
curl -s -X POST -H "X-Admin-Token: $ADMIN_TOKEN" $API/admin/restaurants/<id>/approve # list it
curl -s -X DELETE -H "X-Admin-Token: $ADMIN_TOKEN" $API/admin/restaurants/<id>       # reject: deletes it (unlisted ones only)
```

Access and cost limits (red-team findings 1 and 4):

- Creating a profile returns a key (`<profileId>.<HMAC signature>` under `PROFILE_TOKEN_SECRET`). The web app keeps it in the browser and sends it as `Authorization: Bearer …`. Profiles, ratings, dismissals, pending ratings and picks need the owner's key; profile IDs are never put in URLs. Without `PROFILE_TOKEN_SECRET` no profile can be created; rotating it signs every diner out.
- `X-Admin-Token: $ADMIN_TOKEN` is required to replace a restaurant's live menu (unless you added that restaurant), fetch or extract reviews, and read `/admin/audit`. With `ADMIN_TOKEN` unset those routes stay closed. `scripts/seed-demo.mjs` reads it from the `ADMIN_TOKEN` env var.
- Paid routes (picks, menu import/scan, review extraction) allow 20 requests per profile per hour and 60 per minute app-wide, and stop at a daily cap of 1,500 model calls and 25 Apify runs (override with the `DAILY_MODEL_CALL_CAP` / `DAILY_APIFY_RUN_CAP` vars). Each request has its own retry budget. PDFs must be real PDFs of at most 30 pages; review fetches ask Apify for at most 100 reviews. Over-limit requests get a 429 before any model or Apify call.

From the repository root, replace the API URL with your deployed Worker URL:

```bash
cd web
NEXT_PUBLIC_API_URL=https://whats-good-api.<your-account>.workers.dev npm run build
npx wrangler pages deploy out --project-name whats-good
```

Smoke check from the root: `node scripts/smoke.mjs <deployed-api-url>`.

</details>

**Explore:** [Product brief](PRODUCT.md) · [Design](DESIGN.md) · [Moat](moat.md) · [How we validate LLM output](validation.md) · [How good is it?](benchmark.md) · [Stories & protocol](PLAN.md) · [Prompts](api/src/prompts/) · [Validation tooling](api/src/validation/) · [Original pitch](readme-startupSelected.md)

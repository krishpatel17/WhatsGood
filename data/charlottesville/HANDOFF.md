# Charlottesville restaurant data — handoff

**State (2026-11-30):** **139 restaurants, every one with an active menu and reviews** (10,655 live dishes, 6,087 reviews, 4,551 dish mentions). The 60 restaurants with no verified menu or no reviews were removed from `seed.sql` (see below). Every active menu passed the dish-name check: each dish name is printed in the page text or, for PDF/image menus, in the local OCR text.

| | 2026-11-29 | 2026-11-30 |
|---|---|---|
| Restaurants in the seed | 199 | 139 |
| Restaurants with an active menu | 97 | 139 |
| Live dishes | 6,491 | 10,655 |
| Restaurants with reviews | 96 | 139 |
| Reviews / dish mentions | 4,834 / 3,298 | 6,087 / 4,551 |

Of the 43 menus added on 2026-11-30, 28 were read with Codex `gpt-6.2-sol` through the Codex bridge (medium effort) and the first 15 through the Claude login bridge, before the switch to Codex. All new reviews' dish mentions were extracted with `gpt-6.2-sol` (low effort). Apify credit for the billing cycle: $1.17 of the $3 cap.

## Files
- `seed.sql` — restaurants, menus, dishes, reviews, mentions exported from local D1 as `INSERT OR IGNORE INTO <table> VALUES(...)`, no `unistr()`. Loads into a fresh local D1 with all migrations, including `0011` (`restaurants.created_by` is NULL for these rows).
- `restaurants.json`, `retry-timeouts.json` — the original survey/OSM list (199, including the 60 removed) and the 2026-11-12 retry list.
- `api/scripts/menu-hunt.ts` — renders a list of restaurant sites and reports priced lines, menu links, PDF links, menu iframes and big images, for picking menu URLs by hand.
- `api/scripts/verified-import.ts` — imports hand-picked sources (`[{ id, name, sources: [url…] }]`) with `requireVerified: true`. Pages are rendered by `scripts/lib/deep-render.ts` (menu iframes such as SinglePlatform, Wix embeds; clicks menu tabs). PDFs/images are read by `scripts/lib/local-ocr.ts` (pdftotext + macOS Vision + tesseract), so their dish names can be checked; several files become one PDF; PDFs over 9 MB are redrawn as JPEG pages. `--dry` renders/OCRs without model calls. Skips restaurants that already have an active menu.
- `api/scripts/export-seed.py` — re-exports `seed.sql` from the local D1 sqlite file.
- `api/scripts/fetch-reviews.ts` — Apify reviews for restaurants with a menu and no reviews, then mentions.

Downloads: menu files are kept in memory or in a temp dir deleted right after OCR; PDF/image bytes are not written to the local R2 snapshot store (only rendered HTML is).

## Load it
```bash
npm ci
cd api && cp .dev.vars.example .dev.vars   # LLM_BRIDGE_* (or ANTHROPIC_API_KEY) and APIFY_TOKEN
npx wrangler d1 migrations apply whats-good --local
npx wrangler d1 execute whats-good --local --file=../data/charlottesville/seed.sql
```

## Re-running (from api/, `npm run dev` stopped so one process writes D1)
```bash
CODEX_BRIDGE_TIMEOUT_MS=600000 npm run bridge:codex          # long menus need more than the 120 s default
LLM_BRIDGE_URL=http://127.0.0.1:8791 LLM_BRIDGE_PROVIDER=codex LLM_BRIDGE_MODEL=gpt-6.2-sol \
  npx tsx --env-file-if-exists=.dev.vars scripts/verified-import.ts list.json 4
LLM_BRIDGE_URL=http://127.0.0.1:8791 LLM_BRIDGE_PROVIDER=codex LLM_BRIDGE_MODEL=gpt-6.2-sol \
  npx tsx --env-file-if-exists=.dev.vars scripts/fetch-reviews.ts 40 2 5
python3 -I scripts/export-seed.py .wrangler/state/v3/d1/miniflare-D1DatabaseObject/<id>.sqlite ../data/charlottesville/seed.sql
```

## Removed from the seed (60): no verified menu or no reviews
- **Held by the dish-name check:** Seoul Korean BBQ and Hotpot (OCR misses 6 small hotpot items, even at 400 dpi), The Melting Pot (item count 29 vs page 18), Mochiko (build-your-own page, 1 price).
- **No menu on the site, or only food photos:** Bang! (photos; Toast not taking orders), Ivy Inn, Akira Level, Carmello's, The Grill at Meadowcreek, Little Manila, Pi-Napo, Bambu, Hibachi Grill, Dillishus, Moge Tee, Royalty Eats ("coming soon"), Now and Zen, The Spot (student ordering app), Basta Pasta (Toast page empty), Ten (Heartland redirects to gift cards), Maizal, Inka Grill (inkagrill.pe shows categories, no dishes).
- **Blocked or dead:** Continental Divide and Popitos (bot check), Outback (403), Pizza Hut (blocks headless), Plaza Azteca (suspended), Marco & Luca Dumplings (parked domain), Tubby's (domain hijacked), Orzo (times out), I Am Thai (Toast 404), Tangerine's Kitchen (Toast 404); chain menu pages for Waffle House and Western Sizzlin' are 404 and Mission BBQ's has no dishes.
- **Source can't be tied to the Charlottesville location:** Lazeez (SpotOn page is Richmond), Kyoto and Mariscos El Barco (SinglePlatform pages without an address).
- **No website or ordering page found:** 7 Days Jr. Deli, Bar Tomas, Beijing Station, Bento Sushi, Brazos Tacos (IX), Brown's, Currylicious, Deen's Bistro, El Ciruelo, Guadalajara (Town and Country, Greenbrier), Jak 'n' Jil, Korner, Kuma, La Michoacana, Mission BBQ, Poke Sushi Bowl ×2, Riverside Lunch, Six Ko, Thai '99 II, The Castle, Vita Nova, Waffle House, Western Sizzlin'. Only delivery aggregators (Uber Eats, Grubhub/allmenus) list most of these.
- Oakhurst Inn had a menu but no Google Maps link, so no reviews.

Delivery-app listings (Uber Eats, Grubhub/allmenus) exist for some of these but were not used: they can be stale and show delivery prices.

Production D1 is untouched. To load there: `npx wrangler d1 execute whats-good --remote --file=../data/charlottesville/seed.sql` (only when the team agrees).

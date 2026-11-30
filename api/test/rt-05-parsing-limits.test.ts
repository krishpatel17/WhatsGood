// Red-team finding 5: slow HTML parsing, oversized text and unpaginated search.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { createApp } from "../src/app";
import { htmlToText, MAX_HTML_CHARS, STRUCTURED_DATA_HEADING } from "../src/menu/fetcher";
import { namesNotInSource } from "../src/menu/validate";
import { createRestaurant } from "../src/restaurants/repo";
import { searchRestaurants } from "../src/restaurants/search";
import { MAX_JSON_BODY_BYTES, MAX_NAME_CHARS, MAX_PAGE_SIZE, MAX_QUERY_CHARS } from "../src/http/input";
import { testDb } from "./helpers/db";
import { easyMenu } from "./fixtures/menus";
import { asAdmin, authDeps } from "./helpers/auth";

const html = readFileSync(import.meta.dirname + "/fixtures/menu-easy.html", "utf8");

/** The regex stripper this replaced, kept to show the new parser gives the same text on well-formed pages. */
function legacyHtmlToText(page: string): string {
  const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', "#39": "'", apos: "'", nbsp: " " };
  const jsonLd = [...page.matchAll(/<script[^>]*type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi)].map((m) => m[1].trim());
  const text = page
    .replace(/<!--[\s\S]*?-->/g, " ")
    .replace(/<(script|style|noscript|svg)[\s\S]*?<\/\1>/gi, " ")
    .replace(/<\/?(p|div|section|article|li|ul|ol|h[1-6]|br|tr|td|th|table|header|footer|nav|span)[^>]*>/gi, "\n")
    .replace(/<[^>]+>/g, " ")
    .replace(/&(#?\w+);/g, (m, e) => ENTITIES[e] ?? m)
    .split("\n").map((l) => l.replace(/\s+/g, " ").trim()).filter(Boolean).join("\n");
  return jsonLd.length ? `${text}${STRUCTURED_DATA_HEADING}${jsonLd.join("\n")}` : text;
}

const timed = <T>(fn: () => T) => {
  const start = performance.now();
  const value = fn();
  return { value, ms: performance.now() - start };
};

describe("RT-05 linear-time HTML to text", () => {
  it("[ai] gives the same text as the old stripper on the menu fixture, so every dish name is still in the source", () => {
    const text = htmlToText(html);
    expect(text).toBe(legacyHtmlToText(html));
    expect(namesNotInSource(easyMenu.dishes, text)).toEqual([]);
  });

  it("[ai] keeps visible text, block line breaks, entities and JSON-LD; drops scripts, styles, svg and comments", () => {
    const page = `<!doctype html><html><head><style>.x{color:red}</style><script>var a = "<p>hidden</p>";</script>
      <script type="application/ld+json">{"@type":"Menu","name":"Dinner"}</script></head>
      <body><!-- secret --><h1>Pho &amp; Noodles</h1><ul><li>Beef Pho <b>$12</b></li><li>Fish &lt;3 Chips</li></ul>
      <svg><text>icon</text></svg><noscript>enable js</noscript><p>Tea < $3 &bogus; &nbsp;ok</p></body></html>`;
    const text = htmlToText(page);
    // The old stripper read "< $3 ... </p" as one tag and lost the price; a lone "<" is text now.
    expect(legacyHtmlToText(page)).not.toContain("$3");
    expect(text).toContain("Pho & Noodles\nBeef Pho $12\nFish <3 Chips");
    expect(text).toContain("Tea < $3 &bogus; ok");
    expect(text).not.toMatch(/hidden|color:red|secret|icon|enable js/);
    expect(text.endsWith(`${STRUCTURED_DATA_HEADING}{"@type":"Menu","name":"Dinner"}`)).toBe(true);
  });

  it.each([
    ["unclosed scripts", "<script>".repeat(200_000)],
    ["unclosed script tags", "<script ".repeat(200_000)],
    ["unclosed comments", "<!--".repeat(400_000)],
    ["tags that never close", "<div a=1 ".repeat(200_000)],
    ["unclosed styles after text", "Beef Pho $12 " + "<style x>".repeat(150_000)],
    ["lone angle brackets", "a < b ".repeat(300_000)],
    ["unterminated entities", "&amp".repeat(400_000)],
    ["deep nesting", "<div><span>".repeat(150_000) + "Noodles" + "</span></div>".repeat(150_000)],
  ])("[ai] broken HTML with %s (about 1.6 MB) finishes in well under a second", (_name, page) => {
    const { value, ms } = timed(() => htmlToText(page));
    expect(typeof value).toBe("string");
    expect(ms).toBeLessThan(1000);
  });

  it("[ai] the old stripper is the slow one: same broken input, new parser is at least 10x faster", () => {
    const page = "<script>".repeat(4000) + "x";
    const old = timed(() => legacyHtmlToText(page)).ms;
    const now = timed(() => htmlToText(page)).ms;
    expect(now * 10).toBeLessThan(Math.max(old, 10));
  });

  it("[ai] an unclosed script hides the rest of the page instead of leaking code into menu text", () => {
    expect(htmlToText("<p>Pad Thai $11</p><script>alert('<b>x</b>')")).toBe("Pad Thai $11");
  });

  it("[ai] caps page HTML at MAX_HTML_CHARS before parsing", () => {
    const page = "<p>Dish</p>" + "a".repeat(MAX_HTML_CHARS) + "<p>Past the cap</p>";
    const text = htmlToText(page);
    expect(text).toContain("Dish");
    expect(text).not.toContain("Past the cap");
  });
});

describe("RT-05 request size caps and paginated search", () => {
  const app = (db = testDb()) => ({ db, app: createApp({ ...authDeps, db }) });
  const postJson = (a: ReturnType<typeof createApp>, path: string, body: string) =>
    a.request(path, { method: "POST", headers: asAdmin({ "content-type": "application/json" }), body });

  it("[ai] a 3 MB restaurant name is rejected fast with 413 before it is parsed or stored", async () => {
    const { db, app: a } = app();
    const start = performance.now();
    const res = await postJson(a, "/restaurants", JSON.stringify({ name: "x".repeat(3 * 1024 * 1024), address: "1 Main St" }));
    expect(res.status).toBe(413);
    expect(((await res.json()) as { error: string }).error).toMatch(/too large/i);
    expect(performance.now() - start).toBeLessThan(1000);
    expect((await db.prepare("SELECT COUNT(*) AS n FROM restaurants").first<{ n: number }>())!.n).toBe(0);
  });

  it("[ai] a body under the byte cap but with an over-long name, address or area gets a clear 400", async () => {
    const { app: a } = app();
    const long = "x".repeat(MAX_NAME_CHARS + 1);
    expect(MAX_NAME_CHARS * 10).toBeLessThan(MAX_JSON_BODY_BYTES);
    for (const body of [{ name: long, address: "A" }, { name: "A", address: "x".repeat(301) }, { name: "A", address: "B", area: "x".repeat(81) }]) {
      const res = await postJson(a, "/restaurants", JSON.stringify(body));
      expect(res.status).toBe(400);
      expect(((await res.json()) as { error: string }).error).toMatch(/at most \d+ characters/);
    }
    expect((await postJson(a, "/restaurants", JSON.stringify({ name: "x".repeat(MAX_NAME_CHARS), address: "A" }))).status).toBe(201);
  });

  it("[ai] JSON bodies on every write route are capped, photo uploads get the larger upload cap", async () => {
    const { app: a } = app();
    const big = JSON.stringify({ padding: "x".repeat(MAX_JSON_BODY_BYTES) });
    for (const path of ["/profiles", "/restaurants/r1/recommend", "/restaurants/r1/menu", "/recommendations/x/rating"]) {
      expect((await postJson(a, path, big)).status).toBe(413);
    }
    expect((await a.request("/profiles/p1", { method: "PATCH", headers: { "content-type": "application/json" }, body: big })).status).toBe(413);
    // A 200 KB photo is over the JSON cap but must still reach the scan route (404: no such restaurant).
    const form = new FormData();
    form.append("photo", new File([new Uint8Array(200 * 1024)], "menu.jpg", { type: "image/jpeg" }));
    expect((await a.request("/restaurants/none/scan", { method: "POST", headers: asAdmin(), body: form })).status).toBe(404);
  });

  it("[ai] search stays fast when an old row already holds a 3 MB name, and over-long queries get 400", async () => {
    const rows = [{ name: "Pho 79" }, { name: "x".repeat(3 * 1024 * 1024) }];
    const { value, ms } = timed(() => searchRestaurants(rows, "pho"));
    expect(value).toEqual([{ name: "Pho 79" }]);
    expect(ms).toBeLessThan(1000);
    const res = await app().app.request(`/restaurants?q=${"a".repeat(MAX_QUERY_CHARS + 1)}`);
    expect(res.status).toBe(400);
    expect(((await res.json()) as { error: string }).error).toMatch(/at most 100/);
  });

  it("[ai] restaurant listing and search are paginated with limit, offset, total and nextOffset", async () => {
    const db = testDb();
    for (let i = 0; i < 5; i++) await createRestaurant(db, { id: `r${i}`, name: `Noodle Bar ${i}`, address: "Main" });
    const a = createApp({ db });
    const get = async (qs: string) => {
      const res = await a.request(`/restaurants${qs}`);
      return { status: res.status, body: (await res.json()) as { results: { id: string }[]; total: number; nextOffset: number | null; suggest?: string; error?: string } };
    };
    const first = await get("?limit=2");
    expect(first.body).toMatchObject({ total: 5, limit: 2, offset: 0, nextOffset: 2 });
    expect(first.body.results).toHaveLength(2);
    const last = await get("?q=noodle&limit=2&offset=4");
    expect(last.body).toMatchObject({ total: 5, nextOffset: null });
    expect(last.body.results).toHaveLength(1);
    const all = await get("");
    expect(all.body.results).toHaveLength(5);
    expect(all.body.suggest).toBeUndefined();
    expect((await get("?q=zzzzzz")).body).toMatchObject({ results: [], total: 0, suggest: "scan_menu" });
    for (const bad of ["?limit=0", `?limit=${MAX_PAGE_SIZE + 1}`, "?limit=-1", "?offset=abc", "?limit=2.5"]) {
      const res = await get(bad);
      expect(res.status, bad).toBe(400);
      expect(res.body.error).toMatch(/limit/);
    }
  });
});

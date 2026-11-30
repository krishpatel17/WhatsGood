// Local only: looks for a restaurant's real menu starting from its website, for picking menu URLs
// by hand before scripts/bulk-import.ts. Renders each page in headless Chromium, clicks menu tabs,
// and reports what it found: priced lines, menu links, PDF links, menu iframes and large images.
// Nothing is downloaded or kept; the browser only reads the pages.
//   npx tsx scripts/menu-hunt.ts <list.json> [concurrency] > report.json
// list.json: [{ name, url }]
import { readFileSync } from "node:fs";
import { chromium, type Page } from "playwright-core";
import { htmlToText } from "../src/menu/fetcher";

type Item = { name: string; url: string };
const [listPath, conc = "4"] = process.argv.slice(2);
const list: Item[] = JSON.parse(readFileSync(listPath, "utf8"));
const USER_AGENT = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36";
const PRICE = /\$\s?\d{1,3}(\.\d{2})?|\b\d{1,3}\.\d{2}\b/g;
const MENU_WORD = /menu|food|dinner|lunch|brunch|eat|carta|order/i;
const MENU_HOSTS = /toasttab|square\.site|squareup|chownow|clover|popmenu|bentobox|spoton|skytab|menufy|beyondmenu|hrpos|order\.online|menusifu|grubhub|doordash|ubereats|olo\.com|singleplatform|allmenus|menupages|wixstatic|squarespace-cdn|images\.squarespace/i;

const prices = (html: string) => (htmlToText(html).match(PRICE) ?? []).length;

async function scroll(page: Page) {
  for (let i = 0; i < 25; i++) {
    const done = await page.evaluate("(window.scrollBy(0, window.innerHeight * 0.8), window.scrollY + window.innerHeight >= document.documentElement.scrollHeight - 2)");
    await page.waitForTimeout(300);
    if (done) break;
  }
}

async function inspect(page: Page, url: string) {
  const res = await page.goto(url, { waitUntil: "domcontentloaded", timeout: 30_000 });
  await page.waitForTimeout(5_000);
  await scroll(page);
  const html = await page.content();
  const found = (await page.evaluate(`(() => {
    const abs = (u) => { try { return new URL(u, location.href).href } catch { return null } };
    const links = [...document.querySelectorAll("a[href]")].map((a) => ({ text: (a.innerText || a.getAttribute("aria-label") || "").trim().slice(0, 60), href: abs(a.getAttribute("href")) })).filter((l) => l.href);
    const iframes = [...document.querySelectorAll("iframe[src]")].map((f) => abs(f.getAttribute("src"))).filter(Boolean);
    const images = [...document.querySelectorAll("img")].filter((i) => i.naturalWidth * i.naturalHeight >= 500000).map((i) => ({ src: i.currentSrc || i.src, w: i.naturalWidth, h: i.naturalHeight, alt: (i.alt || "").slice(0, 60) }));
    const tabs = [...document.querySelectorAll("button, [role=tab], a[href^='#']")].map((b) => (b.innerText || "").trim()).filter((t) => t && t.length < 40);
    return { links, iframes, images, tabs };
  })()`)) as { links: { text: string; href: string }[]; iframes: string[]; images: { src: string; w: number; h: number; alt: string }[]; tabs: string[] };
  const site = new URL(page.url()).hostname.replace(/^www\./, "");
  const menuLinks = [...new Map(found.links
    .filter((l) => /\.pdf($|\?)/i.test(l.href) || MENU_HOSTS.test(l.href) || (MENU_WORD.test(l.text + " " + new URL(l.href).pathname) && new URL(l.href).hostname.replace(/^www\./, "") === site))
    .map((l) => [l.href.replace(/#.*$/, ""), l.text])).entries()].map(([href, text]) => ({ href, text }));
  return {
    status: res?.status() ?? 0,
    finalUrl: page.url(),
    prices: prices(html),
    textSample: htmlToText(html).slice(0, 300).replace(/\n/g, " | "),
    menuLinks: menuLinks.slice(0, 25),
    iframes: found.iframes.filter((f) => !/google|youtube|facebook|recaptcha|instagram|vimeo/i.test(f)),
    images: found.images.slice(0, 10),
    tabs: [...new Set(found.tabs.filter((t) => MENU_WORD.test(t) || /appetizer|entree|starter|dessert|drink|special|sushi|pizza|taco|noodle|curry/i.test(t)))].slice(0, 20),
  };
}

const browser = await chromium.launch();
const out: Record<string, unknown>[] = [];
let next = 0;
async function worker() {
  while (next < list.length) {
    const item = list[next++];
    const page = await browser.newPage({ userAgent: USER_AGENT });
    try {
      out.push({ name: item.name, url: item.url, ...(await inspect(page, item.url)) });
    } catch (e) {
      out.push({ name: item.name, url: item.url, error: (e as Error).message.slice(0, 120) });
    } finally {
      await page.close();
    }
    console.error(`${out.length}/${list.length} ${item.name}`);
  }
}
await Promise.all(Array.from({ length: Number(conc) }, worker));
await browser.close();
console.log(JSON.stringify(out, null, 1));

// Local only: renders a JavaScript menu page the way a reader sees it, for bulk imports.
// Beyond playwrightRender it reads menu iframes (SinglePlatform, Wix HTML embeds, ordering widgets)
// and clicks menu tabs ("Lunch", "Dinner", "Appetizers"...) so lazily drawn sections are captured.
// The result is the visible text of every state as simple HTML, one line per paragraph.
// Bot-protected pages (HTTP 4xx, CAPTCHA pages) are reported as failures, never worked around.
import { type Browser, chromium, type Frame, type Page } from "playwright-core";

const USER_AGENT = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36";
const TAB_WORDS = /\b(menu|lunch|dinner|brunch|breakfast|dessert|appetizers?|starters?|entr[eé]es?|mains?|sides?|salads?|soups?|sushi|rolls?|noodles?|rice|curr(y|ies)|pizzas?|pasta|tacos?|burritos?|sandwich(es)?|burgers?|wings|specials?|kids|vegetarian|vegan|bowls?|ramen|seafood|chicken|beef|pork|small plates|large plates|happy hour|all day|food)\b/i;
const NOT_TABS = /order|cart|sign|log ?in|gift|reserv|book|close|open menu|career|job|contact|about|location|cater|account|checkout|delivery|pickup|subscribe|accessib|cookie|privacy|drink|wine|beer|cocktail|bar menu|beverage/i;
const SKIP_FRAMES = /google|youtube|facebook|recaptcha|hcaptcha|instagram|vimeo|stripe|doubleclick|rokt|optimizely|cookiebot|demdex|adsrvr|kaptcha|chat-widget|resy/i;
const BLOCKED_TEXT = /verify you are human|are you a robot|press (and|&) hold|access denied|attention required|checking your browser|unusual traffic/i;

const VISIBLE_TEXT = "document.body ? document.body.innerText : ''";

async function settle(page: Page, ms: number) {
  await page.waitForTimeout(ms);
  for (let i = 0; i < 40; i++) {
    const done = await page.evaluate("(window.scrollBy(0, window.innerHeight * 0.8), window.scrollY + window.innerHeight >= document.documentElement.scrollHeight - 2)").catch(() => true);
    await page.waitForTimeout(350);
    if (done) break;
  }
}

async function frameTexts(page: Page): Promise<string[]> {
  const out: string[] = [];
  for (const frame of page.frames()) {
    if (frame === page.mainFrame() || SKIP_FRAMES.test(frame.url()) || !/^https?:/.test(frame.url())) continue;
    const text = await (frame as Frame).evaluate(VISIBLE_TEXT).catch(() => "");
    if (typeof text === "string" && text.trim()) out.push(text);
  }
  return out;
}

/** Lines of every snapshot, in order; a line with words already seen in an earlier snapshot is dropped with its trailing price lines. */
export function mergeSnapshots(snapshots: string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  snapshots.forEach((snap, n) => {
    const mine = new Set<string>();
    let keep = true;
    for (const raw of snap.split("\n")) {
      const line = raw.replace(/\s+/g, " ").trim();
      if (!line) continue;
      const wordy = (line.match(/\p{L}/gu) ?? []).length >= 4;
      if (wordy) keep = n === 0 || !seen.has(line);
      if (keep) out.push(line);
      if (wordy) mine.add(line);
    }
    for (const l of mine) seen.add(l);
  });
  return out;
}

const escapeHtml = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

export type DeepRender = ((url: string) => Promise<{ html: string; finalUrl: string; text: string }>) & { close: () => Promise<void> };

export function deepRender(opts: { timeoutMs?: number; settleMs?: number; maxTabs?: number } = {}): DeepRender {
  const { timeoutMs = 90_000, settleMs = 6_000, maxTabs = 14 } = opts;
  let browser: Promise<Browser> | null = null;
  const render = (async (url: string) => {
    browser ??= chromium.launch();
    const page = await (await browser).newPage({ userAgent: USER_AGENT, viewport: { width: 1280, height: 1000 } });
    try {
      const res = await page.goto(url, { waitUntil: "domcontentloaded", timeout: timeoutMs });
      if (res && res.status() >= 400) throw new Error(`HTTP ${res.status()}`);
      await settle(page, settleMs);
      const first = String(await page.evaluate(VISIBLE_TEXT));
      if (BLOCKED_TEXT.test(first.slice(0, 2000)) && first.length < 3000) throw new Error("blocked by bot protection");
      const snapshots = [first, ...(await frameTexts(page))];
      const start = page.url();
      // Tabs: buttons and links that switch the menu in place.
      const labels = (await page.evaluate(`[...document.querySelectorAll("[role=tab], button, a[href^='#'], a[href=''], li[class*=tab], div[class*=tab]")]
        .filter((e) => e.offsetParent !== null).map((e) => (e.innerText || "").trim()).filter((t) => t && t.length <= 40 && !t.includes("\\n"))`)) as string[];
      const tabs = [...new Set(labels)].filter((t) => TAB_WORDS.test(t) && !NOT_TABS.test(t)).slice(0, maxTabs);
      for (const label of tabs) {
        try {
          await page.getByText(label, { exact: true }).first().click({ timeout: 3_000 });
          await page.waitForTimeout(1_500);
          if (page.url().split("#")[0] !== start.split("#")[0]) {
            await page.goBack({ waitUntil: "domcontentloaded", timeout: timeoutMs }).catch(() => {});
            await page.waitForTimeout(1_500);
            continue;
          }
          await settle(page, 0);
          snapshots.push(String(await page.evaluate(VISIBLE_TEXT)), ...(await frameTexts(page)));
        } catch {
          // A label that can't be clicked is not a tab.
        }
      }
      const lines = mergeSnapshots(snapshots);
      const html = `<html><body>${lines.map((l) => `<p>${escapeHtml(l)}</p>`).join("")}</body></html>`;
      return { html, finalUrl: page.url(), text: lines.join("\n") };
    } finally {
      await page.close();
    }
  }) as DeepRender;
  render.close = async () => {
    if (browser) await (await browser).close();
  };
  return render;
}

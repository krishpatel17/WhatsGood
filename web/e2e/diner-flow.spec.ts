import { expect, test } from "@playwright/test";
import { mockApi, TOKEN } from "./mock-api";

test.describe("US-14 Results screen", () => {
  test("[ai] T2 e2e: the results page has no horizontal scroll at 375 px", async ({ page }) => {
    await page.setViewportSize({ width: 375, height: 812 });
    await mockApi(page);
    await page.goto("/results/?r=r1");
    await expect(page.getByTestId("pick-card").first()).toBeVisible();
    await expect(page.getByText("The most-praised dish here, and you like it spicy.")).toBeVisible();
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    expect(overflow).toBeLessThanOrEqual(0);
  });

  test("[ai] T3 e2e: only the loading card shows while the LLM works, then its picks replace it", async ({ page }) => {
    await mockApi(page, { recommendDelayMs: 1500 });
    await page.goto("/results/?r=r1");
    await expect(page.getByTestId("ai-progress")).toBeVisible();
    await expect(page.getByText("Finding the best picks for you")).toBeVisible();
    // The plain ranking is fetched as a backup but never shown as interim dishes.
    await expect(page.getByTestId("pick-card")).toHaveCount(0);
    await expect(page.getByTestId("results")).toHaveCount(0);
    await expect(page.getByTestId("results")).toHaveAttribute("data-mode", "llm", { timeout: 5000 });
    await expect(page.getByTestId("ai-progress")).toHaveCount(0);
    await expect(page.getByText("Best dan dan noodles in town")).toBeVisible();
    await expect(page.getByText("Ask your server about ingredients")).toBeVisible();
  });
});

test.describe("US-02 Pick the restaurant I'm at", () => {
  test("[ai] T3 e2e: searching for an unknown name shows the scan-menu option", async ({ page }) => {
    await mockApi(page);
    await page.goto("/");
    await page.getByRole("searchbox", { name: "Restaurant name" }).fill("zzz unknown diner");
    await expect(page.getByRole("link", { name: /Scan the menu/ })).toBeVisible();
    await page.getByRole("searchbox", { name: "Restaurant name" }).fill("noodle");
    await expect(page.getByRole("link", { name: /Test Noodle House/ })).toBeVisible();
  });
});

test.describe("US-15 Rate my meal", () => {
  test("[ai] T3 e2e: the rate flow completes in 3 taps", async ({ page }) => {
    let rating: unknown = null;
    await mockApi(page, { onRating: (b) => (rating = b) });
    await page.goto("/rate/?rec=rec1");
    await page.getByRole("button", { name: "Dan Dan Noodles" }).click(); // tap 1: which dish
    await page.getByRole("button", { name: "4 stars" }).click(); // tap 2: rating
    await page.getByRole("button", { name: "Submit" }).click(); // tap 3: submit
    await expect(page.getByText("Thanks! Your rating helps the next diner.")).toBeVisible();
    expect(rating).toEqual({ dishId: "d1", rating: 4 });
  });
});

test.describe("RT-01 profile key", () => {
  test("[ai] e2e: every profile call sends the key, public reads send none, and no URL carries the profile ID", async ({ page }) => {
    const seen: { path: string; search: string; auth: string | undefined }[] = [];
    await mockApi(page, { onRequest: (url, auth) => seen.push({ path: url.pathname, search: url.search, auth }) });
    await page.goto("/results/?r=r1");
    await expect(page.getByTestId("results")).toHaveAttribute("data-mode", "llm");
    expect(seen.map((r) => r.path)).toEqual(expect.arrayContaining(["/profiles/p1", "/restaurants/r1/fallback", "/restaurants/r1/recommend", "/restaurants/r1"]));
    // Public reads (the list, one restaurant) go out as plain GETs, so the browser needs no CORS preflight for them.
    const isPublic = (path: string) => path === "/restaurants" || /^\/restaurants\/[^/]+$/.test(path);
    for (const r of seen) {
      expect(r.auth, r.path).toBe(isPublic(r.path) ? undefined : `Bearer ${TOKEN}`);
      expect(r.search).not.toContain("profileId");
    }
  });
});

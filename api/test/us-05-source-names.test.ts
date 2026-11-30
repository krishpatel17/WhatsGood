import { describe, expect, it } from "vitest";
import { PDFDocument } from "pdf-lib";
import { importFailureMessage, importMenu, UNVERIFIED } from "../src/menu/import";
import { namesNotInSource, validateMenu } from "../src/menu/validate";
import { createRestaurant } from "../src/restaurants/repo";
import { testDb } from "./helpers/db";
import { mockLlm } from "./helpers/llm";
import { fakeFetch, memoryBlobs } from "./helpers/blobs";

// Red-team finding 3 (snapshot d31c308): imports could accept dishes the source never printed.
const page = "Starters\nPork Dumplings $9\nBlistered Shishito Peppers $8\nMains\nTacos al Pastor & Rice $14\nShrimp w/ Grits $18";
const dish = (name: string) => ({ name, section: "Mains", price: 10, description: null, tags: [] });

describe("US-05 Validate imported menus: dish names must be printed in the source", () => {
  it("[ai] unit: names printed on the page pass, despite case, punctuation, order, plurals and filler words", () => {
    const names = ["PORK DUMPLINGS", "Blistered Shishito Pepper", "Taco al Pastor and Rice", "Shrimp with Grits", "Grits, Shrimp"];
    expect(namesNotInSource(names.map((name) => ({ name })), page)).toEqual([]);
  });

  it("[ai] unit: a name with any word the page never prints is reported", () => {
    const names = ["Lobster Roll", "Pork Dumplings (Steamed)", "Pork Dumplings", "Truffle Fries"];
    expect(namesNotInSource(names.map((name) => ({ name })), page)).toEqual(["Lobster Roll", "Pork Dumplings (Steamed)", "Truffle Fries"]);
  });

  it("[ai] unit: the validation error names the invented dishes and caps the list", () => {
    const invented = Array.from({ length: 10 }, (_, i) => dish(`Invented Dish ${i}`));
    const { errors } = validateMenu(null, page)({ dishes: [dish("Pork Dumplings"), ...invented] });
    expect(errors).toHaveLength(1);
    expect(errors[0]).toMatch(/^10 dish name\(s\) are not printed in the source: "Invented Dish 0"/);
    expect(errors[0]).toContain("and 2 more");
    expect(validateMenu(null, page)({ dishes: [dish("Pork Dumplings")] }).errors).toEqual([]);
    // Without page text (a photo or PDF), there is nothing to check names against.
    expect(validateMenu(null, null)({ dishes: invented }).errors).toEqual([]);
  });

  it("[ai] integration: an invented dish is fed back to the model, and a corrected menu imports", async () => {
    const db = testDb();
    await createRestaurant(db, { id: "r1", name: "Shishito House", address: "1 Main St" });
    const html = page.split("\n").map((l) => `<p>${l}</p>`).join("");
    const real = ["Pork Dumplings", "Blistered Shishito Peppers", "Tacos al Pastor & Rice", "Shrimp w/ Grits"].map(dish);
    const llm = mockLlm([{ dishes: [...real.slice(0, 3), dish("Lobster Roll")] }, { dishes: real }]);
    const result = await importMenu({ db, blobs: memoryBlobs(), llm, fetch: fakeFetch({ "https://shishito.example/menu": { body: html, contentType: "text/html" } }) }, { restaurantId: "r1", url: "https://shishito.example/menu" });
    expect(result).toMatchObject({ status: "active", attempts: 2, dishCount: 4, verified: true });
    expect(JSON.stringify(llm.calls[1].messages)).toContain('\\"Lobster Roll\\"');
  });

  describe("requireVerified (bulk imports)", () => {
    const pdfImport = async (requireVerified: boolean | undefined) => {
      const doc = await PDFDocument.create();
      doc.addPage([400, 400]).drawText("Menu");
      const db = testDb();
      await createRestaurant(db, { id: "r1", name: "PDF Place", address: "1 Main St" });
      const llm = mockLlm([{ dishes: [dish("Pork Dumplings")] }]);
      const fetch = fakeFetch({ "https://pdf.example/menu.pdf": { body: await doc.save(), contentType: "application/pdf" } });
      return importMenu({ db, blobs: memoryBlobs(), llm, fetch }, { restaurantId: "r1", url: "https://pdf.example/menu.pdf", requireVerified });
    };

    it("[ai] integration: a PDF menu, which has no page text to check, is held for review when verification is required", async () => {
      const result = await pdfImport(true);
      expect(result).toMatchObject({ status: "needs_review", verified: false, dishCount: 1 });
      expect(result.failures.at(-1)).toEqual([UNVERIFIED]);
      expect(importFailureMessage(result.failures)).toContain("held for review");
    });

    it("[ai] integration: the app's own import keeps PDF menus working, marked unverified", async () => {
      expect(await pdfImport(undefined)).toMatchObject({ status: "active", verified: false, dishCount: 1 });
    });
  });
});

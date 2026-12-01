import { describe, expect, it } from "vitest";
import { PDFDocument } from "pdf-lib";
import { importMenu, MIN_OCR_LETTERS, type Ocr, ocrText, UNVERIFIED } from "../src/menu/import";
import { createRestaurant } from "../src/restaurants/repo";
import { testDb } from "./helpers/db";
import { mockLlm } from "./helpers/llm";
import { fakeFetch, memoryBlobs } from "./helpers/blobs";
import { easyMenu } from "./fixtures/menus";

// Bulk imports hold PDF and image menus because their dish names can't be checked against page text
// (red-team finding 3). A local OCR step supplies that text, so a legible PDF or image menu can be checked.
const printed = "NOODLES\nDan Dan Noodles 14\nCumin Lamb Noodles (Spicy) 16.50\nGarlic Bok Choy Noodles 12\nDUMPLINGS\nPork Dumplings 9\nVegetable Dumplings 8";
const PDF_URL = "https://pdf.example/menu.pdf";
const PAGE = "https://dumplings.example/menu";
const IMAGE = "https://cdn.example/menu-big.png";
const imagePage = `<html><body><h1>Menu</h1><img src="${IMAGE}"></body></html>`;

async function pdfBytes() {
  const doc = await PDFDocument.create();
  doc.addPage([400, 400]).drawText("Menu");
  return doc.save();
}

async function setup() {
  const db = testDb();
  await createRestaurant(db, { id: "r1", name: "Dumpling Place", address: "1 Main St" });
  return db;
}

async function pdfImport(ocr: Ocr | undefined, responses: unknown[] = [easyMenu]) {
  const db = await setup();
  const llm = mockLlm(responses);
  const fetch = fakeFetch({ [PDF_URL]: { body: await pdfBytes(), contentType: "application/pdf" } });
  const result = await importMenu({ db, blobs: memoryBlobs(), llm, fetch, ocr }, { restaurantId: "r1", url: PDF_URL, requireVerified: true });
  return { result, llm };
}

describe("US-05 Validate imported menus: OCR text makes PDF and image menus checkable", () => {
  it("[ai] unit: OCR text counts only when it has enough letters to check names against", async () => {
    const enough = "a".repeat(MIN_OCR_LETTERS);
    expect(await ocrText(undefined, new Uint8Array(), "image/png")).toBeNull();
    expect(await ocrText(async () => enough, new Uint8Array(), "image/png")).toBe(enough);
    expect(await ocrText(async () => `${"a".repeat(MIN_OCR_LETTERS - 1)} 123 $$$`, new Uint8Array(), "image/png")).toBeNull();
    expect(await ocrText(async () => null, new Uint8Array(), "image/png")).toBeNull();
    expect(await ocrText(async () => { throw new Error("OCR crashed"); }, new Uint8Array(), "image/png")).toBeNull();
  });

  it("[ai] integration: a PDF whose OCR text prints every dish goes live, marked verified", async () => {
    const seen: string[] = [];
    const { result } = await pdfImport(async (_bytes, type) => (seen.push(type), printed));
    expect(result).toMatchObject({ status: "active", verified: true, dishCount: 5 });
    expect(seen).toEqual(["application/pdf"]);
  });

  it("[ai] integration: a dish the OCR text never prints is fed back, and a menu that keeps it is held", async () => {
    const invented = { dishes: [...easyMenu.dishes, { name: "Lobster Roll", section: "Mains", price: 30, description: null, tags: [] }] };
    const { result, llm } = await pdfImport(async () => printed, [invented, invented, invented]);
    expect(result).toMatchObject({ status: "needs_review", verified: true });
    expect(llm.calls).toHaveLength(3);
    expect(result.failures.at(-1)?.[0]).toContain('"Lobster Roll"');
  });

  it("[ai] integration: a PDF the OCR can't read is still held as unverified", async () => {
    const { result } = await pdfImport(async () => "~ ~ ~");
    expect(result).toMatchObject({ status: "needs_review", verified: false });
    expect(result.failures.at(-1)).toEqual([UNVERIFIED]);
  });

  describe("menu images on a web page", () => {
    const run = async (ocr: Ocr) => {
      const db = await setup();
      const fetch = fakeFetch({
        [PAGE]: { body: imagePage, contentType: "text/html" },
        [IMAGE]: { body: new Uint8Array(300_000).fill(7), contentType: "image/png" },
      });
      return importMenu({ db, blobs: memoryBlobs(), llm: mockLlm([easyMenu]), fetch, ocr }, { restaurantId: "r1", url: PAGE, requireVerified: true });
    };

    it("[ai] integration: names are checked against the page text plus the OCR text of its menu image", async () => {
      const seen: { size: number; type: string }[] = [];
      const result = await run(async (bytes, type) => (seen.push({ size: bytes.length, type }), printed));
      expect(result).toMatchObject({ status: "active", verified: true, dishCount: 5 });
      expect(seen).toEqual([{ size: 300_000, type: "image/png" }]);
    });

    it("[ai] integration: an unreadable menu image leaves the page unverified, so it is held", async () => {
      const result = await run(async () => null);
      expect(result).toMatchObject({ status: "needs_review", verified: false });
      expect(result.failures.at(-1)).toEqual([UNVERIFIED]);
    });
  });
});

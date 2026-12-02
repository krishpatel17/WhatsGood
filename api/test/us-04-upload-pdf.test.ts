import { PDFDocument, StandardFonts } from "pdf-lib";
import { beforeEach, describe, expect, it } from "vitest";
import { createApp } from "../src/app";
import { pdfPageTexts } from "../src/menu/pdf-text";
import { validateUpload } from "../src/menu/scan";
import { createRestaurant } from "../src/restaurants/repo";
import { asProfile, authDeps } from "./helpers/auth";
import { memoryBlobs } from "./helpers/blobs";
import { testDb } from "./helpers/db";
import { mockLlm } from "./helpers/llm";
import { easyMenu } from "./fixtures/menus";

const MB = 1024 * 1024;

/** A real text PDF with the fixture menu printed on it, as a design tool would export it. */
async function textMenuPdf(lines = easyMenu.dishes.map((d) => `${d.name} ........ ${d.price}`)): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const page = doc.addPage([612, 792]);
  page.drawText("NOODLES & DUMPLINGS - DINNER MENU", { x: 50, y: 740, size: 16, font });
  lines.forEach((line, i) => page.drawText(line, { x: 50, y: 700 - i * 28, size: 12, font }));
  page.drawText("Please tell your server about any allergies before ordering.", { x: 50, y: 300, size: 10, font });
  return doc.save();
}

/** A PDF with no text at all, like a scan of a paper menu. */
async function blankPdf(): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  doc.addPage([612, 792]);
  return doc.save();
}

describe("US-04 Upload a menu PDF", () => {
  it("[ai] PDF-U01 unit: uploads accept PDFs up to 10 MB and say PDF in their messages", () => {
    expect(validateUpload({ type: "application/pdf", size: 2 * MB })).toBeNull();
    expect(validateUpload({ type: "application/pdf", size: 10 * MB + 1 })).toBe("The PDF must be 10 MB or smaller.");
    expect(validateUpload({ type: "application/pdf", size: 0 })).toBe("The PDF is empty.");
    expect(validateUpload({ type: "image/gif", size: MB })).toBe("Upload a JPEG, PNG or HEIC photo, or a PDF.");
  });

  it("[ai] PDF-U02 unit: a text PDF yields its printed words; a blank (scanned-style) PDF yields null", async () => {
    const pages = await pdfPageTexts(await textMenuPdf());
    expect(pages).toHaveLength(1);
    for (const d of easyMenu.dishes) expect(pages![0]).toContain(d.name);
    expect(await pdfPageTexts(await blankPdf())).toBeNull();
    expect(await pdfPageTexts(new TextEncoder().encode("not a pdf"))).toBeNull();
  });

  describe("POST /restaurants/:id/scan with a PDF", () => {
    let db: ReturnType<typeof testDb>;
    let blobs: ReturnType<typeof memoryBlobs>;
    beforeEach(async () => {
      db = testDb();
      blobs = memoryBlobs();
      await createRestaurant(db, { id: "r1", name: "Test Noodle House", address: "1 Main St" });
      db.raw.prepare("UPDATE restaurants SET created_by = ? WHERE id = ?").run("diner-1", "r1");
    });
    const upload = (bytes: Uint8Array, type = "application/pdf") => {
      const form = new FormData();
      form.append("photo", new File([bytes], "menu.pdf", { type }));
      return form;
    };

    it("[ai] PDF-U03 integration: a text PDF is read as text, verified against its words and stored active", async () => {
      const llm = mockLlm([easyMenu]);
      const app = createApp({ ...authDeps, db, blobs, llm });
      const res = await app.request("/restaurants/r1/scan", { method: "POST", headers: await asProfile("diner-1"), body: upload(await textMenuPdf()) });
      expect(res.status).toBe(201);
      expect(await res.json()).toMatchObject({ status: "active", dishCount: 5, verified: true });
      // Text only: a text-only model (DeepSeek) can read it, and no PDF bytes are sent.
      const content = llm.calls[0].messages[0].content as { type: string; text?: string }[];
      expect(content.every((c) => c.type === "text")).toBe(true);
      expect(content.map((c) => c.text).join("\n")).toContain("Garlic Bok Choy Noodles");
      const menu = db.raw.prepare("SELECT source_type, source_url, snapshot_key, status FROM menus").get() as Record<string, string | null>;
      expect(menu).toMatchObject({ source_type: "pdf", source_url: null, status: "active" });
      expect(blobs.store.get(menu.snapshot_key as string)?.contentType).toBe("application/pdf");
    });

    it("[ai] PDF-U04 integration: a dish name not printed in the PDF is rejected, so the menu is held", async () => {
      const invented = { dishes: [...easyMenu.dishes, { ...easyMenu.dishes[0], name: "Secret Truffle Ramen" }] };
      const app = createApp({ ...authDeps, db, blobs, llm: mockLlm([invented, invented, invented]) });
      const res = await app.request("/restaurants/r1/scan", { method: "POST", headers: await asProfile("diner-1"), body: upload(await textMenuPdf()) });
      expect(res.status).toBe(422);
      const body = (await res.json()) as { status: string; error: string };
      expect(body.status).toBe("needs_review");
      expect(body.error).toMatch(/Secret Truffle Ramen/);
    });

    it("[ai] PDF-U05 integration: a file named PDF that is not one is refused before any model call", async () => {
      const llm = mockLlm([easyMenu]);
      const app = createApp({ ...authDeps, db, blobs, llm });
      const res = await app.request("/restaurants/r1/scan", { method: "POST", headers: await asProfile("diner-1"), body: upload(new TextEncoder().encode("hello")) });
      expect(res.status).toBe(422);
      expect(llm.calls).toHaveLength(0);
    });
  });
});

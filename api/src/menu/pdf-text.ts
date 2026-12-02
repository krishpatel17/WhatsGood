// Text PDFs (most restaurant menus exported from a design tool) carry their words as text, so the Worker can read
// them without a vision model. That lets a text-only model (DeepSeek) import them, and dish names can be checked
// against the printed text like a web page. Scanned PDFs (pictures of paper) have no text and keep the PDF path.
import { extractText, getDocumentProxy } from "unpdf";

/** Fewer letters than this across the whole file means a scanned PDF, not a text one. */
export const MIN_PDF_LETTERS = 40;
/** Above this many characters a multi-page text PDF is read one page per call, like a scanned PDF. */
export const ONE_CALL_PDF_CHARS = 24_000;

/** Text printed on each page, in order, or null for a scanned PDF or one PDF.js can't open. */
export async function pdfPageTexts(bytes: Uint8Array): Promise<string[] | null> {
  try {
    // PDF.js may detach the buffer it is given, so it gets a copy; the caller still stores the original.
    const doc = await getDocumentProxy(new Uint8Array(bytes));
    const { text } = await extractText(doc, { mergePages: false });
    const pages = (Array.isArray(text) ? text : [text]).map((t) =>
      t
        .split("\n")
        .map((line) => line.replace(/[ \t ]+/g, " ").trim())
        .filter(Boolean)
        .join("\n"),
    );
    const letters = pages.join("").replace(/[^\p{L}]/gu, "").length;
    return letters >= MIN_PDF_LETTERS ? pages : null;
  } catch {
    return null;
  }
}

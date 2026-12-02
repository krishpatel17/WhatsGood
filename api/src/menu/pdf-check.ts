// PDF menus are checked before any model call (red-team finding 4): the file must really be a PDF,
// and menus longer than MAX_PDF_PAGES are rejected instead of being read one paid call per page.
import { PDFDocument } from "pdf-lib";
import { deny } from "../auth/access";
import { MAX_PDF_PAGES } from "../limits/limits";
import { pdfPageCount } from "./pdf-pages";

export async function pdfPages(bytes: Uint8Array): Promise<number> {
  try {
    return (await PDFDocument.load(bytes, { ignoreEncryption: true, updateMetadata: false })).getPageCount();
  } catch {
    // Some real menus are malformed in ways pdf-lib can't parse; count their page objects instead.
    return pdfPageCount(bytes);
  }
}

/** Throws a 4xx for a file that is not a PDF or has more than MAX_PDF_PAGES pages. */
export async function checkPdf(bytes: Uint8Array): Promise<number> {
  // The header may follow a little junk, but must appear in the first kilobyte.
  const head = new TextDecoder("latin1").decode(bytes.subarray(0, 1024));
  if (!head.includes("%PDF-")) deny(422, "That isn’t a readable PDF. Check the file or link and try again.");
  const pages = await pdfPages(bytes);
  if (pages > MAX_PDF_PAGES) deny(413, `That PDF has ${pages} pages; menus are limited to ${MAX_PDF_PAGES}.`);
  return pages;
}

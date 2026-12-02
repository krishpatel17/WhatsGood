import type { Blobs } from "../blobs";
import { type Db, newId, nowIso } from "../db";
import type { Llm, LlmContent, LlmMessage, LlmUsage } from "../llm/types";
import { MENU_IMPORT_SYSTEM } from "../prompts/menu-import";
import { type FetchedSource, fetchSource, sourceContent, textOf } from "./fetcher";
import { isAddOn } from "./add-ons";
import { fetchMenuImages, findPageImages } from "./page-images";
import { mapLimited, PDF_PAGE_CONCURRENCY, pdfPageInputs } from "./pdf-pages";
import { MIN_PRICES, priceCount } from "./render";
import { type Menu, MenuSchema } from "./schema";
import { layoutItemCount, NO_DISHES, validateMenu } from "./validate";
import { checkPdf } from "./pdf-check";
import { ONE_CALL_PDF_CHARS, pdfPageTexts } from "./pdf-text";

export const MAX_ATTEMPTS = 3;

/**
 * Reads the text printed in a menu PDF or image (local OCR). Returns null when nothing legible was found.
 * Only local scripts supply it; the deployed Worker has no OCR, so its PDF and image imports stay unverified.
 */
export type Ocr = (bytes: Uint8Array, contentType: string) => Promise<string | null>;

export type ImportDeps = { db: Db; blobs: Blobs; llm: Llm; fetch: typeof fetch; signal?: AbortSignal; ocr?: Ocr };

// Fewer letters than this in an OCR result means the file was not legible as text.
export const MIN_OCR_LETTERS = 40;

/** OCR text of a menu file, or null when it is missing or too short to check dish names against. */
export async function ocrText(ocr: Ocr | undefined, bytes: Uint8Array, contentType: string): Promise<string | null> {
  if (!ocr) return null;
  const text = await ocr(bytes, contentType).catch(() => null);
  return text && (text.match(/\p{L}/gu) ?? []).length >= MIN_OCR_LETTERS ? text : null;
}

const decodeBase64 = (data: string) => Uint8Array.from(atob(data), (c) => c.charCodeAt(0));

/**
 * The text dish names are checked against: the page text, plus the OCR text of every menu picture or PDF
 * the model was shown. Null (unverifiable) when any of those could not be read.
 */
async function verifiableText(ocr: Ocr | undefined, src: FetchedSource, pageText: string | null, images: LlmContent[]): Promise<string | null> {
  if (pageText === null) return ocrText(ocr, src.bytes, src.contentType);
  if (!images.length) return pageText;
  const parts = [pageText];
  for (const img of images) {
    if (img.type !== "image") return null;
    const text = await ocrText(ocr, decodeBase64(img.data), img.mediaType);
    if (text === null) return null;
    parts.push(text);
  }
  return parts.join("\n");
}

/** Why an import was held when its dishes could not be checked against page text (PDF or image menu without legible OCR text). */
export const UNVERIFIED = "dishes could not be checked against the source text (PDF or image menu), so the menu was held for review";

export type ImportResult = {
  menuId: string;
  status: "active" | "needs_review";
  attempts: number;
  dishCount: number;
  usage: LlmUsage;
  failures: string[][];
  /** Whether every dish name was checked against the page text. */
  verified: boolean;
};

/** Validation for one attempt: a list of failed checks (empty means pass). */
export type Validate = (data: unknown) => { menu: Menu | null; errors: string[] };

export const schemaOnly: Validate = (data) => {
  const parsed = MenuSchema.safeParse(data);
  if (parsed.success) return { menu: parsed.data, errors: parsed.data.dishes.length ? [] : [NO_DISHES] };
  if (data === null) return { menu: null, errors: ["output is not valid JSON"] };
  return { menu: null, errors: parsed.error.issues.map((i) => `${i.path.join(".") || "menu"}: ${i.message}`) };
};

export function retryMessage(attempt: number, errors: string[]): string {
  return [
    `VALIDATION FAILED (attempt ${attempt}/${MAX_ATTEMPTS}):`,
    ...errors.map((e) => `- ${e}`),
    "Regenerate the full menu. Use only dishes and prices printed in the source.",
  ].join("\n");
}

export type OnAttempt = (attempt: number, errors: string[]) => Promise<void>;

/** Run the model with up to MAX_ATTEMPTS tries, feeding validation errors back each time. */
export async function extractWithRetry(llm: Llm, content: LlmContent[], validate: Validate, onAttempt: OnAttempt = async () => {}, signal?: AbortSignal) {
  const messages: LlmMessage[] = [{ role: "user", content }];
  const usage: LlmUsage = { input_tokens: 0, output_tokens: 0 };
  const failures: string[][] = [];
  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
    signal?.throwIfAborted();
    const res = await llm.json({ task: "menu_import", system: MENU_IMPORT_SYSTEM, messages, schema: MenuSchema, effort: "medium", signal });
    signal?.throwIfAborted();
    usage.input_tokens += res.usage.input_tokens;
    usage.output_tokens += res.usage.output_tokens;
    const { menu, errors } = validate(res.data);
    await onAttempt(attempt, errors);
    signal?.throwIfAborted();
    if (menu && errors.length === 0) return { menu, attempts: attempt, usage, failures };
    failures.push(errors);
    // Nothing on the page contradicts an empty answer, and with no layout count nothing would catch dishes invented on a retry.
    if (errors.includes(NO_DISHES)) return { menu: null, attempts: attempt, usage, failures };
    messages.push({ role: "assistant", content: res.raw }, { role: "user", content: retryMessage(attempt, errors) });
  }
  return { menu: null, attempts: MAX_ATTEMPTS, usage, failures };
}

export async function storeMenu(
  db: Db,
  m: { restaurantId: string; sourceUrl: string | null; sourceType: string; snapshotKey: string; status: "active" | "needs_review"; attempts: number; dishes: Menu["dishes"] },
): Promise<string> {
  const menuId = newId();
  const statements = [db
    .prepare("INSERT INTO menus (id, restaurant_id, source_url, source_type, snapshot_key, status, attempts, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)")
    .bind(menuId, m.restaurantId, m.sourceUrl, m.sourceType, m.snapshotKey, m.status, m.attempts, nowIso())];
  for (const d of m.dishes) {
    statements.push(db
      .prepare("INSERT INTO dishes (id, menu_id, restaurant_id, name, section, price, description, tags) VALUES (?, ?, ?, ?, ?, ?, ?, ?)")
      .bind(newId(), menuId, m.restaurantId, d.name, d.section, d.price, d.description, JSON.stringify(d.tags)));
  }
  if (m.status === "active") {
    statements.push(db.prepare("UPDATE menus SET status = 'replaced' WHERE restaurant_id = ? AND status = 'active' AND id != ?").bind(m.restaurantId, menuId));
  }
  // D1 batches commit every statement together or roll back the entire replacement.
  await db.batch(statements);
  return menuId;
}

export function attemptLogger(db: Db, restaurantId: string, sourceUrl: string | null): OnAttempt {
  return async (attempt, errors) => {
    await db
      .prepare("INSERT INTO menu_import_attempts (id, restaurant_id, source_url, attempt, ok, failed_checks, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)")
      .bind(newId(), restaurantId, sourceUrl, attempt, errors.length === 0 ? 1 : 0, JSON.stringify(errors), nowIso())
      .run();
  };
}

/** Why an import ended in needs_review, for whoever triggered it. */
export function importFailureMessage(failures: string[][]): string {
  const last = failures.at(-1) ?? [];
  if (last.includes(UNVERIFIED)) return `The menu was read, but its ${UNVERIFIED}. Any existing menu was kept.`;
  const reason = last.includes(NO_DISHES)
    ? "No dishes found on this page. Its menu may be loaded by JavaScript or shown as an image."
    : `The menu failed validation: ${last.join("; ")}.`;
  return `${reason} Any existing menu was kept.`;
}

/**
 * Reads each page of a long PDF in its own call (at most PDF_PAGE_CONCURRENCY at once) and combines
 * the dishes in page order. A page with no dishes is fine; if any page fails all its retries, or the
 * whole PDF yields nothing, the menu is not stored as active.
 */
async function extractPdfPages(llm: Llm, contents: LlmContent[][], check: Validate, log: OnAttempt, signal?: AbortSignal) {
  const pageCheck: Validate = (data) => {
    const r = check(data);
    return r.menu && r.errors.length === 1 && r.errors[0] === NO_DISHES ? { menu: r.menu, errors: [] } : r;
  };
  const runs = await mapLimited(contents, PDF_PAGE_CONCURRENCY, (content) => extractWithRetry(llm, content, pageCheck, log, signal));
  const usage: LlmUsage = { input_tokens: 0, output_tokens: 0 };
  for (const r of runs) {
    usage.input_tokens += r.usage.input_tokens;
    usage.output_tokens += r.usage.output_tokens;
  }
  const attempts = Math.max(...runs.map((r) => r.attempts));
  const failures = runs.flatMap((r, i) => r.failures.map((f) => f.map((e) => `page ${i + 1}: ${e}`)));
  if (runs.some((r) => !r.menu)) return { menu: null, attempts, usage, failures };
  const combined = check({ dishes: runs.flatMap((r) => r.menu!.dishes) });
  if (!combined.menu || combined.errors.length) return { menu: null, attempts, usage, failures: [...failures, combined.errors] };
  return { menu: combined.menu, attempts, usage, failures };
}

/**
 * requireVerified holds a menu for review when its dish names cannot be checked against source text, as for PDFs
 * and image menus without a legible OCR text (deps.ocr). Bulk imports set it; the app's own import route keeps PDF and image imports working.
 */
export async function importMenu(deps: ImportDeps, input: { restaurantId: string; url: string; requireVerified?: boolean }, validate?: Validate): Promise<ImportResult> {
  deps.signal?.throwIfAborted();
  const src = await fetchSource(fetcherFor(deps), input.url);
  return importSource(deps, { restaurantId: input.restaurantId, src, sourceUrl: input.url, requireVerified: input.requireVerified }, validate);
}

function fetcherFor(deps: ImportDeps): typeof fetch {
  const { signal } = deps;
  return signal ? (input, init) => {
    signal.throwIfAborted();
    return deps.fetch(input, { ...init, signal: init?.signal ? AbortSignal.any([init.signal, signal]) : signal });
  } : deps.fetch;
}

/** What the model reads for a text PDF: one call for a short menu, one per page (blank pages skipped) for a long one. */
function pdfTextContents(src: FetchedSource, pages: string[]): LlmContent[][] {
  const header: LlmContent = { type: "text", text: `SOURCE URL: ${src.url}\nSOURCE TYPE: pdf` };
  const all = pages.join("\n\n");
  if (pages.length <= 1 || all.length <= ONE_CALL_PDF_CHARS) return [[header, { type: "text", text: `PAGE TEXT:\n${all}` }]];
  return pages
    .map((text, i) => ({ text, i }))
    .filter((p) => p.text.trim())
    .map((p) => [header, { type: "text", text: `PAGE: ${p.i + 1} of ${pages.length}\nPAGE TEXT:\n${p.text}` }]);
}

/**
 * Everything after the fetch, shared by link imports and uploaded PDFs (sourceUrl null). A text PDF is read as text,
 * so a text-only model can import it and its dish names are checked against the printed words.
 */
export async function importSource(
  deps: ImportDeps,
  input: { restaurantId: string; src: FetchedSource; sourceUrl: string | null; requireVerified?: boolean },
  validate?: Validate,
): Promise<ImportResult> {
  const { signal } = deps;
  const { src } = input;
  const fetcher = fetcherFor(deps);
  signal?.throwIfAborted();
  // Not a real PDF, or too many pages: rejected before it is stored or sent to the model.
  if (src.kind === "pdf") await checkPdf(src.bytes);
  const snapshotKey = `snapshots/${input.restaurantId}/${Date.now()}`;
  await deps.blobs.put(snapshotKey, src.bytes, { httpMetadata: { contentType: src.contentType } });
  signal?.throwIfAborted();

  const pdfText = src.kind === "pdf" ? await pdfPageTexts(src.bytes) : null;
  const text = pdfText ? pdfText.join("\n") : textOf(src);
  // A web page with almost no menu text may post its menu as a picture: send its largest images too.
  const html = text === null || pdfText ? "" : new TextDecoder().decode(src.bytes);
  const images = text !== null && !pdfText && priceCount(html) < MIN_PRICES ? await fetchMenuImages(fetcher, findPageImages(html, src.url)) : [];
  signal?.throwIfAborted();
  // The layout count comes from page text, which says nothing about a menu in an image.
  const layoutText = text === null || images.length ? null : text;
  // Names can be checked against page text, or against OCR text of a PDF or picture when a local OCR is supplied.
  const sourceText = await verifiableText(deps.ocr, src, text, images);
  signal?.throwIfAborted();
  const check = validate ?? validateMenu(layoutText === null ? null : layoutItemCount(layoutText), sourceText);
  const log = attemptLogger(deps.db, input.restaurantId, input.sourceUrl);
  const pages = src.kind === "pdf" && !pdfText ? await pdfPageInputs(src.bytes) : [];
  signal?.throwIfAborted();
  const contents = pdfText
    ? pdfTextContents(src, pdfText)
    : pages.length > 1
      ? pages.map((page) => [...sourceContent({ ...src, bytes: page.bytes }), { type: "text", text: page.note } as LlmContent])
      : [[...images, ...sourceContent(src)]];
  const run = contents.length > 1 ? await extractPdfPages(deps.llm, contents, check, log, signal) : await extractWithRetry(deps.llm, contents[0], check, log, signal);
  signal?.throwIfAborted();
  // Missing prices (including market price) do not establish that an item is unavailable.
  // Keep them explicitly unknown; add-ons still aren't standalone dishes.
  const dishes = (run.menu?.dishes ?? []).filter((d) => !isAddOn(d.name));
  const verified = sourceText !== null && !validate;
  const held = dishes.length > 0 && input.requireVerified === true && !verified;
  const failures = held ? [...run.failures, [UNVERIFIED]] : run.failures;
  const status = dishes.length && !held ? "active" : "needs_review";
  const menuId = await storeMenu(deps.db, {
    restaurantId: input.restaurantId,
    sourceUrl: input.sourceUrl,
    sourceType: src.kind,
    snapshotKey,
    status,
    attempts: run.attempts,
    dishes,
  });
  return { menuId, status, attempts: run.attempts, dishCount: dishes.length, usage: run.usage, failures, verified };
}

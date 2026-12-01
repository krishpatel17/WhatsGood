// Local only: imports menus for existing restaurants from hand-picked sources, keeping only menus whose
// every dish name was found in the source text. Pages are rendered with scripts/lib/deep-render.ts
// (iframes, menu tabs); PDFs and images are read with local OCR (scripts/lib/local-ocr.ts) so their
// dish names can be checked too. Several PDFs/images for one restaurant are combined into one PDF.
// Downloaded files are only held in memory or in a temp dir deleted right after OCR, and PDF/image
// bytes are not kept in the local R2 snapshot store. Stop `npm run dev` first (one D1 writer).
//   npx tsx --env-file-if-exists=.dev.vars scripts/verified-import.ts <list.json> [concurrency] [--dry]
// list.json: [{ id, name, sources: [url, ...] }]   --dry: render/OCR and report, no model calls or writes.
import { execFile } from "node:child_process";
import { readFileSync } from "node:fs";
import { readdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import { PDFDocument } from "pdf-lib";
import { Agent, setGlobalDispatcher } from "undici";
import { getPlatformProxy } from "wrangler";
import type { Env } from "../src/app";
import type { Blobs } from "../src/blobs";
import { selectLlm } from "../src/llm/select";
import { withSourceUrl } from "../src/menu/fetcher";
import { importFailureMessage, importMenu, ocrText } from "../src/menu/import";
import { priceCount } from "../src/menu/render";
import { deepRender } from "./lib/deep-render";
import { localOcr, withTempDir } from "./lib/local-ocr";

// Long menus can keep the LLM bridge busy past fetch's default 300s wait for response headers.
setGlobalDispatcher(new Agent({ headersTimeout: 15 * 60_000, bodyTimeout: 15 * 60_000 }));

type Item = { id: string; name: string; sources: string[] };
const args = process.argv.slice(2);
const [listPath, conc = "3"] = args.filter((a) => !a.startsWith("--"));
const dry = args.includes("--dry");
const list: Item[] = JSON.parse(readFileSync(listPath, "utf8"));
const run = promisify(execFile);
const UA = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36";
const MAX_FILE_BYTES = 25 * 1024 * 1024;

type File = { bytes: Uint8Array; type: string };
async function download(url: string): Promise<File | null> {
  const res = await fetch(url, { headers: { "user-agent": UA }, signal: AbortSignal.timeout(60_000) });
  const type = (res.headers.get("content-type") ?? "").split(";")[0].trim().toLowerCase();
  // Not a downloadable file (or refused to a plain download): the browser renderer decides, and fails on HTTP 4xx.
  if (!res.ok) { void res.body?.cancel(); return null; }
  if (type !== "application/pdf" && !type.startsWith("image/")) {
    // A web page: deepRender reads it instead.
    void res.body?.cancel();
    return null;
  }
  const bytes = new Uint8Array(await res.arrayBuffer());
  if (bytes.length > MAX_FILE_BYTES) throw new Error("file too large");
  return { bytes, type };
}

/** One image as JPEG or PNG bytes pdf-lib can embed (sips converts WebP/AVIF/GIF in a deleted temp dir). */
async function embeddable(f: File): Promise<File> {
  if (f.type === "image/jpeg" || f.type === "image/png") return f;
  return withTempDir(async (dir) => {
    const src = join(dir, "in"), out = join(dir, "out.jpg");
    await writeFile(src, f.bytes);
    await run("sips", ["-s", "format", "jpeg", "-Z", "3000", src, "--out", out], { timeout: 60_000 });
    return { bytes: new Uint8Array(await readFile(out)), type: "image/jpeg" };
  });
}

// The importer's source limit is 10 MB; bigger PDFs are redrawn as JPEG pages first.
const MAX_IMPORT_BYTES = 9 * 1024 * 1024;
async function shrinkPdf(f: File): Promise<File[]> {
  return withTempDir(async (dir) => {
    await writeFile(join(dir, "in.pdf"), f.bytes);
    await run("pdftoppm", ["-r", "110", "-jpeg", join(dir, "in.pdf"), join(dir, "page")], { timeout: 300_000 });
    const pages = (await readdir(dir)).filter((n) => n.startsWith("page")).sort();
    return Promise.all(pages.map(async (n) => ({ bytes: new Uint8Array(await readFile(join(dir, n))), type: "image/jpeg" })));
  });
}

/** Several PDFs and images as one PDF, in the given order. */
async function combine(files: File[]): Promise<File> {
  const doc = await PDFDocument.create();
  for (const f of files) {
    if (f.type === "application/pdf") {
      const src = await PDFDocument.load(f.bytes, { ignoreEncryption: true });
      for (const p of await doc.copyPages(src, src.getPageIndices())) doc.addPage(p);
      continue;
    }
    const img = await embeddable(f);
    const embedded = img.type === "image/png" ? await doc.embedPng(img.bytes) : await doc.embedJpg(img.bytes);
    const scale = Math.min(1, 1600 / Math.max(embedded.width, embedded.height));
    const page = doc.addPage([embedded.width * scale, embedded.height * scale]);
    page.drawImage(embedded, { x: 0, y: 0, width: embedded.width * scale, height: embedded.height * scale });
  }
  return { bytes: await doc.save(), type: "application/pdf" };
}

const proxy = dry ? null : await getPlatformProxy<Env>({ configPath: "wrangler.toml", persist: true });
const llm = selectLlm({ apiKey: process.env.ANTHROPIC_API_KEY, bridgeUrl: process.env.LLM_BRIDGE_URL, bridgeProvider: process.env.LLM_BRIDGE_PROVIDER, bridgeModel: process.env.LLM_BRIDGE_MODEL, deepseekApiKey: process.env.DEEPSEEK_API_KEY, deepseekModel: process.env.DEEPSEEK_MODEL });
// Snapshots: keep rendered page HTML, never the bytes of a downloaded PDF or image.
const blobs: Blobs | null = proxy && {
  put: (key, value, opts) => (/^text\//.test(opts?.httpMetadata?.contentType ?? "") ? proxy.env.BUCKET.put(key, value, opts) : Promise.resolve(null)),
  get: (key) => proxy.env.BUCKET.get(key),
};
const render = deepRender();
const served = new Map<string, () => Response>();
const fetcher: typeof fetch = (input, init) => {
  const url = String(input instanceof Request ? input.url : input);
  const hit = served.get(url);
  return hit ? Promise.resolve(hit()) : fetch(input, init);
};

const summary = { active: 0, held: 0, noMenu: 0, failed: 0 };
let next = 0;
async function worker() {
  while (next < list.length) {
    const r = list[next++];
    const t = Date.now();
    if (proxy && (await proxy.env.DB.prepare("SELECT 1 FROM menus WHERE restaurant_id = ? AND status = 'active'").bind(r.id).first())) {
      console.log(`${r.name}: already has an active menu`);
      continue;
    }
    const log = (msg: string) => console.log(`${r.name}: ${msg} (${Math.round((Date.now() - t) / 1000)}s)`);
    try {
      const files: File[] = [];
      const pages: string[] = [];
      for (const url of r.sources) {
        const f = await download(url);
        if (f) files.push(f); else pages.push(url);
      }
      let url = r.sources[0];
      let check = "";
      if (files.length) {
        if (pages.length) throw new Error("mixing pages and files is not supported; list one kind");
        for (let i = files.length - 1; i >= 0; i--) if (files[i].type === "application/pdf" && files[i].bytes.length > MAX_IMPORT_BYTES) files.splice(i, 1, ...(await shrinkPdf(files[i])));
        const file = files.length === 1 && files[0].type !== "image/webp" && files[0].type !== "image/avif" ? files[0] : await combine(files);
        const text = await ocrText(localOcr, file.bytes, file.type);
        check = `${files.length} file(s), OCR ${text ? `${text.length} chars, ${priceCount(text.replace(/\n/g, "<br>"))} prices` : "unreadable"}`;
        served.set(url, () => withSourceUrl(new Response(file.bytes, { status: 200, headers: { "content-type": file.type } }), url));
        if (dry) { log(`${check} | ${(text ?? "").slice(0, 160).replace(/\n/g, " / ")}`); continue; }
      } else {
        if (pages.length !== 1) throw new Error("list exactly one page, or only files");
        const page = await render(url);
        const prices = priceCount(page.html);
        check = `rendered ${page.text.length} chars, ${prices} prices`;
        if (dry) { log(`${check} | ${page.finalUrl} | ${page.text.slice(0, 160).replace(/\n/g, " / ")}`); continue; }
        if (prices < 3 && page.text.length < 1500) { summary.noMenu++; log(`no menu on the rendered page: ${check}`); continue; }
        served.set(url, () => withSourceUrl(new Response(page.html, { status: 200, headers: { "content-type": "text/html; charset=utf-8" } }), page.finalUrl));
      }
      const res = await importMenu({ db: proxy!.env.DB, blobs: blobs!, llm, fetch: fetcher, ocr: localOcr }, { restaurantId: r.id, url, requireVerified: true });
      if (res.status === "active") { summary.active++; log(`ACTIVE ${res.dishCount} dishes, verified; ${check}`); }
      else { summary.held++; log(`held: ${importFailureMessage(res.failures).slice(0, 300)}; ${check}`); }
    } catch (e) {
      summary.failed++;
      log(`error: ${(e as Error).message.slice(0, 200)}`);
    } finally {
      // Downloaded bytes are dropped once the restaurant is done.
      for (const u of r.sources) served.delete(u);
    }
  }
}
await Promise.all(Array.from({ length: Number(conc) }, worker));
await render.close();
await proxy?.dispose();
console.log("SUMMARY", JSON.stringify(summary));

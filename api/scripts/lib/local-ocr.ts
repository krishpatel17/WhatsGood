// Local only (macOS): reads the text printed in a menu PDF or image, so bulk imports can check
// dish names against it (validate.ts namesNotInSource). Never part of the deployed Worker.
// PDFs: the embedded text layer (pdftotext) plus OCR of every page rendered at 200 dpi (pdftoppm),
// since many menu PDFs are scans or outlined text. Images: macOS Vision OCR (scripts/ocr/vision-ocr.swift).
// Tesseract (if installed) reads every image too, and both texts are kept.
// Every file is written to a fresh temp directory that is deleted as soon as it has been read.
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import type { Ocr } from "../../src/menu/import";

const run = promisify(execFile);
const SWIFT_SOURCE = new URL("../ocr/vision-ocr.swift", import.meta.url).pathname;
const EXT: Record<string, string> = { "image/jpeg": "jpg", "image/png": "png", "image/gif": "gif", "image/webp": "webp", "image/avif": "avif" };

let compiled: Promise<string> | null = null;
/** Compiles the Vision helper once into the system temp dir, keyed by its source hash. */
function visionBinary(): Promise<string> {
  compiled ??= (async () => {
    const hash = createHash("sha256").update(readFileSync(SWIFT_SOURCE)).digest("hex").slice(0, 12);
    const bin = join(tmpdir(), `whatsgood-vision-ocr-${hash}`);
    if (!existsSync(bin)) await run("swiftc", ["-O", SWIFT_SOURCE, "-o", bin], { timeout: 180_000 });
    return bin;
  })();
  return compiled;
}

async function visionOcr(files: string[]): Promise<string> {
  if (!files.length) return "";
  const { stdout } = await run(await visionBinary(), files, { timeout: 300_000, maxBuffer: 32 * 1024 * 1024 });
  return stdout;
}

/** Tesseract, when installed, as a second reader: it catches small print Vision skips, and vice versa. */
async function tesseractOcr(files: string[]): Promise<string> {
  const out: string[] = [];
  for (const f of files) out.push(await run("tesseract", [f, "-", "--psm", "3"], { timeout: 120_000, maxBuffer: 32 * 1024 * 1024 }).then((r) => r.stdout, () => ""));
  return out.join("\n");
}

const ocrFiles = async (files: string[]) => [await visionOcr(files), await tesseractOcr(files)].join("\n");

/** Runs `fn` with a fresh temp directory and always deletes it, with everything written there. */
export async function withTempDir<T>(fn: (dir: string) => Promise<T>): Promise<T> {
  const dir = await mkdtemp(join(tmpdir(), "whatsgood-menu-"));
  try {
    return await fn(dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

export const localOcr: Ocr = (bytes, contentType) =>
  withTempDir(async (dir) => {
    const type = contentType.toLowerCase().split(";")[0].trim();
    if (type === "application/pdf") {
      const pdf = join(dir, "menu.pdf");
      await writeFile(pdf, bytes);
      const layer = await run("pdftotext", ["-layout", pdf, "-"], { timeout: 120_000, maxBuffer: 32 * 1024 * 1024 }).then((r) => r.stdout, () => "");
      await run("pdftoppm", ["-r", "200", "-png", pdf, join(dir, "page")], { timeout: 300_000 });
      const pages = (await readdir(dir)).filter((f) => f.startsWith("page") && f.endsWith(".png")).sort().map((f) => join(dir, f));
      return [layer, await ocrFiles(pages)].join("\n").trim() || null;
    }
    const ext = EXT[type];
    if (!ext) return null;
    const file = join(dir, `menu.${ext}`);
    await writeFile(file, bytes);
    return (await ocrFiles([file])).trim() || null;
  });

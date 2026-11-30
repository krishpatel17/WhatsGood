import type { LlmContent } from "../llm/types";
import { assertPublicHost, type Resolver, SourceRejectedError } from "./ip-guard";
export { SourceRejectedError } from "./ip-guard";

export type SourceKind = "html" | "pdf" | "ordering-page" | "image";

const ORDERING_HOSTS = [/(^|\.)toasttab\.com$/, /(^|\.)square\.site$/, /(^|\.)squareup\.com$/, /(^|\.)chownow\.com$/, /(^|\.)clover\.com$/];

export function pickExtractor(url: string, contentType: string): SourceKind {
  const type = contentType.toLowerCase();
  const { hostname, pathname } = new URL(url);
  if (type.includes("application/pdf") || pathname.toLowerCase().endsWith(".pdf")) return "pdf";
  if (type.startsWith("image/")) return "image";
  if (ORDERING_HOSTS.some((re) => re.test(hostname))) return "ordering-page";
  return "html";
}

export const STRUCTURED_DATA_HEADING = "\n\nSTRUCTURED DATA:\n";

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', "#39": "'", apos: "'", nbsp: " " };
const decodeEntities = (s: string) => s.replace(/&(#?\w{1,10});/g, (m, e) => ENTITIES[e] ?? m);

// Tags that start a new line of text, and tags whose contents are never visible text.
const BLOCK_TAGS = new Set(["p", "div", "section", "article", "li", "ul", "ol", "h1", "h2", "h3", "h4", "h5", "h6", "br", "tr", "td", "th", "table", "header", "footer", "nav", "span"]);
const RAW_TEXT_TAGS = new Set(["script", "style", "noscript", "svg"]);
const TAG_NAME = /[a-zA-Z][a-zA-Z0-9-]*/y;
const LD_JSON = /\btype\s*=\s*["']application\/ld\+json["']/i;

/** Page HTML above this size is cut before text extraction (it is far bigger than any menu). */
export const MAX_HTML_CHARS = 2_000_000;

/**
 * Visible text of an HTML page plus any embedded structured data (JSON-LD), without scripts or styles.
 * One left-to-right pass with indexOf, so time is linear in the input even for broken HTML
 * (unclosed comments, scripts or tags), which made the old regex stripper quadratic (finding 5).
 */
export function htmlToText(input: string): string {
  const html = input.length > MAX_HTML_CHARS ? input.slice(0, MAX_HTML_CHARS) : input;
  const parts: string[] = [];
  const jsonLd: string[] = [];
  const n = html.length;
  let i = 0;
  let noMoreGt = false;
  while (i < n) {
    const lt = html.indexOf("<", i);
    if (lt === -1) { parts.push(html.slice(i)); break; }
    if (lt > i) parts.push(html.slice(i, lt));
    if (html.startsWith("<!--", lt)) {
      const end = html.indexOf("-->", lt + 4);
      parts.push(" ");
      i = end === -1 ? n : end + 3;
      continue;
    }
    const closing = html[lt + 1] === "/";
    const nameAt = closing ? lt + 2 : lt + 1;
    TAG_NAME.lastIndex = nameAt;
    const name = TAG_NAME.exec(html)?.[0].toLowerCase();
    const isMarkup = name !== undefined || (!closing && (html[lt + 1] === "!" || html[lt + 1] === "?"));
    const gt = isMarkup && !noMoreGt ? html.indexOf(">", nameAt) : -1;
    if (gt === -1) {
      // A lone "<" (e.g. "a < b") or a tag that never closes stays as text, like the old stripper.
      if (isMarkup) noMoreGt = true;
      parts.push("<");
      i = lt + 1;
      continue;
    }
    i = gt + 1;
    if (!closing && name && RAW_TEXT_TAGS.has(name)) {
      // Skip to the matching close tag; an unclosed script or style hides the rest of the page.
      const close = new RegExp(`</${name}\\b`, "gi");
      close.lastIndex = i;
      const end = close.exec(html);
      const body = html.slice(i, end ? end.index : n);
      if (name === "script" && end && LD_JSON.test(html.slice(lt, gt))) jsonLd.push(body.trim());
      parts.push(" ");
      if (!end) { i = n; break; }
      const endGt = html.indexOf(">", end.index);
      i = endGt === -1 ? n : endGt + 1;
      continue;
    }
    parts.push(name && BLOCK_TAGS.has(name) ? "\n" : " ");
  }
  const text = decodeEntities(parts.join(""))
    .split("\n")
    .map((l) => l.replace(/\s+/g, " ").trim())
    .filter(Boolean)
    .join("\n");
  return jsonLd.length ? `${text}${STRUCTURED_DATA_HEADING}${jsonLd.join("\n")}` : text;
}

export type FetchedSource = { url: string; kind: SourceKind; contentType: string; bytes: Uint8Array };

// Only trusted local wrappers can attach a browser URL; remote HTTP headers cannot spoof it.
const responseUrls = new WeakMap<Response, string>();
export function withSourceUrl(response: Response, url: string): Response {
  responseUrls.set(response, publicSourceUrl(url).href);
  return response;
}
export function copySourceUrl(from: Response, to: Response): Response {
  const url = responseUrls.get(from);
  return url ? withSourceUrl(to, url) : to;
}

export const MAX_SOURCE_BYTES = 10 * 1024 * 1024;
export const SOURCE_TIMEOUT_MS = 15_000;

/** Bound bytes before buffering, including in benchmark snapshot/render wrappers. */
export async function sourceBytes(res: Response, signal?: AbortSignal | null): Promise<Uint8Array> {
  if (Number(res.headers.get('content-length')) > MAX_SOURCE_BYTES) {
    void res.body?.cancel(); throw new SourceRejectedError('Menu source is too large.', 413);
  }
  const reader = res.body?.getReader();
  const cancel = () => { void reader?.cancel().catch(() => {}); };
  signal?.addEventListener('abort', cancel, {once:true});
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    if (signal?.aborted) { cancel(); throw new SourceRejectedError('Menu source timed out.', 504); }
    while (reader) {
      const chunk = await reader.read();
      if (signal?.aborted) throw new SourceRejectedError('Menu source timed out.', 504);
      if (chunk.done) break;
      size += chunk.value.length;
      if (size > MAX_SOURCE_BYTES) { await reader.cancel(); throw new SourceRejectedError('Menu source is too large.', 413); }
      chunks.push(chunk.value);
    }
    const bytes = new Uint8Array(size);
    let offset = 0;
    for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.length; }
    return bytes;
  } finally { signal?.removeEventListener('abort', cancel); reader?.releaseLock(); }
}

/** Website imports accept public DNS names, never credentials or IP/local destinations. */
export function publicSourceUrl(input: string): URL {
  let url: URL;
  try { url = new URL(input); } catch { throw new SourceRejectedError('Menu URL is not a valid link.'); }
  const host = url.hostname.toLowerCase().replace(/\.$/, '');
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password ||
      (url.port && !['80', '443'].includes(url.port)) || !host.includes('.') ||
      /^[\d.]+$/.test(host) || host.includes(':') || /\.(localhost|local|internal|lan|home|test|invalid)$/.test(host)) {
    throw new SourceRejectedError('Menu URL must use HTTP(S), a public website hostname and no credentials.');
  }
  return url;
}

/** Syntax check plus DNS check: the host must resolve only to public addresses (finding 7). */
export async function publicDestination(input: string, resolve?: Resolver): Promise<URL> {
  const url = publicSourceUrl(input);
  await assertPublicHost(url.hostname.replace(/\.$/, ""), resolve);
  return url;
}

/**
 * Downloads a menu source. The start URL and every redirect hop are checked (scheme, host syntax and
 * resolved addresses) before any request is made to them; redirects are followed by hand, never by fetch.
 */
export async function fetchSource(fetcher: typeof fetch, url: string, opts: { resolve?: Resolver } = {}): Promise<FetchedSource> {
  let current = publicSourceUrl(url);
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      reject(new SourceRejectedError('Menu source timed out.', 504));
      controller.abort();
    }, SOURCE_TIMEOUT_MS);
  });
  try {
    return await Promise.race([timeout, (async () => {
      for (let redirects = 0; redirects <= 5; redirects++) {
        await assertPublicHost(current.hostname.replace(/\.$/, ""), opts.resolve);
        if (controller.signal.aborted) throw new SourceRejectedError('Menu source timed out.', 504);
        const res = await fetcher(current.href, { redirect: 'manual', signal: controller.signal, headers: { 'user-agent': 'WhatsGoodMenuBot/0.1 (student project)' } });
        if (controller.signal.aborted) { void res.body?.cancel(); throw new SourceRejectedError('Menu source timed out.', 504); }
        if ([301,302,303,307,308].includes(res.status)) {
          void res.body?.cancel();
          const location = res.headers.get('location');
          if (!location || redirects === 5) throw new SourceRejectedError('Menu source has an invalid or excessive redirect chain.', 502);
          let next: string;
          try { next = new URL(location, current).href; } catch { throw new SourceRejectedError('Menu source redirected to an invalid link.', 502); }
          current = publicSourceUrl(next);
          continue;
        }
        if (!res.ok) { void res.body?.cancel(); throw new SourceRejectedError(`Fetching ${current.href} failed with HTTP ${res.status}`, 502); }
        const contentType = res.headers.get('content-type') ?? '';
        if (!/^(text\/(html|plain)|application\/(pdf|xhtml\+xml)|image\/(jpeg|png|gif|webp))(;|$)/i.test(contentType)) {
          void res.body?.cancel(); throw new SourceRejectedError('Menu source has an unsupported or missing Content-Type.', 415);
        }
        const bytes = await sourceBytes(res, controller.signal);
        const finalUrl = responseUrls.get(res) ?? current.href;
        return { url: finalUrl, contentType, kind: pickExtractor(finalUrl, contentType), bytes };
      }
      throw new SourceRejectedError('Too many redirects.', 502);
    })()]);
  } finally { clearTimeout(timer); }
}

export function base64(bytes: Uint8Array): string {
  let s = "";
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

const IMAGE_TYPES = ["image/jpeg", "image/png", "image/gif", "image/webp"] as const;

/** What the model is shown for a source: page text, the PDF itself, or the image. */
export function sourceContent(src: FetchedSource): LlmContent[] {
  const header: LlmContent = { type: "text", text: `SOURCE URL: ${src.url}\nSOURCE TYPE: ${src.kind}` };
  if (src.kind === "pdf") return [{ type: "pdf", data: base64(src.bytes) }, header];
  if (src.kind === "image") {
    const mediaType = IMAGE_TYPES.find((t) => src.contentType.startsWith(t)) ?? "image/jpeg";
    return [{ type: "image", mediaType, data: base64(src.bytes) }, header];
  }
  return [header, { type: "text", text: `PAGE TEXT:\n${htmlToText(new TextDecoder().decode(src.bytes))}` }];
}

export function textOf(src: FetchedSource): string | null {
  return src.kind === "html" || src.kind === "ordering-page" ? htmlToText(new TextDecoder().decode(src.bytes)) : null;
}

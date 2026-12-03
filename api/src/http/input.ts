// Request input limits and shared schemas (red-team findings 5 and 8).
import type { MiddlewareHandler } from "hono";
import { bodyLimit } from "hono/body-limit";
import { z } from "zod";
import { MAX_UPLOAD_BYTES } from "../menu/scan";
import { isHttpUrl } from "./url";
export { isHttpUrl } from "./url";

export const MAX_JSON_BODY_BYTES = 64 * 1024;
// A multipart photo upload carries form boundaries and headers on top of the photo itself.
export const MAX_UPLOAD_BODY_BYTES = MAX_UPLOAD_BYTES + 64 * 1024;
export const MAX_URL_CHARS = 2048;
export const MAX_NAME_CHARS = 120;
export const MAX_ADDRESS_CHARS = 300;
export const MAX_AREA_CHARS = 80;
export const MAX_ID_CHARS = 64;
export const MAX_QUERY_CHARS = 100;
export const DEFAULT_PAGE_SIZE = 50;
// The whole catalog (a few hundred rows, ~200 bytes each) fits one page, so the home list is a single request.
export const MAX_PAGE_SIZE = 500;

/** An absolute http(s) link: the only kind the API stores or hands to the web app. */
export const httpUrl = z
  .string({ error: (iss) => (iss.input === undefined ? "is required" : "must be a text URL") })
  .trim()
  .max(MAX_URL_CHARS, `must be at most ${MAX_URL_CHARS} characters`)
  .refine(isHttpUrl, "must be an http:// or https:// link");

export const idString = z.string({ error: (iss) => (iss.input === undefined ? "is required" : "must be a text id") }).trim().min(1, "is required").max(MAX_ID_CHARS, "is too long");

/** Rejects request bodies over the cap with 413 before they are buffered. Photo uploads get a larger cap. */
export const requestSizeLimit: MiddlewareHandler = async (c, next) => {
  if (c.req.method === "GET" || c.req.method === "HEAD" || c.req.method === "OPTIONS") return next();
  const upload = /\/scan$/.test(c.req.path);
  const maxSize = upload ? MAX_UPLOAD_BODY_BYTES : MAX_JSON_BODY_BYTES;
  return bodyLimit({
    maxSize,
    onError: (ctx) => ctx.json({ error: `Request body is too large (limit ${Math.round(maxSize / 1024)} KB).` }, 413),
  })(c, next);
};

/** One readable sentence from zod issues, e.g. "profileId: is required". */
export function issueMessage(error: z.ZodError): string {
  return error.issues.map((i) => (i.path.length ? `${i.path.join(".")}: ${i.message}` : i.message)).join("; ");
}

/** Parses an optional non-negative integer query value within bounds; null when it is malformed. */
export function intParam(raw: string | undefined, fallback: number, max: number): number | null {
  if (raw === undefined || raw === "") return fallback;
  if (!/^\d{1,9}$/.test(raw)) return null;
  const n = Number(raw);
  return n > max ? null : n;
}

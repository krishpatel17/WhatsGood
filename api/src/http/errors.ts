import type { Context } from "hono";
import { HTTPException } from "hono/http-exception";
import { DeepSeekUnsupportedContent } from "../llm/deepseek";

/** D1 refuses writes for the rest of the day once an account passes its daily row-write limit. */
export const isD1LimitError = (err: unknown) =>
  err instanceof Error && /D1_ERROR/.test(err.message) && /(exceeded|limit)/i.test(err.message);

export const D1_LIMIT_MESSAGE = "We can't save changes right now because the database has reached its daily limit. Please try again later.";
export const INTERNAL_MESSAGE = "Something went wrong on our side. Please try again.";

/**
 * One JSON error shape for every unhandled failure, so the web app can show a real message instead of a bare
 * "Internal Server Error". A full database is temporary, so it is 503 with Retry-After, not 500.
 */
export function handleError(err: Error, c: Context) {
  if (err instanceof HTTPException) return err.getResponse();
  // A scanned PDF on a model that can't take PDF bytes: the diner can fix it with a photo, so say so.
  if (err instanceof DeepSeekUnsupportedContent) return c.json({ error: err.message }, 422);
  if (isD1LimitError(err)) {
    console.error("D1 write limit reached:", err.message);
    return c.json({ error: D1_LIMIT_MESSAGE }, 503, { "Retry-After": "3600" });
  }
  console.error("Unhandled error:", err);
  return c.json({ error: INTERNAL_MESSAGE }, 500);
}

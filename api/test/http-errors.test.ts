import { describe, expect, it, vi } from "vitest";
import { Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import { createApp } from "../src/app";
import { D1_LIMIT_MESSAGE, handleError, INTERNAL_MESSAGE, isD1LimitError } from "../src/http/errors";
import { testDb } from "./helpers/db";
import { authDeps } from "./helpers/auth";

// The message Cloudflare D1 returns once an account passes its daily row-write limit.
const D1_LIMIT = "D1_ERROR: Your account has exceeded D1's free tier daily row write limit. Upgrade to a paid plan or wait until tomorrow (midnight UTC) to continue.";
const JSON_HEADERS = { "content-type": "application/json" };

describe("API errors are JSON a diner can act on", () => {
  const app = new Hono();
  app.onError(handleError);
  app.get("/d1", () => { throw new Error(D1_LIMIT); });
  app.get("/boom", () => { throw new Error("db exploded"); });
  app.get("/teapot", () => { throw new HTTPException(418, { message: "short and stout" }); });

  it("[ai] unit: recognises D1's daily-limit error and nothing else", () => {
    expect(isD1LimitError(new Error(D1_LIMIT))).toBe(true);
    expect(isD1LimitError(new Error("D1_ERROR: no such table: profiles"))).toBe(false);
    expect(isD1LimitError(new Error("rate limit reached"))).toBe(false);
    expect(isD1LimitError("D1_ERROR limit")).toBe(false);
  });

  it("[ai] unit: a full database is a temporary 503 with a clear message and Retry-After", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const res = await app.request("/d1");
    expect(res.status).toBe(503);
    expect(res.headers.get("retry-after")).toBe("3600");
    expect(await res.json()).toEqual({ error: D1_LIMIT_MESSAGE });
  });

  it("[ai] unit: other failures are a JSON 500 that never leaks the internal error", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const res = await app.request("/boom");
    expect(res.status).toBe(500);
    const body = await res.json();
    expect(body).toEqual({ error: INTERNAL_MESSAGE });
    expect(JSON.stringify(body)).not.toContain("db exploded");
    expect(log).toHaveBeenCalled();
  });

  it("[ai] unit: deliberate HTTP errors keep their own status", async () => {
    expect((await app.request("/teapot")).status).toBe(418);
  });

  it("[ai] integration: saving a profile while D1 refuses writes returns the 503 message, not a bare 500", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const db = testDb();
    const prepare = db.prepare.bind(db);
    db.prepare = ((sql: string) => {
      const stmt = prepare(sql);
      if (/^\s*(INSERT|UPDATE)/i.test(sql)) stmt.run = async () => { throw new Error(D1_LIMIT); };
      return stmt;
    }) as typeof db.prepare;
    const res = await createApp({ ...authDeps, db }).request("/profiles", { method: "POST", headers: JSON_HEADERS, body: JSON.stringify({ allergies: ["peanut"] }) });
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ error: D1_LIMIT_MESSAGE });
  });
});

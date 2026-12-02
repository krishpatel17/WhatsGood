// Cost limits (red-team finding 4). Paid routes, those that can call the model or Apify, pass three
// gates before any work starts: a per-profile hourly limit, a global per-minute limit, and a daily
// cap on paid calls. Inside a request the model is wrapped so every call counts against the daily cap
// and a per-request call budget (the retry budget). Anything over a limit is a 429 that never reaches
// the model or Apify. Counters are fixed windows in D1, so they hold across Worker isolates.
import type { Context } from "hono";
import type { AppEnv } from "../app";
import type { Db } from "../db";
import type { Llm } from "../llm/types";
import { deny } from "../auth/access";

export type PaidTask = "recommend" | "menu_import" | "menu_scan" | "review_mentions";

export type Limits = {
  /** Paid requests one profile may start per hour. */
  profilePaidPerHour: number;
  /** Paid requests the whole app may start per minute. */
  globalPaidPerMinute: number;
  /** Model calls per UTC day, across everyone. */
  dailyModelCalls: number;
  /** Apify review runs per UTC day. */
  dailyApifyRuns: number;
  /** New profiles per client IP per hour, so fresh profiles can't be minted to dodge the per-profile limit. */
  profileCreatesPerIpPerHour: number;
  /** New restaurants one profile may add per hour. */
  restaurantCreatesPerHour: number;
  /** Most model calls one request may make, first tries and retries together. */
  callsPerRequest: Record<PaidTask, number>;
};

/** PDFs with more pages than this are rejected before any model call. */
export const MAX_PDF_PAGES = 30;
/** Retries a whole menu import may spend across all its pages. */
export const IMPORT_RETRY_BUDGET = 6;

export const DEFAULT_LIMITS: Limits = {
  profilePaidPerHour: 20,
  globalPaidPerMinute: 60,
  dailyModelCalls: 1500,
  dailyApifyRuns: 25,
  profileCreatesPerIpPerHour: 20,
  restaurantCreatesPerHour: 10,
  callsPerRequest: { recommend: 3, menu_scan: 3, menu_import: MAX_PDF_PAGES + IMPORT_RETRY_BUDGET, review_mentions: 12 },
};

const HOUR = 60 * 60 * 1000;
const MINUTE = 60 * 1000;
const DAY = 24 * HOUR;

/** Adds one to a fixed-window counter and returns the new count. */
export async function bump(db: Db, name: string, windowMs: number, now = Date.now()): Promise<number> {
  const start = Math.floor(now / windowMs) * windowMs;
  const row = await db
    .prepare("INSERT INTO usage_counters (key, count, expires_at) VALUES (?, 1, ?) ON CONFLICT(key) DO UPDATE SET count = count + 1 RETURNING count")
    .bind(`${name}@${start}`, new Date(start + windowMs).toISOString())
    .first<{ count: number }>();
  // Old windows are never read again; clear them now and then.
  if (Math.random() < 0.02) await db.prepare("DELETE FROM usage_counters WHERE expires_at < ?").bind(new Date(now).toISOString()).run();
  return row?.count ?? 1;
}

/** The current count in a window, without adding to it. */
export async function peek(db: Db, name: string, windowMs: number, now = Date.now()): Promise<number> {
  const start = Math.floor(now / windowMs) * windowMs;
  const row = await db.prepare("SELECT count FROM usage_counters WHERE key = ?").bind(`${name}@${start}`).first<{ count: number }>();
  return row?.count ?? 0;
}

export function limitsOf(c: Context<AppEnv>): Limits {
  return c.get("deps").limits ?? DEFAULT_LIMITS;
}

const BUSY = "Too many requests right now. Wait a minute and try again.";
const SPENT = "Today's limit for menu reading and picks is used up. Quick picks still work; try again tomorrow.";

/** Counts one hit against `name` and rejects with 429 once it passes `max` in the window. */
export async function rateLimit(db: Db, name: string, max: number, windowMs: number, message = BUSY): Promise<void> {
  if ((await bump(db, name, windowMs)) > max) deny(429, message);
}

/**
 * Gate for a route that may call the model. Rejects before any work when the caller is over a limit,
 * then swaps in a model that counts every call. Admins skip the request-rate limits but not the daily cap.
 */
export async function paidGate(c: Context<AppEnv>, task: PaidTask, profileId: string | null): Promise<void> {
  const deps = c.get("deps");
  const limits = limitsOf(c);
  if (!c.get("auth").admin) {
    await edgeLimit(deps.edgeLimits?.paid, `paid:ip:${clientIp(c)}`);
    await rateLimit(deps.db, `paid:profile:${profileId}`, limits.profilePaidPerHour, HOUR);
    await rateLimit(deps.db, "paid:global", limits.globalPaidPerMinute, MINUTE);
  }
  if ((await peek(deps.db, "model:day", DAY)) >= limits.dailyModelCalls) deny(429, SPENT);
  c.set("deps", { ...deps, llm: meteredLlm(deps.llm, deps.db, limits.dailyModelCalls, limits.callsPerRequest[task]) });
}

/** Wraps the model so each call first takes one unit of the daily cap and of this request's call budget. */
export function meteredLlm(llm: Llm, db: Db, dailyCap: number, perRequest: number): Llm {
  let calls = 0;
  return {
    ...llm,
    async json(req) {
      if (++calls > perRequest) deny(429, "This request used up its retries. Try again later.");
      if ((await bump(db, "model:day", DAY)) > dailyCap) deny(429, SPENT);
      return llm.json(req);
    },
  };
}

/** Cloudflare's in-memory rate limiter (a `ratelimits` binding): counts per key without touching D1. */
export type EdgeLimiter = { limit(options: { key: string }): Promise<{ success: boolean }> };

/** The caller's address as Cloudflare reports it. */
export const clientIp = (c: Context<AppEnv>) => c.req.header("cf-connecting-ip") ?? "unknown";

/**
 * First line of defence for routes that can call the model or create rows: a per-IP limit kept in Cloudflare's
 * memory, checked before any D1 counter is written. Spam is turned away without spending the account's daily D1
 * writes (which every counter bump costs) or model calls. Skipped when the binding is absent (tests, local dev).
 */
export async function edgeLimit(limiter: EdgeLimiter | undefined, key: string, message = BUSY): Promise<void> {
  if (!limiter) return;
  const { success } = await limiter.limit({ key });
  if (!success) deny(429, message);
}

/** Takes one Apify run from the daily cap, or rejects before Apify is called. */
export async function takeApifyRun(c: Context<AppEnv>): Promise<void> {
  await rateLimit(c.get("deps").db, "apify:day", limitsOf(c).dailyApifyRuns, DAY, "Today's review-fetch limit is used up.");
}

export const windows = { HOUR, MINUTE, DAY };

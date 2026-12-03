import { Hono } from "hono";
import { handleError } from "./http/errors";
import { cors } from "hono/cors";
import type { Blobs } from "./blobs";
import type { Db } from "./db";
import { selectLlm } from "./llm/select";
import type { Llm } from "./llm/types";
import { profileRoutes } from "./profile/routes";
import { restaurantRoutes } from "./restaurants/routes";
import { recommendationRoutes } from "./feedback/routes";
import { auditPicks } from "./audit/audit";
import { adminOnly, type Auth, readAuth } from "./auth/access";
import { approveRestaurant, deleteRestaurant, pendingRestaurants, unlistedRestaurantIds } from "./restaurants/repo";
import { DEFAULT_LIMITS, type Limits, type EdgeLimiter } from "./limits/limits";
import { requestSizeLimit } from "./http/input";

export type Env = {
  DB: D1Database;
  BUCKET: R2Bucket;
  ANTHROPIC_API_KEY?: string;
  /** Use DeepSeek for text requests; images and PDFs still need ANTHROPIC_API_KEY. */
  DEEPSEEK_API_KEY?: string;
  /** Optional DeepSeek model id (default deepseek-chat). */
  DEEPSEEK_MODEL?: string;
  /** Optional DeepSeek image model id (default deepseek-flash), used for photo scans when ANTHROPIC_API_KEY is unset. */
  DEEPSEEK_VISION_MODEL?: string;
  APIFY_TOKEN?: string;
  /** Signs profile tokens (at least 16 characters). Without it no profile can be created or used. */
  PROFILE_TOKEN_SECRET?: string;
  /** Sent as X-Admin-Token by admins (at least 16 characters). Without it every admin route is closed. */
  ADMIN_TOKEN?: string;
  /** Additional comma-separated restaurant IDs to hide from the catalog in this environment. */
  HIDDEN_RESTAURANT_IDS?: string;
  /** Optional overrides for the daily caps on paid calls. */
  DAILY_MODEL_CALL_CAP?: string;
  DAILY_APIFY_RUN_CAP?: string;
  /** Local development only: see scripts/subscription-bridge.ts. */
  LLM_BRIDGE_URL?: string;
  LLM_BRIDGE_PROVIDER?: string;
  LLM_BRIDGE_MODEL?: string;
  /** In-memory per-IP limits (wrangler.toml `ratelimits`), checked before any D1 write. */
  PAID_IP_LIMITER?: RateLimit;
  SIGNUP_IP_LIMITER?: RateLimit;
};

export type Deps = {
  db: Db;
  blobs: Blobs;
  llm: Llm;
  fetch: typeof fetch;
  apifyToken?: string;
  authSecret?: string;
  adminToken?: string;
  hiddenRestaurantIds?: ReadonlySet<string>;
  /** Rate limits and caps; DEFAULT_LIMITS when unset. */
  limits?: Limits;
  /** Cloudflare's in-memory per-IP limiters; absent in tests and plain local runs. */
  edgeLimits?: { paid?: EdgeLimiter; signup?: EdgeLimiter };
};

export type AppEnv = { Bindings: Env; Variables: { deps: Deps; auth: Auth } };

const capOverride = (v: string | undefined) => (v && /^\d+$/.test(v) ? Number(v) : undefined);

export function depsFromEnv(env: Env | undefined): Partial<Deps> {
  if (!env) return {};
  const llm = selectLlm({ apiKey: env.ANTHROPIC_API_KEY, bridgeUrl: env.LLM_BRIDGE_URL, bridgeProvider: env.LLM_BRIDGE_PROVIDER, bridgeModel: env.LLM_BRIDGE_MODEL, deepseekApiKey: env.DEEPSEEK_API_KEY, deepseekModel: env.DEEPSEEK_MODEL, deepseekVisionModel: env.DEEPSEEK_VISION_MODEL });
  const models = capOverride(env.DAILY_MODEL_CALL_CAP);
  const apify = capOverride(env.DAILY_APIFY_RUN_CAP);
  const limits = models !== undefined || apify !== undefined
    ? { ...DEFAULT_LIMITS, dailyModelCalls: models ?? DEFAULT_LIMITS.dailyModelCalls, dailyApifyRuns: apify ?? DEFAULT_LIMITS.dailyApifyRuns }
    : undefined;
  return {
    db: env.DB, blobs: env.BUCKET, llm, fetch: (input, init) => fetch(input, init), apifyToken: env.APIFY_TOKEN,
    authSecret: env.PROFILE_TOKEN_SECRET, adminToken: env.ADMIN_TOKEN, ...(limits ? { limits } : {}),
    edgeLimits: { paid: env.PAID_IP_LIMITER, signup: env.SIGNUP_IP_LIMITER },
    hiddenRestaurantIds: env.HIDDEN_RESTAURANT_IDS
      ? new Set(env.HIDDEN_RESTAURANT_IDS.split(",").map((id) => id.trim()).filter(Boolean))
      : undefined,
  };
}

/** Builds the API. Tests pass in-memory dependencies; production builds them from the Worker env. */
export function createApp(override: Partial<Deps> = {}) {
  const app = new Hono<AppEnv>();
  app.onError(handleError);
  // Browsers may reuse a passed preflight for 2 hours (Chrome's cap), so keyed requests skip the extra round trip.
  app.use("*", cors({ origin: "*", maxAge: 7200 }));
  app.use("*", requestSizeLimit);
  app.use("*", async (c, next) => {
    c.set("deps", { ...depsFromEnv(c.env), ...override } as Deps);
    await next();
  });
  app.use("*", readAuth);

  app.get("/health", (c) => c.json({ ok: true }));
  app.route("/profiles", profileRoutes);
  app.route("/restaurants", restaurantRoutes);
  app.route("/recommendations", recommendationRoutes);
  app.get("/admin/audit", adminOnly, async (c) => c.json(await auditPicks(c.get("deps").db)));
  // Review queue for restaurants diners added: list, approve (it joins the public list), or reject (deleted).
  app.get("/admin/restaurants/pending", adminOnly, async (c) => c.json({ pending: await pendingRestaurants(c.get("deps").db) }));
  app.post("/admin/restaurants/:id/approve", adminOnly, async (c) => {
    if (!(await approveRestaurant(c.get("deps").db, c.req.param("id")))) return c.json({ error: "not waiting for review" }, 404);
    return c.json({ id: c.req.param("id"), listed: true });
  });
  app.delete("/admin/restaurants/:id", adminOnly, async (c) => {
    const { db } = c.get("deps");
    // Only a restaurant still waiting for review can be rejected; listed ones are never deleted from here.
    if (!(await unlistedRestaurantIds(db)).has(c.req.param("id"))) return c.json({ error: "not waiting for review" }, 404);
    await deleteRestaurant(db, c.req.param("id"));
    return c.json({ id: c.req.param("id"), deleted: true });
  });
  return app;
}

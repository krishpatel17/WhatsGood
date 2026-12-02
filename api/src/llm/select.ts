import { anthropicLlm } from "./anthropic";
import { bridgeLlm, isLoopbackUrl } from "./bridge";
import { deepseekLlm, routedLlm } from "./deepseek";
import type { Llm } from "./types";

/** Legacy URLs select Claude; explicit configurations never silently fall back to the API. */
/**
 * Order: a local login bridge (development), then DeepSeek when DEEPSEEK_API_KEY is set (text via deepseek-chat; images
 * and PDFs via Claude when ANTHROPIC_API_KEY is also set, otherwise images via deepseek-flash, whose chat API takes no
 * PDF bytes), then the Anthropic API.
 */
export function selectLlm(opts: { apiKey?: string; bridgeUrl?: string; bridgeProvider?: string; bridgeModel?: string; deepseekApiKey?: string; deepseekModel?: string; deepseekVisionModel?: string }): Llm {
  if (opts.bridgeProvider && !["claude", "codex"].includes(opts.bridgeProvider)) throw new Error("Unknown LLM_BRIDGE_PROVIDER; use claude or codex");
  if (opts.bridgeProvider && !opts.bridgeUrl) throw new Error("LLM_BRIDGE_URL is required when a bridge provider is selected");
  if (opts.bridgeProvider && !isLoopbackUrl(opts.bridgeUrl!)) throw new Error("An explicit bridge must use a loopback HTTP(S) URL");
  if (opts.bridgeUrl && isLoopbackUrl(opts.bridgeUrl)) return bridgeLlm({ url: opts.bridgeUrl, provider: (opts.bridgeProvider || "claude") as "claude" | "codex", model: opts.bridgeModel, fetch: (input, init) => fetch(input, init) });
  if (opts.deepseekApiKey) {
    const text = { ...deepseekLlm({ apiKey: opts.deepseekApiKey, model: opts.deepseekModel }), kind: "deepseek" as const };
    const vision = opts.apiKey ? anthropicLlm({ apiKey: opts.apiKey }) : deepseekLlm({ apiKey: opts.deepseekApiKey, model: opts.deepseekVisionModel, vision: true });
    return { ...routedLlm(text, vision), kind: "deepseek" as const };
  }
  return anthropicLlm({ apiKey: opts.apiKey });
}

export type LlmPath = "claude-login-bridge" | "codex-login-bridge" | "anthropic-api" | "deepseek-api";

/** Recorded with validation results, so a report can say how its model calls were made. */
export const llmPath = (llm: Llm): LlmPath =>
  llm.kind === "deepseek" ? "deepseek-api" : llm.kind === "bridge" ? (llm.provider === "codex" ? "codex-login-bridge" : "claude-login-bridge") : "anthropic-api";

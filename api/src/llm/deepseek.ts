import { z } from "zod";
import type { Llm, LlmContent, LlmMessage, LlmRequest, LlmResponse } from "./types";

export const DEEPSEEK_URL = "https://api.deepseek.com/chat/completions";
/** Override with DEEPSEEK_MODEL to pin a newer model without a code change. */
export const DEEPSEEK_DEFAULT_MODEL = "deepseek-chat";
export const DEEPSEEK_MAX_TOKENS = 8192;

/** DeepSeek's chat models read text only; photo scans and PDF menus need a model that reads images. */
export class DeepSeekUnsupportedContent extends Error {
  constructor() {
    super("DeepSeek can't read images or PDFs. Set ANTHROPIC_API_KEY to scan photos and PDF menus.");
  }
}

export const hasVisualContent = (messages: LlmMessage[]) =>
  messages.some((m) => typeof m.content !== "string" && m.content.some((c) => c.type !== "text"));

function toText(content: LlmMessage["content"]): string {
  if (typeof content === "string") return content;
  return content
    .map((c: LlmContent) => {
      if (c.type !== "text") throw new DeepSeekUnsupportedContent();
      return c.text;
    })
    .join("\n\n");
}

/**
 * JSON mode returns a JSON object but does not enforce a shape, so the schema goes in the system prompt.
 * Callers validate every answer themselves (the guardrails never trust model output).
 */
export function jsonInstruction(schema: z.ZodType): string {
  const { $schema: _draft, ...jsonSchema } = z.toJSONSchema(schema);
  return `\n\nRespond with one JSON object only, no prose or code fences, matching this JSON Schema:\n${JSON.stringify(jsonSchema)}`;
}

type ChatResponse = {
  choices?: { message?: { content?: string | null }; finish_reason?: string }[];
  usage?: { prompt_tokens?: number; completion_tokens?: number };
};

/** DeepSeek (OpenAI-compatible chat completions) implementation of the Llm interface, text only. */
export function deepseekLlm(opts: { apiKey: string; model?: string; fetch?: typeof fetch }): Llm {
  const doFetch = opts.fetch ?? ((input, init) => fetch(input, init));
  const model = opts.model || DEEPSEEK_DEFAULT_MODEL;
  return {
    model,
    async json(req: LlmRequest): Promise<LlmResponse> {
      const messages = [
        { role: "system", content: req.system + jsonInstruction(req.schema) },
        ...req.messages.map((m) => ({ role: m.role, content: toText(m.content) })),
      ];
      const res = await doFetch(DEEPSEEK_URL, {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${opts.apiKey}` },
        body: JSON.stringify({ model, messages, response_format: { type: "json_object" }, max_tokens: DEEPSEEK_MAX_TOKENS, stream: false }),
        signal: req.signal,
      });
      if (!res.ok) {
        // The body is DeepSeek's error message; the key is never echoed.
        const detail = (await res.text().catch(() => "")).slice(0, 200);
        throw new Error(`DeepSeek API ${res.status}${detail ? `: ${detail}` : ""}`);
      }
      const body = (await res.json()) as ChatResponse;
      const choice = body.choices?.[0];
      const raw = choice?.message?.content ?? "";
      const usage = { input_tokens: body.usage?.prompt_tokens ?? 0, output_tokens: body.usage?.completion_tokens ?? 0 };
      // A cut-off answer is not a complete menu or pick list, so it counts as no JSON and the caller retries.
      if (choice?.finish_reason === "length") return { data: null, raw, usage };
      try {
        return { data: JSON.parse(raw), raw, usage };
      } catch {
        return { data: null, raw, usage };
      }
    },
  };
}

/** Text requests go to DeepSeek; image and PDF requests go to the vision model, or fail clearly without one. */
export function routedLlm(text: Llm, vision: Llm | null): Llm {
  return {
    model: text.model,
    json(req) {
      if (!hasVisualContent(req.messages)) return text.json(req);
      if (!vision) return Promise.reject(new DeepSeekUnsupportedContent());
      return vision.json(req);
    },
  };
}

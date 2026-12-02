import { describe, expect, it } from "vitest";
import { z } from "zod";
import { DEEPSEEK_DEFAULT_MODEL, DEEPSEEK_URL, DeepSeekUnsupportedContent, deepseekLlm, routedLlm } from "../src/llm/deepseek";
import { llmPath, selectLlm } from "../src/llm/select";
import type { Llm, LlmRequest } from "../src/llm/types";

const KEY = "sk-test-not-a-real-key";
const schema = z.object({ dishes: z.array(z.object({ name: z.string() })) });
const req = (over: Partial<LlmRequest> = {}): LlmRequest => ({ task: "test", system: "Read the menu.", schema, messages: [{ role: "user", content: "Soup $8" }], ...over });

function fakeDeepSeek(reply: { status?: number; body?: unknown; text?: string }) {
  const calls: { url: string; init: RequestInit }[] = [];
  const fetch = (async (url: string, init: RequestInit) => {
    calls.push({ url, init });
    if (reply.text !== undefined) return new Response(reply.text, { status: reply.status ?? 200 });
    return new Response(JSON.stringify(reply.body), { status: reply.status ?? 200, headers: { "content-type": "application/json" } });
  }) as unknown as typeof globalThis.fetch;
  return { fetch, calls };
}
const ok = (content: string, finish = "stop") => ({ choices: [{ message: { content }, finish_reason: finish }], usage: { prompt_tokens: 120, completion_tokens: 30 } });

describe("DeepSeek provider", () => {
  it("[ai] unit: sends a JSON-mode chat request with the schema in the system prompt", async () => {
    const { fetch, calls } = fakeDeepSeek({ body: ok('{"dishes":[{"name":"Soup"}]}') });
    await deepseekLlm({ apiKey: KEY, fetch }).json(req({ messages: [{ role: "user", content: [{ type: "text", text: "Soup $8" }, { type: "text", text: "Stew $13" }] }] }));
    expect(calls[0].url).toBe(DEEPSEEK_URL);
    expect((calls[0].init.headers as Record<string, string>).authorization).toBe(`Bearer ${KEY}`);
    const body = JSON.parse(String(calls[0].init.body));
    expect(body).toMatchObject({ model: DEEPSEEK_DEFAULT_MODEL, response_format: { type: "json_object" }, stream: false });
    expect(body.messages[0].role).toBe("system");
    expect(body.messages[0].content).toContain("Read the menu.");
    expect(body.messages[0].content).toMatch(/JSON Schema/);
    expect(body.messages[0].content).toContain('"dishes"');
    expect(body.messages[1]).toEqual({ role: "user", content: "Soup $8\n\nStew $13" });
  });

  it("[ai] unit: parses the answer and maps token usage; a pinned model is sent", async () => {
    const { fetch, calls } = fakeDeepSeek({ body: ok('{"dishes":[{"name":"Soup"}]}') });
    const llm = deepseekLlm({ apiKey: KEY, model: "deepseek-v4-flash", fetch });
    const res = await llm.json(req());
    expect(llm.model).toBe("deepseek-v4-flash");
    expect(JSON.parse(String(calls[0].init.body)).model).toBe("deepseek-v4-flash");
    expect(res).toEqual({ data: { dishes: [{ name: "Soup" }] }, raw: '{"dishes":[{"name":"Soup"}]}', usage: { input_tokens: 120, output_tokens: 30 } });
  });

  it("[ai] unit: non-JSON and cut-off answers come back as no data, so callers retry", async () => {
    const notJson = await deepseekLlm({ apiKey: KEY, fetch: fakeDeepSeek({ body: ok("Here is the menu: soup") }).fetch }).json(req());
    expect(notJson.data).toBeNull();
    const cutOff = await deepseekLlm({ apiKey: KEY, fetch: fakeDeepSeek({ body: ok('{"dishes":[]}', "length") }).fetch }).json(req());
    expect(cutOff.data).toBeNull();
  });

  it("[ai] unit: an API error is thrown with its status and never echoes the key", async () => {
    const { fetch } = fakeDeepSeek({ status: 402, text: '{"error":{"message":"Insufficient Balance"}}' });
    const err = await deepseekLlm({ apiKey: KEY, fetch }).json(req()).catch((e: Error) => e);
    expect(String(err)).toMatch(/DeepSeek API 402: .*Insufficient Balance/);
    expect(String(err)).not.toContain(KEY);
  });

  it("[ai] unit: images and PDFs are refused by DeepSeek, routed to the vision model, or fail clearly without one", async () => {
    const photo = req({ messages: [{ role: "user", content: [{ type: "image", mediaType: "image/jpeg", data: "AAAA" }] }] });
    const pdf = req({ messages: [{ role: "user", content: [{ type: "pdf", data: "AAAA" }] }] });
    const { fetch, calls } = fakeDeepSeek({ body: ok("{}") });
    await expect(deepseekLlm({ apiKey: KEY, fetch }).json(photo)).rejects.toBeInstanceOf(DeepSeekUnsupportedContent);
    expect(calls).toHaveLength(0);

    const seen: string[] = [];
    const vision: Llm = { async json(r) { seen.push(r.task); return { data: { ok: true }, raw: "{}", usage: { input_tokens: 1, output_tokens: 1 } }; } };
    const routed = routedLlm(deepseekLlm({ apiKey: KEY, fetch }), vision);
    expect((await routed.json({ ...photo, task: "scan" })).data).toEqual({ ok: true });
    expect((await routed.json({ ...pdf, task: "pdf" })).data).toEqual({ ok: true });
    await routed.json(req({ task: "text" }));
    expect(seen).toEqual(["scan", "pdf"]);
    expect(calls).toHaveLength(1);

    await expect(routedLlm(deepseekLlm({ apiKey: KEY, fetch }), null).json(photo)).rejects.toThrow(/vision model/);
  });

  it("[ai] unit: selectLlm picks DeepSeek when its key is set, but a local bridge still wins", () => {
    expect(llmPath(selectLlm({ deepseekApiKey: KEY }))).toBe("deepseek-api");
    expect(selectLlm({ deepseekApiKey: KEY, deepseekModel: "deepseek-v4-flash" }).model).toBe("deepseek-v4-flash");
    expect(llmPath(selectLlm({ deepseekApiKey: KEY, bridgeUrl: "http://127.0.0.1:8790", bridgeProvider: "claude" }))).toBe("claude-login-bridge");
    expect(llmPath(selectLlm({ apiKey: "sk-ant-test" }))).toBe("anthropic-api");
  });
});

describe("DeepSeek vision (deepseek-flash)", () => {
  it("[ai] DSV-01 unit: images are sent as base64 data-URL image_url parts to deepseek-flash, in JSON mode", async () => {
    const { fetch, calls } = fakeDeepSeek({ body: ok('{"is_menu":false}') });
    const photo = req({ messages: [{ role: "user", content: [{ type: "image", mediaType: "image/png", data: "iVBORw0K" }, { type: "text", text: "SOURCE TYPE: photo" }] }] });
    const res = await deepseekLlm({ apiKey: KEY, fetch, vision: true }).json(photo);
    expect(res.data).toEqual({ is_menu: false });
    const body = JSON.parse(String(calls[0].init?.body));
    expect(body.model).toBe("deepseek-flash");
    expect(body.response_format).toEqual({ type: "json_object" });
    expect(body.messages[1].content).toEqual([
      { type: "image_url", image_url: { url: "data:image/png;base64,iVBORw0K", detail: "high" } },
      { type: "text", text: "SOURCE TYPE: photo" },
    ]);
  });

  it("[ai] DSV-02 unit: retried assistant turns stay text, and PDF bytes are refused with a take-a-photo message", async () => {
    const { fetch, calls } = fakeDeepSeek({ body: ok("{}") });
    const llm = deepseekLlm({ apiKey: KEY, fetch, vision: true });
    await llm.json(req({ messages: [{ role: "user", content: [{ type: "image", mediaType: "image/jpeg", data: "AAAA" }] }, { role: "assistant", content: "{}" }, { role: "user", content: "fix it" }] }));
    const sent = JSON.parse(String(calls[0].init?.body)).messages;
    expect(sent[2]).toEqual({ role: "assistant", content: "{}" });
    expect(sent[3]).toEqual({ role: "user", content: "fix it" });
    const err = await llm.json(req({ messages: [{ role: "user", content: [{ type: "pdf", data: "AAAA" }] }] })).catch((e: Error) => e);
    expect(err).toBeInstanceOf(DeepSeekUnsupportedContent);
    expect(String(err)).toMatch(/Take a photo of the menu instead/);
  });

  it("[ai] DSV-03 unit: with only a DeepSeek key, photo scans route to deepseek-flash instead of failing", async () => {
    const seen: string[] = [];
    const fetch = (async (_url: string, init?: RequestInit) => {
      seen.push(JSON.parse(String(init?.body)).model);
      return Response.json({ choices: [{ message: { content: "{}" }, finish_reason: "stop" }], usage: {} });
    }) as typeof globalThis.fetch;
    const orig = globalThis.fetch;
    globalThis.fetch = fetch;
    try {
      const llm = selectLlm({ deepseekApiKey: KEY });
      await llm.json(req({ messages: [{ role: "user", content: [{ type: "image", mediaType: "image/jpeg", data: "AAAA" }] }] }));
      await llm.json(req());
    } finally {
      globalThis.fetch = orig;
    }
    expect(seen).toEqual(["deepseek-flash", "deepseek-chat"]);
  });
});

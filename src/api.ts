// phones and tablets can't run Claude Code, so they talk to the API with the user's key
import Anthropic from "@anthropic-ai/sdk";
import type { Call, StreamHandlers } from "./claude.ts";
import { t } from "./i18n.ts";

// the CLI takes short names, the API wants full ids
const IDS: Record<string, string> = { opus: "claude-opus-5-5", sonnet: "claude-sonnet-5-5", haiku: "claude-haiku-5-5" };

function client(apiKey: string | undefined) {
  if (!apiKey) throw new Error(t("noApiKey"));
  return new Anthropic({ apiKey, dangerouslyAllowBrowser: true });
}

// structured output wants additionalProperties: false on every object
export function strict(schema: any): any {
  if (Array.isArray(schema)) return schema.map(strict);
  if (typeof schema !== "object" || schema === null) return schema;
  const copy = Object.fromEntries(Object.entries(schema).map(([key, value]) => [key, strict(value)]));
  return schema.type === "object" ? { ...copy, additionalProperties: false } : copy;
}

async function send(call: Call, schema: object | undefined, on?: StreamHandlers) {
  const model = IDS[call.model] ?? (call.model || IDS.sonnet);
  // haiku has no server-side fallback
  const fallback = model === IDS.opus || model === IDS.sonnet;
  const stream = client(call.apiKey).beta.messages.stream(
    {
      model,
      max_tokens: 64000,
      system: call.system,
      messages: [{ role: "user", content: [...((call.files ?? []) as Anthropic.Beta.BetaContentBlockParam[]), { type: "text", text: call.prompt }] }],
      thinking: { type: "adaptive", display: on?.thinking ? "summarized" : "omitted" },
      cache_control: { type: "ephemeral" },
      ...(schema && { output_config: { format: { type: "json_schema" as const, schema: strict(schema) } } }),
      ...(fallback && { betas: ["server-side-fallback-2026-07-01"], fallbacks: "default" as const }),
    },
    { signal: call.signal },
  );
  if (on) {
    stream.on("text", (chunk) => on.text(chunk));
    stream.on("thinking", (chunk) => on.thinking?.(chunk));
  }
  try {
    const message = await stream.finalMessage();
    if (message.stop_reason === "refusal") throw new Error(t("refused"));
    return message.content.map((block) => (block.type === "text" ? block.text : "")).join("");
  } catch (error) {
    if (call.signal.aborted) throw new Error(t("stopped"));
    if (error instanceof Anthropic.AuthenticationError) throw new Error(t("badApiKey"));
    throw error;
  }
}

export async function chat(call: Call, on: StreamHandlers) {
  return { text: await send(call, undefined, on), sessionId: "", isError: false };
}

export async function ask<T = string>(call: Call, schema?: object): Promise<T> {
  const text = await send(call, schema);
  if (!schema) return text as T;
  try {
    return JSON.parse(text) as T;
  } catch {
    throw new Error(t("badFormat"));
  }
}

// listing models costs nothing, so it doubles as a key check
export async function checkKey(apiKey: string | undefined, signal: AbortSignal) {
  try {
    await client(apiKey).models.list({ limit: 1 }, { signal });
  } catch (error) {
    if (error instanceof Anthropic.AuthenticationError) throw new Error(t("badApiKey"));
    throw error;
  }
}

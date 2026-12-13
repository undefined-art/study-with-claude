import { t } from "./i18n.ts";

// text only, no tools/MCP/hooks
const BASE_ARGS = ["-p", "--safe-mode", "--tools", "", "--strict-mcp-config"];
const BACKGROUND_TIMEOUT_MS = 180_000;

export interface Call {
  bin: string;
  model: string;
  system: string;
  prompt: string;
  files?: object[]; // chat only
  apiKey?: string; // mobile only
  signal: AbortSignal;
}

// node modules are loaded on use: this file also ships to phones, where they don't exist
const node = () => ({
  ...(require("node:child_process") as typeof import("node:child_process")),
  ...(require("node:fs") as typeof import("node:fs")),
  ...(require("node:os") as typeof import("node:os")),
  ...(require("node:path") as typeof import("node:path")),
});

export function resolveBin(bin: string): string {
  const value = bin.trim() || "~/.local/bin/claude";
  return value.startsWith("~/") ? node().join(node().homedir(), value.slice(2)) : value;
}

interface RunOptions {
  signal: AbortSignal;
  input?: string;
  onLine?: (line: string) => void;
  timeout?: number;
}

function run(bin: string, args: string[], { signal, input = "", onLine, timeout }: RunOptions) {
  const { spawn, mkdirSync, tmpdir, join } = node();
  // --resume needs the same cwd
  const cwd = join(tmpdir(), "study-with-claude");
  mkdirSync(cwd, { recursive: true });
  const env = { ...process.env };
  delete env.ANTHROPIC_API_KEY; // use the subscription, not API billing

  return new Promise<{ stdout: string; stderr: string; code: number | null }>((resolve, reject) => {
    if (signal.aborted) return reject(new Error(t("stopped")));
    const path = resolveBin(bin);
    const child = spawn(path, args, { cwd, env, timeout });
    const stop = () => child.kill();
    signal.addEventListener("abort", stop, { once: true });
    let stdout = "";
    let stderr = "";
    let pending = "";
    child.stdout.setEncoding("utf8").on("data", (chunk: string) => {
      if (!onLine) return void (stdout += chunk);
      const lines = (pending + chunk).split("\n");
      pending = lines.pop() ?? "";
      lines.forEach(onLine);
    });
    child.stderr.setEncoding("utf8").on("data", (chunk: string) => (stderr += chunk));
    child.on("error", (error: NodeJS.ErrnoException) => {
      reject(error.code === "ENOENT" ? new Error(t("notFound", { bin: path })) : error);
    });
    child.on("close", (code, killSignal) => {
      signal.removeEventListener("abort", stop);
      if (pending && onLine) onLine(pending);
      if (killSignal || signal.aborted) reject(new Error(signal.aborted ? t("stopped") : t("timeout")));
      else resolve({ stdout, stderr, code });
    });
    child.stdin.on("error", () => {}); // may exit early, 'close' handles it
    child.stdin.end(input);
  });
}

const callArgs = (call: Call) => [...BASE_ARGS, "--system-prompt", call.system, "--model", call.model || "sonnet"];

export async function checkConnection(bin: string, signal: AbortSignal): Promise<boolean> {
  const { stdout } = await run(bin, ["auth", "status"], { signal, timeout: 20_000 });
  try {
    return JSON.parse(stdout).loggedIn === true;
  } catch {
    return false;
  }
}

export interface StreamEvent {
  delta?: string;
  thinking?: string;
  result?: { text: string; sessionId: string; isError: boolean };
}

export function parseStreamLine(line: string): StreamEvent {
  let data: any;
  try {
    data = JSON.parse(line);
  } catch {
    return {};
  }
  const delta = data.type === "stream_event" ? data.event?.delta : undefined;
  if (delta?.type === "text_delta") return { delta: delta.text };
  if (delta?.type === "thinking_delta") return { thinking: delta.thinking };
  if (data.type === "result") {
    const text = data.result ?? data.errors?.join("\n") ?? data.subtype ?? "";
    return { result: { text, sessionId: data.session_id, isError: !!data.is_error } };
  }
  return {};
}

export interface StreamHandlers {
  text: (chunk: string) => void;
  thinking?: (chunk: string) => void;
}

export async function chat(call: Call, sessionId: string | undefined, on: StreamHandlers) {
  const args = [...callArgs(call), "--output-format", "stream-json", "--verbose", "--include-partial-messages"];
  if (sessionId) args.push("--resume", sessionId);
  // reasoning comes back empty without this
  if (on.thinking) args.push("--thinking-display", "summarized");
  let input = call.prompt;
  if (call.files?.length) {
    args.push("--input-format", "stream-json");
    const content = [...call.files, { type: "text", text: call.prompt }];
    input = `${JSON.stringify({ type: "user", message: { role: "user", content } })}\n`;
  }
  let result: StreamEvent["result"];
  const { stderr, code } = await run(call.bin, args, {
    signal: call.signal,
    input,
    onLine: (line) => {
      const event = parseStreamLine(line);
      if (event.delta) on.text(event.delta);
      if (event.thinking) on.thinking?.(event.thinking);
      if (event.result) result = event.result;
    },
  });
  if (!result && on.thinking && stderr.includes("thinking-display")) {
    return chat(call, sessionId, { text: on.text }); // old CLI
  }
  if (!result || result.isError || code !== 0) {
    throw new Error(result?.text || stderr.trim() || t("exitCode", { code: String(code) }));
  }
  return result;
}

export async function ask<T = string>(call: Call, schema?: object): Promise<T> {
  const args = [...callArgs(call), "--output-format", "json", "--no-session-persistence"];
  if (schema) args.push("--json-schema", JSON.stringify(schema));
  const { stdout, stderr, code } = await run(call.bin, args, {
    signal: call.signal,
    input: call.prompt,
    timeout: BACKGROUND_TIMEOUT_MS,
  });
  let data: any;
  try {
    data = JSON.parse(stdout);
  } catch {
    throw new Error(stderr.trim() || stdout.trim() || t("exitCode", { code: String(code) }));
  }
  if (data.is_error || code !== 0) throw new Error(data.result || stderr.trim() || t("exitCode", { code: String(code) }));
  const value = schema ? data.structured_output : data.result;
  if (value === undefined) throw new Error(t("badFormat"));
  return value as T;
}

export interface Limit {
  percent: number;
  resets?: string;
}

export interface Usage {
  fiveHours?: Limit;
  week?: Limit;
}

// parses /usage text. if the wording changes the meter just hides
export function parseUsage(text: string): Usage {
  const read = (label: string): Limit | undefined => {
    const match = new RegExp(`^Current ${label}: (\\d+)% used(?: · resets (.+))?$`, "m").exec(text);
    return match ? { percent: Number(match[1]), resets: match[2] } : undefined;
  };
  return { fiveHours: read("session"), week: read("week \\(all models\\)") };
}

// local command, costs nothing
export async function fetchUsage(bin: string, signal: AbortSignal): Promise<Usage> {
  const args = [...BASE_ARGS, "--no-session-persistence", "--output-format", "json", "/usage"];
  const { stdout } = await run(bin, args, { signal, timeout: 30_000 });
  return parseUsage(JSON.parse(stdout).result ?? "");
}

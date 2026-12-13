import { chat as apiChat, strict } from "../src/api.ts";
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { addLines, linkLine, splitSection, appendNote, appendUnderHeading, fillTemplate, formatBoard, formatCards, sanitizeMarkdown, sanitizeName } from "../src/text.ts";
import { parseStreamLine, parseUsage } from "../src/claude.ts";
import { fitsLimit, kindOf, toBlock } from "../src/attachments.ts";
import { SessionStore, type Files } from "../src/sessions.ts";
import { dictionaries, setLanguage, t } from "../src/i18n.ts";

test("topic names cannot escape the folder", () => {
  assert.equal(sanitizeName("../x"), "x");
  assert.equal(sanitizeName("a/b: [c] | #d"), "a b c d");
  assert.equal(sanitizeName("..."), "");
});

test("model output cannot run Templater or load remote images", () => {
  assert.ok(!sanitizeMarkdown("<% tp.system %>").includes("<%"));
  assert.equal(sanitizeMarkdown("![a](https://x/y.png)"), "[a](https://x/y.png)");
});

test("template placeholders", () => {
  assert.equal(fillTemplate("{{title}} {{date}} [{{tags}}] {{other}}", { title: "T", date: "D", tags: "a" }), "T D [a] {{other}}");
});

test("appending keeps existing text and stays above service sections", () => {
  assert.equal(appendNote("mine\n", "new"), "mine\n\nnew\n");
  assert.equal(appendNote("mine\n\n## Карточки\n\nq::a\n", "new"), "mine\n\nnew\n\n## Карточки\n\nq::a\n");
});

test("appending under a heading", () => {
  assert.equal(appendUnderHeading("a\n", ["## Связанное", "## Related"], "- [[x]]"), "a\n\n## Связанное\n\n- [[x]]\n");
  assert.equal(
    appendUnderHeading("## Связанное\n\n- [[x]]\n\n## Карточки\nq::a\n", ["## Related", "## Связанное"], "- [[y]]"),
    "## Связанное\n\n- [[x]]\n- [[y]]\n\n## Карточки\nq::a\n",
  );
});

test("cards stay single-line with one separator", () => {
  assert.equal(formatCards([{ question: "a::b\nc", answer: "d" }, { question: "", answer: "x" }]), "a:b c::d");
});

test("board links are encoded", () => {
  const board = formatBoard(["Index (B-tree)"], "My Vault", ["a", "b", "c"]);
  assert.match(board, /kanban-plugin: board/);
  assert.match(board, /vault=My%20Vault&topic=Index%20%28B-tree%29\)/);
});

test("stream-json lines", () => {
  assert.deepEqual(parseStreamLine('{"type":"stream_event","event":{"delta":{"type":"text_delta","text":"ok"}}}'), { delta: "ok" });
  assert.deepEqual(parseStreamLine('{"type":"result","result":"ok","session_id":"s","is_error":false}'), { result: { text: "ok", sessionId: "s", isError: false } });
  assert.deepEqual(parseStreamLine("not json"), {});
});

test("thinking deltas", () => {
  assert.deepEqual(parseStreamLine('{"type":"stream_event","event":{"delta":{"type":"thinking_delta","thinking":"hm"}}}'), { thinking: "hm" });
});

test("localization fills placeholders and keeps template braces", () => {
  setLanguage("auto", "ru");
  assert.equal(t("draftSections", { n: 2 }), "Разделов: 2");
  assert.match(t("setTemplateDesc"), /\{\{title\}\}/);
  setLanguage("en", "ru");
  assert.equal(t("draftSections", { n: 2 }), "Sections: 2");
});

test("sessions survive a restart, follow renames and can be removed", async () => {
  const disk = new Map<string, string>();
  const files: Files = {
    exists: async (p) => disk.has(p) || p === "s",
    mkdir: async () => {},
    list: async () => ({ files: [...disk.keys()] }),
    read: async (p) => disk.get(p)!,
    write: async (p, d) => void disk.set(p, d),
    remove: async (p) => void disk.delete(p),
  };
  const store = new SessionStore(files, "s");
  const session = store.create("ACID");
  assert.equal(store.list().length, 0, "an unused session is not listed");
  session.messages.push({ question: "what is atomicity", answer: "", done: false });
  session.draftPath = "Drafts/ACID.md";
  await store.save(session);
  await store.renamed("Drafts", "Inbox");
  disk.set("s/broken.json", "{");

  const reloaded = new SessionStore(files, "s");
  await reloaded.load();
  assert.equal(reloaded.get(session.id)?.draftPath, "Inbox/ACID.md");
  assert.equal(reloaded.list("atomicity").length, 1);
  assert.equal(reloaded.list("nothing").length, 0);
  await reloaded.remove(session.id);
  assert.equal(reloaded.list().length, 0);
  assert.ok(disk.has("s/broken.json"), "unreadable files are left alone");
});

test("every language keeps the placeholders of English", () => {
  const marks = (text: string) => (text.match(/\{\{?\w+\}\}?/g) ?? []).sort();
  for (const [code, dictionary] of Object.entries(dictionaries)) {
    for (const [key, text] of Object.entries(dictionaries.en)) {
      assert.deepEqual(marks(dictionary[key as keyof typeof dictionary]), marks(text), `${code}.${key}`);
    }
  }
});

test("the interface follows the app language and falls back to English", () => {
  for (const [code, word] of [["pl", "Wyślij"], ["de", "Senden"], ["be", "Adpravić"], ["uk", "Send"]]) {
    setLanguage("auto", code);
    assert.equal(t("send"), word);
  }
});

test("the chat view does not shadow Obsidian's View methods", () => {
  const source = readFileSync(new URL("../src/chat-view.ts", import.meta.url), "utf8");
  assert.doesNotMatch(source, /^  (private |protected |public )?(async )?(open|close|load|unload|addChild|removeChild|register)\(/m);
});

test("attachments: types, limits and content blocks", () => {
  assert.equal(kindOf("a.PNG"), "image");
  assert.equal(kindOf("a.pdf"), "pdf");
  assert.equal(kindOf("main.go"), "text");
  assert.equal(kindOf("a.zip"), undefined);
  assert.equal(fitsLimit("a.png", 10 * 1024 * 1024), false);
  assert.deepEqual(toBlock("a.txt", new TextEncoder().encode("hi").buffer), { type: "text", text: '<file name="a.txt">\nhi\n</file>' });
});

test("attachment links are listed once, in their own section", () => {
  const headings = ["## Attachments", "## Вложения"];
  const note = addLines("text\n", headings, [linkLine("A/x.png"), linkLine("A/y.pdf")]);
  assert.equal(note, "text\n\n## Attachments\n\n![[A/x.png]]\n[[A/y.pdf]]\n");
  assert.equal(addLines(note, headings, ["[[A/y.pdf]]"]), note);
  assert.deepEqual(splitSection(note, headings), ["text", ["![[A/x.png]]", "[[A/y.pdf]]"]]);
  assert.match(appendNote(note, "more"), /text\n\nmore\n\n## Attachments/);
});

test("subscription usage is read from /usage", () => {
  const text = "You are currently using your subscription\n\nCurrent session: 34% used · resets Dec 13 at 3:50am (Europe/Warsaw)\nCurrent week (all models): 92% used\n";
  assert.deepEqual(parseUsage(text), {
    fiveHours: { percent: 34, resets: "Dec 13 at 3:50am (Europe/Warsaw)" },
    week: { percent: 92, resets: undefined },
  });
  assert.deepEqual(parseUsage("something else"), { fiveHours: undefined, week: undefined });
});

test("schemas are closed for the API", () => {
  const out = strict({ type: "object", properties: { list: { type: "array", items: { type: "object", properties: {} } } } });
  assert.equal(out.additionalProperties, false);
  assert.equal(out.properties.list.items.additionalProperties, false);
});

test("mobile chat streams text and thinking from the API", async (context) => {
  const events = [
    { type: "message_start", message: { id: "m", type: "message", role: "assistant", model: "claude-sonnet-5-5", content: [], usage: { input_tokens: 1, output_tokens: 1 } } },
    { type: "content_block_start", index: 0, content_block: { type: "thinking", thinking: "", signature: "" } },
    { type: "content_block_delta", index: 0, delta: { type: "thinking_delta", thinking: "hm" } },
    { type: "content_block_stop", index: 0 },
    { type: "content_block_start", index: 1, content_block: { type: "text", text: "" } },
    { type: "content_block_delta", index: 1, delta: { type: "text_delta", text: "hello" } },
    { type: "content_block_stop", index: 1 },
    { type: "message_delta", delta: { stop_reason: "end_turn" }, usage: { output_tokens: 2 } },
    { type: "message_stop" },
  ];
  let body: any;
  context.mock.method(globalThis, "fetch", async (_url: unknown, init: any) => {
    body = JSON.parse(init.body);
    const stream = events.map((e) => `event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`).join("");
    return new Response(stream, { headers: { "content-type": "text/event-stream" } });
  });
  let text = "";
  let thought = "";
  const call = { bin: "", apiKey: "test-key", model: "sonnet", system: "s", prompt: "hi", signal: new AbortController().signal };
  const result = await apiChat(call, { text: (c) => (text += c), thinking: (c) => (thought += c) });
  assert.deepEqual([result.text, text, thought], ["hello", "hello", "hm"]);
  assert.equal(body.model, "claude-sonnet-5-5");
  assert.equal(body.fallbacks, "default");
});

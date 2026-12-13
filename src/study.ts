// kept on the plugin so switching sessions doesn't cancel an update
import { App, Notice, TFile } from "obsidian";
import { ask, getApiKey } from "./backend.ts";
import { t } from "./i18n.ts";
import { attachmentHeadings, freePath, getFile, saveFinalNote, today } from "./notes.ts";
import type { Message, Session, SessionStore } from "./sessions.ts";
import type { Settings } from "./settings.ts";
import { addLines, appendNote, linkLine, sanitizeMarkdown, sanitizeName, splitSection, stripFrontmatter } from "./text.ts";

export interface StudyHost {
  app: App;
  store: SessionStore;
  settings: Settings;
  unloaded: AbortController;
  instructions(): string;
}

export interface Proposal {
  title: string;
  folder: string;
  body: string;
}

const NOTE_SCHEMA = {
  type: "object",
  properties: { title: { type: "string" }, markdown: { type: "string" } },
  required: ["title", "markdown"],
};

export const transcript = (messages: Message[]) =>
  messages.map((m) => `<question>\n${m.question}${m.attachments ? `\n[attached: ${m.attachments.join(", ")}]` : ""}\n</question>\n<answer>\n${m.answer}\n</answer>`).join("\n");

// don't count an answer that's still streaming
export function answeredCount(session: Session) {
  let count = session.messages.length;
  while (count && !session.messages[count - 1].answer) count--;
  return count;
}

const attachedLines = (messages: Message[]) => [...new Set(messages.flatMap((m) => m.attachments ?? []))].map(linkLine);

export class Study {
  busy = new Set<string>();
  private queue: Promise<unknown> = Promise.resolve();
  private listeners = new Set<() => void>();
  private host: StudyHost;

  constructor(host: StudyHost) {
    this.host = host;
  }

  onChange(listener: () => void) {
    this.listeners.add(listener);
    return () => void this.listeners.delete(listener);
  }

  private changed() {
    this.listeners.forEach((listener) => listener());
  }

  // queued, otherwise two updates can overwrite each other
  private enqueue<T>(task: () => Promise<T>): Promise<T> {
    const result = this.queue.then(task);
    this.queue = result.catch(() => {});
    return result;
  }

  private note(system: string, prompt: string) {
    const { settings, unloaded } = this.host;
    const language = settings.noteLanguage.trim() || "the language of the conversation";
    return ask<{ title: string; markdown: string }>(
      {
        bin: settings.claudePath,
        apiKey: getApiKey(this.host.app),
        model: settings.noteModel,
        system: `You keep study notes. ${system}\nNote style: ${this.host.instructions()}\nWrite in ${language}. "title" is a short name of the topic (2-6 words). Do not repeat the title or frontmatter inside "markdown".`,
        prompt,
        signal: unloaded.signal,
      },
      NOTE_SCHEMA,
    );
  }

  private async read(path: string | undefined) {
    const file = getFile(this.host.app, path);
    return file ? stripFrontmatter(await this.host.app.vault.read(file)) : "";
  }

  updateDraft(session: Session) {
    return this.enqueue(async () => {
      const { app, store, settings } = this.host;
      // draft was deleted, start over
      if (session.draftPath && !getFile(app, session.draftPath)) {
        session.draftPath = undefined;
        if (!session.savedPath) session.noted = 0;
      }
      const upTo = answeredCount(session);
      const fresh = session.messages.slice(session.noted, upTo).filter((m) => m.answer);
      if (!fresh.length) return;
      this.busy.add(session.id);
      this.changed();
      try {
        const known = `${await this.read(session.savedPath)}\n${await this.read(session.draftPath)}`.trim();
        const { title, markdown } = await this.note(
          "Return only what the dialogue adds to the note below, as markdown to append to its end. Return an empty string if there is nothing worth keeping.",
          `<note>\n${known}\n</note>\n${transcript(fresh)}`,
        );
        if (!store.get(session.id)) return;
        if (!session.titleFixed && sanitizeName(title)) {
          session.title = sanitizeName(title);
          session.titleFixed = true;
        }
        const body = sanitizeMarkdown(markdown).trim();
        const links = attachedLines(fresh);
        const add = (data: string) => addLines(body ? appendNote(data, body) : data, attachmentHeadings(), links);
        if (body || links.length) {
          const draft = getFile(app, session.draftPath);
          if (draft) await app.vault.process(draft, add);
          else {
            const path = await freePath(app, settings.draftFolder, `${session.title} (${t("draft").toLowerCase()})`);
            const head = `---\nstudy-session: ${session.id}\ncreatedAt: ${today()}\ntags: [draft]\n---\n`;
            await app.vault.create(path, add(head));
            session.draftPath = path;
          }
        }
        session.noted = upTo;
        await store.save(session);
      } catch (error) {
        new Notice(t("draftFailed", { error: error instanceof Error ? error.message : String(error) }), 8000);
      } finally {
        this.busy.delete(session.id);
        this.changed();
      }
    });
  }

  propose(session: Session): Promise<Proposal> {
    return this.enqueue(async () => {
      const { app, settings } = this.host;
      // keep the attachment list away from the model
      const [draft, kept] = splitSection(await this.read(session.draftPath), attachmentHeadings());
      const saved = await this.read(session.savedPath);
      const rest = session.messages.slice(draft || saved ? session.noted : 0).filter((m) => m.answer);
      if (!draft && !kept.length && !rest.length) throw new Error(t("nothingToSave"));
      const { title, markdown } = await this.note(
        "Write the final clean note from the draft and the dialogue. Keep every fact and remark the student added to the draft. Merge repetitions, order the sections logically, do not invent new facts." +
          (saved ? " <saved> is already stored: return only what is new compared to it." : ""),
        `<saved>\n${saved}\n</saved>\n<draft>\n${draft}\n</draft>\n${transcript(rest)}`,
      );
      const target = getFile(app, session.savedPath);
      return {
        title: target?.basename ?? (session.titleFixed ? session.title : sanitizeName(title) || session.title),
        folder: target ? (target.parent?.path ?? "") : (session.folder ?? settings.folder),
        // don't bring back lines the user deleted
        body: addLines(
          sanitizeMarkdown(markdown).trim(),
          attachmentHeadings(),
          [...kept, ...attachedLines(rest)].filter((line) => !saved.includes(line)),
        ),
      };
    });
  }

  async finalize(session: Session, proposal: Proposal): Promise<TFile> {
    return this.enqueue(async () => {
      const { app, store, settings } = this.host;
      const file = await saveFinalNote(app, { ...proposal, templatePath: settings.template, tags: settings.tags });
      await app.fileManager.processFrontMatter(file, (fm) => (fm["study-session"] = session.id)).catch(() => {});
      await this.trashDraft(session, file.path);
      session.savedPath = file.path;
      session.title = file.basename;
      session.titleFixed = true;
      session.noted = answeredCount(session);
      await store.save(session);
      this.changed();
      return file;
    });
  }

  discardDraft(session: Session) {
    return this.enqueue(async () => {
      await this.trashDraft(session);
      session.noted = answeredCount(session);
      await this.host.store.save(session);
      this.changed();
    });
  }

  private async trashDraft(session: Session, keep = session.savedPath) {
    const draft = getFile(this.host.app, session.draftPath);
    // careful: the draft may be the note we just saved into
    if (draft && draft.path !== keep) await this.host.app.fileManager.trashFile(draft);
    session.draftPath = undefined;
  }
}

import { Component, ItemView, MarkdownRenderer, Menu, Notice, WorkspaceLeaf, setIcon, type TFile } from "obsidian";
import { fitsLimit, kindOf, toBlock, TOTAL_LIMIT } from "./attachments.ts";
import { chat, getApiKey, onDesktop } from "./backend.ts";
import { fetchUsage, type Usage } from "./claude.ts";
import { MODELS, modelName } from "./settings.ts";
import { t } from "./i18n.ts";
import type StudyPlugin from "./main.ts";
import { ConfirmModal, FinalModal, PromptModal } from "./modals.ts";
import { getFile, saveAttachments } from "./notes.ts";
import type { Message, Session } from "./sessions.ts";
import { answeredCount, transcript } from "./study.ts";
import { countSections, sanitizeMarkdown, sanitizeName, titleFrom } from "./text.ts";

export const VIEW_TYPE = "study-with-claude";

const CHAT_SYSTEM =
  "You are a tutor. Explain clearly and precisely in the language of the question, using markdown. Say so when you do not know something. You have no tools: notes are kept separately.";
const PAINT_EVERY_MS = 150;

interface Running {
  session: Session;
  controller: AbortController;
  message: Message;
  turn: HTMLElement; // survives a trip to history
}

const fail = (error: unknown) => (error instanceof Error ? error.message : String(error));

export class ChatView extends ItemView {
  plugin: StudyPlugin;
  private session!: Session;
  private running?: Running;
  private showingHistory = false;
  private markdown = new Component();
  private stripRun = 0;

  private titleEl_!: HTMLElement;
  private bodyEl!: HTMLElement;
  private stripEl!: HTMLElement;
  private composerEl!: HTMLElement;
  private inputEl!: HTMLTextAreaElement;
  private sendEl!: HTMLButtonElement;
  private chipsEl!: HTMLElement;
  private usageEl!: HTMLElement;
  private modelEl!: HTMLElement;
  private usagePanelEl!: HTMLElement;
  private usage: Usage = {};
  private readingUsage = false;
  private usageOpen = false;
  private files: File[] = [];
  private saving = false;

  constructor(leaf: WorkspaceLeaf, plugin: StudyPlugin) {
    super(leaf);
    this.plugin = plugin;
  }

  getViewType() {
    return VIEW_TYPE;
  }

  getDisplayText() {
    return "Study with Claude";
  }

  getIcon() {
    return "graduation-cap";
  }

  async onOpen() {
    this.addChild(this.markdown);
    const { store, study, settings } = this.plugin;
    this.session = store.get(settings.lastSessionId) ?? store.create(t("newSession"));
    this.register(
      study.onChange(() => {
        if (!this.showingHistory) this.titleEl_.setText(this.session.title);
        void this.renderStrip();
        if (!study.busy.size) void this.refreshUsage();
      }),
    );
    this.registerEvent(
      this.app.vault.on("modify", (file) => file.path === this.session.draftPath && void this.renderStrip()),
    );
    this.registerEvent(this.app.vault.on("delete", () => void this.renderStrip()));
    this.build();
  }

  async onClose() {
    this.running?.controller.abort();
  }

  build() {
    const root = this.contentEl;
    root.empty();
    root.addClass("swc");

    const header = root.createDiv({ cls: "swc-header" });
    this.iconButton(header, "history", t("history"), () => this.toggleHistory());
    this.titleEl_ = header.createDiv({ cls: "swc-title" });
    this.iconButton(header, "plus", t("newSession"), () => this.newSession());
    this.iconButton(header, "more-horizontal", t("more"), (event) => this.moreMenu(event));

    this.bodyEl = root.createDiv({ cls: "swc-body" });
    this.stripEl = root.createDiv({ cls: "swc-strip" });
    this.composerEl = root.createDiv({ cls: "swc-composer" });
    this.chipsEl = this.composerEl.createDiv({ cls: "swc-files" });
    this.inputEl = this.composerEl.createEl("textarea", {
      attr: { placeholder: t("askPlaceholder"), rows: "1", "aria-label": t("askPlaceholder") },
    });
    this.inputEl.addEventListener("input", () => this.setSending(!!this.running));
    this.composerEl.addEventListener("click", (e) => e.target === this.composerEl && this.inputEl.focus());
    this.inputEl.addEventListener("keydown", (e) => {
      // on a touch keyboard Enter is the only way to make a new line
      if (e.key !== "Enter" || e.shiftKey || e.isComposing || !onDesktop()) return;
      e.preventDefault();
      void this.send();
    });
    const footer = this.composerEl.createDiv({ cls: "swc-composer-footer" });
    const picker = footer.createEl("input", { type: "file", cls: "swc-picker", attr: { multiple: "true" } });
    picker.addEventListener("change", () => {
      this.addFiles(Array.from(picker.files ?? []));
      picker.value = "";
    });
    this.iconButton(footer, "paperclip", t("attach"), () => picker.click());
    footer.createSpan({ cls: "swc-hint", text: onDesktop() ? t("askHint") : "" });
    this.inputEl.addEventListener("paste", (e) => {
      const pasted = Array.from(e.clipboardData?.files ?? []);
      if (!pasted.length) return;
      e.preventDefault();
      this.addFiles(pasted);
    });
    this.composerEl.addEventListener("dragover", (e) => {
      if (e.dataTransfer?.types.includes("Files")) e.preventDefault();
    });
    this.composerEl.addEventListener("drop", (e) => {
      const dropped = Array.from(e.dataTransfer?.files ?? []);
      if (!dropped.length) return;
      e.preventDefault();
      e.stopPropagation();
      this.addFiles(dropped);
    });
    this.modelEl = footer.createEl("button", { cls: "swc-model", attr: { "aria-label": t("setChatModel") } });
    this.modelEl.addEventListener("click", (e) => this.modelMenu(e));
    this.renderModel();
    this.usageEl = footer.createEl("button", { cls: "swc-icon swc-usage" });
    this.usagePanelEl = this.composerEl.createDiv({ cls: "swc-usage-panel", attr: { role: "dialog", "aria-label": t("usageTitle") } });
    this.showUsage(false);
    this.usageEl.addEventListener("click", () => this.showUsage(!this.usageOpen));
    this.registerDomEvent(this.containerEl.ownerDocument, "click", (e) => {
      const target = e.target as Node;
      if (!this.usageEl.contains(target) && !this.usagePanelEl.contains(target)) this.showUsage(false);
    });
    this.registerDomEvent(this.containerEl, "keydown", (e) => {
      if (e.key === "Escape") this.showUsage(false);
    });
    this.renderUsage();
    void this.refreshUsage();
    this.sendEl = this.iconButton(footer, "arrow-up", t("send"), () =>
      this.running ? this.running.controller.abort() : void this.send(),
    );
    this.sendEl.addClass("swc-send", "mod-cta");
    this.renderChips();
    this.setSending(!!this.running);
    this.render();
  }

  private renderModel() {
    this.modelEl.empty();
    this.modelEl.createSpan({ text: modelName(this.plugin.settings.chatModel) });
    setIcon(this.modelEl.createSpan({ cls: "swc-model-arrow" }), "chevron-down");
  }

  private modelMenu(event: MouseEvent) {
    const menu = new Menu();
    for (const [id, name] of Object.entries(MODELS)) {
      menu.addItem((i) =>
        i.setTitle(name).setChecked(id === this.plugin.settings.chatModel).onClick(async () => {
          this.plugin.settings.chatModel = id;
          this.renderModel();
          await this.plugin.saveSettings();
        }),
      );
    }
    menu.showAtMouseEvent(event);
  }

  private async refreshUsage() {
    // the API has no subscription limits to show
    if (this.readingUsage || !this.plugin.settings.setupDone || !onDesktop()) return;
    this.readingUsage = true;
    try {
      this.usage = await fetchUsage(this.plugin.settings.claudePath, this.plugin.unloaded.signal);
      this.renderUsage();
    } catch {
      // optional, sending a question will report CLI problems
    } finally {
      this.readingUsage = false;
    }
  }

  private showUsage(open: boolean) {
    this.usageOpen = open;
    this.usagePanelEl.toggle(open);
    this.usageEl.setAttribute("aria-expanded", String(open));
    if (open) void this.refreshUsage();
  }

  // ring = whichever limit is closer
  private renderUsage() {
    const limits = [
      [t("usageFiveHours"), this.usage.fiveHours],
      [t("usageWeek"), this.usage.week],
    ] as const;
    const level = (percent: number) => (percent >= 90 ? "is-high" : percent >= 75 ? "is-warning" : "is-calm");
    this.usagePanelEl.empty();
    this.usagePanelEl.createDiv({ cls: "swc-usage-title", text: t("usageTitle") });
    let highest = -1;
    for (const [label, limit] of limits) {
      if (!limit) continue;
      highest = Math.max(highest, limit.percent);
      const item = this.usagePanelEl.createDiv({ cls: `swc-limit ${level(limit.percent)}` });
      const head = item.createDiv({ cls: "swc-limit-head" });
      head.createSpan({ text: label });
      head.createSpan({ cls: "swc-percent", text: `${limit.percent}%` });
      item.createDiv({ cls: "swc-bar" }).createDiv().style.width = `${Math.min(limit.percent, 100)}%`;
      if (limit.resets) item.createDiv({ cls: "swc-resets", text: t("usageResets", { when: limit.resets }) });
    }
    this.usageEl.empty();
    this.usageEl.toggle(highest >= 0);
    this.usageEl.removeClass("is-calm", "is-warning", "is-high");
    this.usageEl.addClass(level(highest));
    const ring = this.usageEl.createSvg("svg", { cls: "swc-ring", attr: { viewBox: "0 0 20 20" } });
    ring.createSvg("circle", { attr: { cx: "10", cy: "10", r: "8" } });
    ring.createSvg("circle", { attr: { cx: "10", cy: "10", r: "8", pathLength: "100", "stroke-dasharray": `${Math.min(highest, 100)} 100` } });
    this.usageEl.setAttribute("aria-label", t("usageTitle"));
  }

  private addFiles(files: File[]) {
    for (let file of files) {
      // pasted screenshots are all image.png
      if (file.name === "image.png") file = new File([file], `Pasted image ${Date.now()}.png`, { type: file.type });
      const total = this.files.reduce((sum, f) => sum + f.size, file.size);
      if (!kindOf(file.name)) new Notice(t("unsupportedFile", { name: file.name }));
      else if (!fitsLimit(file.name, file.size) || total > TOTAL_LIMIT) new Notice(t("fileTooLarge", { name: file.name }));
      else this.files.push(file);
    }
    this.renderChips();
    this.setSending(!!this.running);
    this.inputEl.focus();
  }

  private renderChips() {
    this.chipsEl.empty();
    this.chipsEl.toggle(!!this.files.length);
    for (const file of this.files) {
      const chip = this.chipsEl.createDiv({ cls: "swc-chip" });
      chip.createSpan({ text: file.name });
      this.iconButton(chip, "x", t("removeFile", { name: file.name }), () => {
        this.files.splice(this.files.indexOf(file), 1);
        this.renderChips();
        this.setSending(!!this.running);
      });
    }
  }

  private renderAttachments(parent: HTMLElement, paths: string[]) {
    const row = parent.createDiv({ cls: "swc-files swc-sent" });
    for (const path of paths) {
      const file = getFile(this.app, path);
      const name = path.split("/").pop()!;
      const chip = this.button(row, "", () => file && this.showFile(file), "swc-chip");
      chip.disabled = !file;
      if (file && kindOf(name) === "image") {
        chip.addClass("is-image");
        chip.createEl("img", { attr: { src: this.app.vault.getResourcePath(file), alt: name } });
      } else chip.setText(name);
    }
  }

  // over the limit: newest files win
  private async readBlocks(paths: string[]) {
    const blocks: object[] = [];
    let total = 0;
    for (const path of [...new Set(paths)].reverse()) {
      const file = getFile(this.app, path);
      if (!file || (total += file.stat.size) > TOTAL_LIMIT) continue;
      blocks.unshift(toBlock(file.name, await this.app.vault.readBinary(file)));
    }
    return blocks;
  }

  openSession(session: Session, prefill = "") {
    if (this.running?.session !== session) this.running?.controller.abort();
    this.session = session;
    this.showingHistory = false;
    this.plugin.settings.lastSessionId = session.id;
    void this.plugin.saveSettings();
    this.render();
    this.files = [];
    this.renderChips();
    this.inputEl.value = prefill;
    this.setSending(!!this.running);
    this.inputEl.focus();
  }

  newSession(title?: string, prefill = "") {
    const session = this.plugin.store.create(title || t("newSession"));
    session.titleFixed = !!title;
    this.openSession(session, prefill);
  }

  discuss(file: TFile) {
    const existing = this.plugin.store.list().find((s) => s.draftPath === file.path || s.savedPath === file.path);
    if (existing) return this.openSession(existing);
    const session = this.plugin.store.create(file.basename);
    Object.assign(session, { titleFixed: true, savedPath: file.path });
    this.openSession(session);
  }

  toggleHistory(show = !this.showingHistory) {
    this.showingHistory = show;
    this.render();
  }

  private iconButton(parent: HTMLElement, icon: string, label: string, onClick: (e: MouseEvent) => unknown) {
    const button = parent.createEl("button", { cls: "swc-icon", attr: { "aria-label": label } });
    setIcon(button, icon);
    button.addEventListener("click", (e) => void onClick(e));
    return button;
  }

  private button(parent: HTMLElement, text: string, onClick: () => unknown, cls = "") {
    const button = parent.createEl("button", { text, cls });
    button.addEventListener("click", () => void onClick());
    return button;
  }

  private render() {
    const ready = this.plugin.settings.setupDone;
    this.titleEl_.setText(this.showingHistory ? t("history") : this.session.title);
    this.markdown.unload();
    this.markdown.load();
    this.bodyEl.empty();
    this.composerEl.toggle(ready && !this.showingHistory);
    if (!ready) this.renderSetup();
    else if (this.showingHistory) this.renderHistory();
    else this.renderLog();
    void this.renderStrip();
  }

  private renderSetup() {
    const empty = this.bodyEl.createDiv({ cls: "swc-empty" });
    empty.createEl("p", { text: t("setupNeeded") });
    this.button(empty, t("finishSetup"), () => this.plugin.openWizard(), "mod-cta");
  }

  private renderLog() {
    if (!this.session.messages.length) {
      const empty = this.bodyEl.createDiv({ cls: "swc-empty" });
      empty.createEl("h4", { text: t("emptyTitle") });
      empty.createEl("p", { text: t("emptyText") });
      const recent = this.plugin.store.list().slice(0, 3);
      if (recent.length) {
        empty.createEl("p", { cls: "swc-muted", text: t("recent") });
        for (const session of recent) this.button(empty, session.title, () => this.openSession(session), "swc-recent");
      }
      return;
    }
    for (const message of this.session.messages) {
      if (message === this.running?.message) this.bodyEl.appendChild(this.running.turn);
      else void this.renderMessage(message);
    }
  }

  private async renderMessage(message: Message) {
    const turn = this.bodyEl.createDiv({ cls: "swc-turn" });
    if (message.attachments) this.renderAttachments(turn, message.attachments);
    turn.createDiv({ cls: "swc-question", text: message.question });
    if (message.thinking && this.plugin.settings.showThinking) {
      this.thinkingBlock(turn, t("thought")).text.setText(message.thinking);
    }
    const answer = turn.createDiv({ cls: "swc-answer markdown-rendered" });
    const footer = turn.createDiv();
    if (!message.done) {
      footer.addClass("swc-interrupted");
      footer.createSpan({ text: t("interrupted") });
      this.button(footer, t("retry"), () => this.retry(message));
    }
    await this.paint(answer, message.answer, this.markdown);
    this.bodyEl.scrollTop = this.bodyEl.scrollHeight;
  }

  private thinkingBlock(parent: HTMLElement, label: string) {
    const details = parent.createEl("details", { cls: "swc-thinking" });
    const summary = details.createEl("summary", { text: label });
    return { details, summary, text: details.createDiv({ cls: "swc-thinking-text" }) };
  }

  private async paint(target: HTMLElement, text: string, component: Component) {
    const holder = createDiv();
    await MarkdownRenderer.render(this.app, sanitizeMarkdown(text), holder, this.session.draftPath ?? "", component);
    target.replaceChildren(...Array.from(holder.childNodes));
  }

  private renderHistory() {
    const search = this.bodyEl.createEl("input", { type: "search", cls: "swc-field", attr: { placeholder: t("search"), "aria-label": t("search") } });
    const list = this.bodyEl.createDiv({ cls: "swc-list" });
    const fill = () => {
      list.empty();
      const sessions = this.plugin.store.list(search.value);
      if (!sessions.length) list.createEl("p", { cls: "swc-muted", text: t("noSessions") });
      for (const session of sessions) {
        const row = list.createDiv({ cls: "swc-row" });
        if (session.id === this.session.id) row.addClass("is-active");
        const open = row.createEl("button", { cls: "swc-row-open" });
        open.createDiv({ text: session.title });
        const behind = answeredCount(session) > session.noted;
        const status = getFile(this.app, session.draftPath)
          ? "statusDraft"
          : getFile(this.app, session.savedPath) && !behind
            ? "statusSaved"
            : "statusUnsaved";
        const date = new Date(session.updatedAt).toLocaleDateString(t("locale"), {
          day: "numeric",
          // no Łacinka month names in the browser, use digits
          month: t("locale") === "be" ? "2-digit" : "short",
        });
        open.createDiv({ cls: "swc-muted", text: `${date}, ${t(status)}` });
        open.addEventListener("click", () => this.openSession(session));
        this.iconButton(row, "pencil", t("rename"), () => this.rename(session));
        this.iconButton(row, "trash-2", t("delete"), () => this.remove(session));
      }
    };
    search.addEventListener("input", fill);
    fill();
  }

  private async renderStrip() {
    const run = ++this.stripRun;
    const session = this.session;
    const draft = getFile(this.app, session.draftPath);
    const saved = getFile(this.app, session.savedPath);
    const sections = draft ? countSections(await this.app.vault.cachedRead(draft)) : 0;
    if (run !== this.stripRun) return;

    const el = this.stripEl;
    el.empty();
    const answered = answeredCount(session);
    const visible = this.plugin.settings.setupDone && !this.showingHistory && answered > 0;
    el.toggle(visible);
    if (!visible) return;

    const busy = this.plugin.study.busy.has(session.id);
    const behind = session.messages.slice(session.noted, answered).filter((m) => m.answer).length;
    const done = !draft && !!saved && !behind;
    el.toggleClass("is-done", done);
    const row = el.createDiv({ cls: "swc-card-row" });
    setIcon(row.createDiv({ cls: "swc-card-icon" }), busy ? "loader" : done ? "check" : "file-pen");
    el.toggleClass("is-busy", busy);
    const text = row.createDiv({ cls: "swc-card-text" });
    text.createDiv({ cls: "swc-card-title", text: done ? saved.basename : t("draft") });
    text.createDiv({
      cls: "swc-card-state",
      text: busy ? t("draftUpdating") : done ? t("saved") : draft ? t("draftSections", { n: sections }) : t("draftEmpty"),
    });
    if (draft) {
      this.iconButton(row, "external-link", t("openDraft"), () => this.showFile(draft));
      this.iconButton(row, "trash-2", t("discardDraft"), () => this.discard(session));
    } else if (saved) this.iconButton(row, "external-link", t("openNote"), () => this.showFile(saved));
    if (draft || behind || !saved) {
      const save = this.button(row, t("finalize"), () => this.finalize(session), draft ? "swc-pill mod-cta" : "swc-pill");
      save.disabled = busy || !!this.running;
    }

    if (behind && !busy) {
      const more = el.createDiv({ cls: "swc-card-more" });
      more.createSpan({ text: t("draftBehind", { n: behind }) });
      this.button(more, t("updateDraft"), () => this.plugin.study.updateDraft(session), "swc-link");
    }
  }

  // don't rename to open(), it would override View.open()
  private showFile(file: TFile) {
    return this.app.workspace.getLeaf(false).openFile(file);
  }

  private moreMenu(event: MouseEvent) {
    const session = this.session;
    const menu = new Menu();
    menu.addItem((i) =>
      i.setTitle(t("folderForSession")).setIcon("folder").onClick(() =>
        new PromptModal(
          this.app,
          t("folderForSession"),
          (folder) => {
            session.folder = folder;
            if (session.messages.length) void this.plugin.store.save(session);
          },
          { value: session.folder ?? this.plugin.settings.folder },
        ).open(),
      ),
    );
    if (session.messages.length) {
      menu.addItem((i) => i.setTitle(t("rename")).setIcon("pencil").onClick(() => this.rename(session)));
      menu.addItem((i) => i.setTitle(t("delete")).setIcon("trash-2").onClick(() => this.remove(session)));
    }
    menu.showAtMouseEvent(event);
  }

  private rename(session: Session) {
    new PromptModal(
      this.app,
      t("rename"),
      async (value) => {
        const title = sanitizeName(value);
        if (!title) return;
        Object.assign(session, { title, titleFixed: true });
        await this.plugin.store.save(session, false);
        this.render();
      },
      { value: session.title },
    ).open();
  }

  private remove(session: Session) {
    new ConfirmModal(this.app, t("deleteConfirm"), t("delete"), async () => {
      if (this.running?.session === session) this.running.controller.abort();
      await this.plugin.store.remove(session.id);
      if (session === this.session) this.session = this.plugin.store.create(t("newSession"));
      this.render();
    }).open();
  }

  private discard(session: Session) {
    new ConfirmModal(this.app, t("discardConfirm"), t("discardDraft"), async () => {
      await this.plugin.study.discardDraft(session);
      new Notice(t("draftDiscarded"));
    }).open();
  }

  async finalize(session: Session) {
    const notice = new Notice(`${t("finalizing")}…`, 0);
    try {
      const proposal = await this.plugin.study.propose(session);
      new FinalModal(this.app, proposal, async (edited) => {
        try {
          const file = await this.plugin.study.finalize(session, edited);
          new Notice(t("saved"));
          await this.showFile(file);
        } catch (error) {
          new Notice(fail(error), 8000);
          throw error; // keeps the dialog open
        }
      }).open();
    } catch (error) {
      new Notice(fail(error), 8000);
    } finally {
      notice.hide();
    }
  }

  private async retry(message: Message) {
    if (this.running) return;
    const session = this.session;
    if (!message.answer) session.messages.splice(session.messages.indexOf(message), 1);
    this.inputEl.value = message.question;
    await this.send(message.attachments);
  }

  private setSending(sending: boolean) {
    setIcon(this.sendEl, sending ? "square" : "arrow-up");
    this.sendEl.setAttribute("aria-label", t(sending ? "stop" : "send"));
    this.sendEl.disabled = !sending && !this.inputEl.value.trim() && !this.files.length;
  }

  private async send(resent?: string[]) {
    const typed = this.inputEl.value.trim();
    const hasFiles = !!(resent?.length || this.files.length);
    if ((!typed && !hasFiles) || this.running || this.saving || !this.plugin.settings.setupDone) return;
    const session = this.session;
    let attachments = resent;
    if (!attachments && this.files.length) {
      this.saving = true;
      try {
        attachments = await saveAttachments(this.app, this.files, this.plugin.settings.draftFolder);
      } catch (error) {
        new Notice(fail(error), 8000);
        return;
      } finally {
        this.saving = false;
      }
      if (this.session !== session || this.running) return;
      this.files = [];
      this.renderChips();
    }
    const question = typed || t("explainFiles");
    const controller = new AbortController();
    this.inputEl.value = "";
    this.setSending(true);

    const { settings, store, study } = this.plugin;
    const history = session.messages.filter((m) => m.answer);
    const message: Message = { question, answer: "", done: false, attachments };
    if (!session.messages.length && !session.titleFixed) session.title = titleFrom(question) || session.title;
    session.messages.push(message);

    this.showingHistory = false;
    this.titleEl_.setText(session.title);
    if (session.messages.length === 1) this.bodyEl.empty();
    const turn = this.bodyEl.createDiv({ cls: "swc-turn" });
    if (attachments) this.renderAttachments(turn, attachments);
    turn.createDiv({ cls: "swc-question", text: question });
    const waiting = turn.createDiv({ cls: "swc-waiting", attr: { "aria-label": t("waiting") } });
    waiting.createSpan({ cls: "swc-dots" });
    let thinking: ReturnType<ChatView["thinkingBlock"]> | undefined;
    const answerEl = turn.createDiv({ cls: "swc-answer markdown-rendered", attr: { "aria-live": "polite" } });
    this.bodyEl.scrollTop = this.bodyEl.scrollHeight;
    this.running = { session, controller, message, turn };
    void this.renderStrip();

    let answer = "";
    let thought = "";
    let started = Date.now();
    let timer: number | undefined;
    let painter: Component | undefined;
    let painting: Promise<void> = Promise.resolve();

    const follow = () => {
      const { scrollHeight, scrollTop, clientHeight } = this.bodyEl;
      if (scrollHeight - scrollTop - clientHeight < 80) this.bodyEl.scrollTop = scrollHeight;
    };
    const repaint = () => {
      timer = undefined;
      painting = painting.then(async () => {
        const next = this.markdown.addChild(new Component());
        await this.paint(answerEl, answer, next);
        if (painter) this.markdown.removeChild(painter);
        painter = next;
        follow();
      });
    };
    const onText = (chunk: string) => {
      if (!answer) {
        waiting.remove();
        if (thinking) {
          thinking.summary.removeClass("is-live");
          thinking.summary.setText(t("thoughtFor", { s: Math.max(1, Math.round((Date.now() - started) / 1000)) }));
        }
      }
      answer += chunk;
      timer ??= window.setTimeout(repaint, PAINT_EVERY_MS);
    };
    const onThinking = (chunk: string) => {
      if (!chunk) return;
      if (!thinking) {
        waiting.remove();
        thinking = this.thinkingBlock(turn, t("thinking"));
        thinking.summary.addClass("is-live");
        turn.insertBefore(thinking.details, answerEl);
        started = Date.now();
      }
      thought += chunk;
      thinking.text.appendText(chunk);
      follow();
    };

    // AbortSignal.any is missing on older iOS
    this.plugin.unloaded.signal.addEventListener("abort", () => controller.abort(), { once: true, signal: controller.signal });

    try {
      await store.save(session); // save the question before the slow part
      this.plugin.settings.lastSessionId = session.id;
      await this.plugin.saveSettings();

      const call = {
        bin: settings.claudePath,
        apiKey: getApiKey(this.app),
        model: settings.chatModel,
        system: CHAT_SYSTEM,
        signal: controller.signal,
      };
      const on = { text: onText, thinking: settings.showThinking ? onThinking : undefined };
      // new conversation: replay what we have
      const fresh = async () => {
        const known = await Promise.all(
          [session.savedPath, session.draftPath].map(async (path) => {
            const file = getFile(this.app, path);
            return file ? this.app.vault.cachedRead(file) : "";
          }),
        );
        const context = [
          known.join("").trim() && `My notes so far:\n<notes>\n${known.join("\n")}\n</notes>`,
          history.length && `Our conversation so far:\n${transcript(history)}`,
        ].filter(Boolean);
        const files = await this.readBlocks([...history.flatMap((m) => m.attachments ?? []), ...(attachments ?? [])]);
        return chat({ ...call, files, prompt: [...context, question].join("\n\n") }, undefined, on);
      };

      let result;
      if (!session.claudeSessionId || !onDesktop()) result = await fresh();
      else {
        try {
          const files = await this.readBlocks(attachments ?? []);
          result = await chat({ ...call, files, prompt: question }, session.claudeSessionId, on);
        } catch (error) {
          if (!fail(error).includes("No conversation found")) throw error;
          result = await fresh();
        }
      }
      session.claudeSessionId = result.sessionId || undefined;
      message.answer = result.text || answer;
      message.done = true;
    } catch (error) {
      message.answer = answer;
      if (!controller.signal.aborted) new Notice(fail(error), 8000);
    } finally {
      window.clearTimeout(timer);
      message.thinking = thought || undefined;
      this.running = undefined;
      this.setSending(false);
    }

    if (store.get(session.id)) await store.save(session);
    if (this.session === session && !this.showingHistory) this.render();
    if (message.done && settings.autoDraft) void study.updateDraft(session);
    else void this.refreshUsage();
  }
}

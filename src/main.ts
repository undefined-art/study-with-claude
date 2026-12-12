import { Notice, Plugin, getLanguage } from "obsidian";
import { ChatView, VIEW_TYPE } from "./chat-view.ts";
import { makeCards } from "./cards.ts";
import { checkUnderstanding } from "./check.ts";
import { onActiveNote } from "./common.ts";
import { setLanguage, t, type Key } from "./i18n.ts";
import { buildMoc, suggestLinks } from "./link.ts";
import { makePlan } from "./plan.ts";
import { SessionStore } from "./sessions.ts";
import { DEFAULT_SETTINGS, PRESETS, StudySettingTab, type Settings } from "./settings.ts";
import { Study } from "./study.ts";
import { sanitizeName } from "./text.ts";
import { SetupWizard } from "./wizard.ts";

export default class StudyPlugin extends Plugin {
  settings: Settings = { ...DEFAULT_SETTINGS };
  unloaded = new AbortController();
  store!: SessionStore;
  study!: Study;

  async onload() {
    Object.assign(this.settings, await this.loadData());
    setLanguage(this.settings.uiLanguage, getLanguage());
    this.store = new SessionStore(this.app.vault.adapter, `${this.manifest.dir}/sessions`);
    await this.store.load();
    this.study = new Study(this);

    this.addSettingTab(new StudySettingTab(this.app, this));
    this.registerView(VIEW_TYPE, (leaf) => new ChatView(leaf, this));
    this.addRibbonIcon("graduation-cap", t("chat"), () => void this.openChat());

    const command = (id: string, name: Key, callback: () => unknown) =>
      this.addCommand({ id, name: t(name), callback: () => void callback() });
    const noteCommand = (id: string, name: Key, run: Parameters<typeof onActiveNote>[1]) =>
      this.addCommand({ id, name: t(name), checkCallback: onActiveNote(this.app, run) });

    command("open-chat", "cmdOpenChat", () => this.openChat());
    command("new-session", "cmdNewSession", async () => (await this.openChat())?.newSession());
    command("history", "cmdHistory", async () => (await this.openChat())?.toggleHistory(true));
    command("setup", "cmdSetup", () => this.openWizard());
    command("build-moc", "cmdMoc", () => buildMoc(this));
    command("plan", "cmdPlan", () => makePlan(this));
    noteCommand("discuss-note", "cmdDiscuss", async (file) => (await this.openChat())?.discuss(file));
    noteCommand("resume-note", "cmdResume", async (file) => {
      const id = this.app.metadataCache.getFileCache(file)?.frontmatter?.["study-session"];
      const session = this.store.get(id);
      if (!session) return new Notice(t("noteHasNoSession"));
      (await this.openChat())?.openSession(session);
    });
    noteCommand("suggest-links", "cmdLinks", (file) => suggestLinks(this, file));
    noteCommand("check", "cmdCheck", (file) => checkUnderstanding(this, file));
    noteCommand("cards", "cmdCards", (file) => makeCards(this, file));

    this.registerEvent(this.app.vault.on("rename", (file, from) => void this.store.renamed(from, file.path)));
    // plan card links. anyone can craft one, so only prefill, never send
    this.registerObsidianProtocolHandler("study-with-claude", async ({ topic }) => {
      const title = sanitizeName(topic ?? "");
      (await this.openChat())?.newSession(title, title && t("explainTopic", { topic: title }));
    });

    this.app.workspace.onLayoutReady(() => {
      if (!this.settings.setupDone) this.openWizard();
    });
  }

  onunload() {
    this.unloaded.abort();
  }

  instructions(): string {
    const preset = PRESETS[this.settings.preset]?.text;
    return preset ? t(preset) : this.settings.customInstructions;
  }

  async saveSettings() {
    await this.saveData(this.settings);
  }

  openWizard() {
    new SetupWizard(this).open();
  }

  refreshViews() {
    for (const leaf of this.app.workspace.getLeavesOfType(VIEW_TYPE)) {
      if (leaf.view instanceof ChatView) leaf.view.build();
    }
  }

  async openChat(): Promise<ChatView | undefined> {
    const { workspace } = this.app;
    const leaf = workspace.getLeavesOfType(VIEW_TYPE)[0] ?? workspace.getRightLeaf(false);
    if (!leaf) return;
    await leaf.setViewState({ type: VIEW_TYPE, active: true });
    await workspace.revealLeaf(leaf);
    return leaf.view instanceof ChatView ? leaf.view : undefined;
  }
}

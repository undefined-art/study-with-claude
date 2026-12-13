import { AbstractInputSuggest, App, PluginSettingTab, Setting, TFolder, getLanguage } from "obsidian";
import { getApiKey, onDesktop, setApiKey } from "./backend.ts";
import { LANGUAGE_NAMES, setLanguage, t, type Key } from "./i18n.ts";
import type StudyPlugin from "./main.ts";

export const DEFAULT_SETTINGS = {
  setupDone: false,
  uiLanguage: "auto",
  claudePath: "",
  folder: "Atomic Notes",
  draftFolder: "Drafts",
  preset: "concise",
  customInstructions: "",
  noteLanguage: "",
  tags: "quick, note",
  template: "",
  autoDraft: true,
  showThinking: true,
  chatModel: "sonnet",
  noteModel: "haiku",
  lastSessionId: "",
};

export type Settings = typeof DEFAULT_SETTINGS;
type TextKey = { [K in keyof Settings]: Settings[K] extends string ? K : never }[keyof Settings];
type FlagKey = { [K in keyof Settings]: Settings[K] extends boolean ? K : never }[keyof Settings];

export const PRESETS: Record<string, { name: Key; text?: Key }> = {
  concise: { name: "presetConcise", text: "presetConciseText" },
  detailed: { name: "presetDetailed", text: "presetDetailedText" },
  qa: { name: "presetQa", text: "presetQaText" },
  custom: { name: "presetCustom" },
};

// CLI aliases, always the latest version
export const MODELS: Record<string, string> = { opus: "Opus", sonnet: "Sonnet", haiku: "Haiku" };
export const modelName = (id: string) => MODELS[id] ?? id;

export class FolderSuggest extends AbstractInputSuggest<string> {
  private input: HTMLInputElement;

  constructor(app: App, input: HTMLInputElement) {
    super(app, input);
    this.input = input;
  }

  getSuggestions(query: string) {
    return this.app.vault
      .getAllFolders()
      .map((f: TFolder) => f.path)
      .filter((path) => path.toLowerCase().includes(query.toLowerCase()));
  }

  renderSuggestion(path: string, el: HTMLElement) {
    el.setText(path);
  }

  selectSuggestion(path: string) {
    this.input.value = path;
    this.input.trigger("input");
    this.close();
  }
}

// used by both settings and the wizard
export class Fields {
  private plugin: StudyPlugin;
  private el: HTMLElement;
  private rerender: () => void;

  constructor(plugin: StudyPlugin, el: HTMLElement, rerender: () => void) {
    this.plugin = plugin;
    this.el = el;
    this.rerender = rerender;
  }

  private async set<K extends keyof Settings>(key: K, value: Settings[K]) {
    this.plugin.settings[key] = value;
    await this.plugin.saveSettings();
  }

  private setting(name: Key, desc?: Key) {
    const setting = new Setting(this.el).setName(t(name));
    if (desc) setting.setDesc(t(desc));
    return setting;
  }

  text(key: TextKey, name: Key, desc?: Key, folder = false) {
    this.setting(name, desc).addText((c) => {
      c.setValue(this.plugin.settings[key]).onChange((value) => void this.set(key, value));
      if (folder) new FolderSuggest(this.plugin.app, c.inputEl);
    });
  }

  flag(key: FlagKey, name: Key, desc?: Key) {
    this.setting(name, desc).addToggle((c) => c.setValue(this.plugin.settings[key]).onChange((v) => void this.set(key, v)));
  }

  apiKey() {
    this.setting("setApiKey", "setApiKeyDesc").addText((c) => {
      c.inputEl.type = "password";
      c.setValue(getApiKey(this.plugin.app)).onChange((value) => setApiKey(this.plugin.app, value));
    });
  }

  language() {
    this.setting("setUiLanguage", "setUiLanguageDesc").addDropdown((c) =>
      c
        .addOptions({ auto: t("langAuto"), ...LANGUAGE_NAMES })
        .setValue(this.plugin.settings.uiLanguage)
        .onChange(async (value) => {
          await this.set("uiLanguage", value);
          setLanguage(value, getLanguage());
          this.plugin.refreshViews();
          this.rerender();
        }),
    );
  }

  style() {
    this.setting("setPreset").addDropdown((c) => {
      for (const [id, preset] of Object.entries(PRESETS)) c.addOption(id, t(preset.name));
      c.setValue(this.plugin.settings.preset).onChange(async (value) => {
        await this.set("preset", value);
        this.rerender();
      });
    });
    // editing a preset makes it custom
    const instructions = this.setting("setInstructions");
    instructions.settingEl.addClass("swc-stacked");
    instructions.addTextArea((c) => {
      c.setValue(this.plugin.instructions()).onChange(async (value) => {
        this.plugin.settings.customInstructions = value;
        await this.set("preset", "custom");
      });
      c.inputEl.rows = 5;
      c.inputEl.addClass("swc-field");
    });
  }

  folders() {
    this.text("folder", "setFolder", undefined, true);
    this.text("draftFolder", "setDraftFolder", "setDraftFolderDesc", true);
  }

  structure() {
    this.style();
    this.text("noteLanguage", "setNoteLanguage", "setNoteLanguageDesc");
    this.text("tags", "setTags", "setTagsDesc");
    this.text("template", "setTemplate", "setTemplateDesc");
  }

  behavior() {
    this.flag("autoDraft", "setAutoDraft", "setAutoDraftDesc");
    this.flag("showThinking", "setShowThinking", "setShowThinkingDesc");
    this.models();
  }

  models() {
    this.model("chatModel", "setChatModel", "setChatModelDesc");
    this.model("noteModel", "setNoteModel", "setNoteModelDesc");
  }

  private model(key: "chatModel" | "noteModel", name: Key, desc: Key) {
    const current = this.plugin.settings[key];
    this.setting(name, desc).addDropdown((c) =>
      c
        .addOptions({ ...MODELS, [current]: modelName(current) })
        .setValue(current)
        .onChange(async (value) => {
          await this.set(key, value);
          this.plugin.refreshViews();
        }),
    );
  }
}

export class StudySettingTab extends PluginSettingTab {
  plugin: StudyPlugin;

  constructor(app: App, plugin: StudyPlugin) {
    super(app, plugin);
    this.plugin = plugin;
  }

  display() {
    this.containerEl.empty();
    this.containerEl.addClass("swc-settings");
    this.group(null, (fields, el) => {
      fields.language();
      fields.flag("showThinking", "setShowThinking", "setShowThinkingDesc");
      new Setting(el).setName(t("cmdSetup")).addButton((b) =>
        b.setButtonText(t("openDraft")).onClick(() => this.plugin.openWizard()),
      );
    });
    this.group("grpModels", (fields) => fields.models());
    this.group("grpPlaces", (fields) => fields.folders());
    this.group("grpFormat", (fields) => {
      fields.structure();
      fields.flag("autoDraft", "setAutoDraft", "setAutoDraftDesc");
    });
    if (onDesktop()) this.group("grpClaude", (fields) => fields.text("claudePath", "setClaudePath", "setClaudePathDesc"));
    else this.group("grpApi", (fields) => fields.apiKey());
  }

  // SettingGroup needs a newer Obsidian, so build the same markup by hand
  private group(heading: Key | null, build: (fields: Fields, el: HTMLElement) => void) {
    const group = this.containerEl.createDiv({ cls: "setting-group" });
    if (heading) new Setting(group).setName(t(heading)).setHeading();
    const el = group.createDiv({ cls: "setting-items" });
    build(new Fields(this.plugin, el, () => this.display()), el);
  }
}

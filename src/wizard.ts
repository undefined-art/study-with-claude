import { Modal, Setting } from "obsidian";
import { checkKey } from "./api.ts";
import { getApiKey, onDesktop, setApiKey } from "./backend.ts";
import { checkConnection } from "./claude.ts";
import { t, type Key } from "./i18n.ts";
import type StudyPlugin from "./main.ts";
import { Fields } from "./settings.ts";

const TITLES: Key[] = ["wizLanguageTitle", "wizClaudeTitle", "wizFoldersTitle", "wizStructureTitle", "wizBehaviorTitle"];

export class SetupWizard extends Modal {
  private plugin: StudyPlugin;
  private step = 0;

  constructor(plugin: StudyPlugin) {
    super(plugin.app);
    this.plugin = plugin;
  }

  onOpen() {
    this.modalEl.addClass("swc-modal", "swc-wizard");
    this.render();
  }

  private render() {
    const el = this.contentEl;
    el.empty();
    this.setTitle(t("wizTitle"));

    const count = t("wizStep", { i: this.step + 1, n: TITLES.length });
    const progress = el.createDiv({ cls: "swc-steps", attr: { role: "img", "aria-label": count } });
    TITLES.forEach((_, i) => progress.createSpan({ cls: i <= this.step ? "is-done" : "" }));
    el.createEl("h3", { text: t(TITLES[this.step]) });

    const body = el.createDiv({ cls: "swc-wizard-body" });
    const fields = new Fields(this.plugin, body, () => this.render());
    [
      () => fields.language(),
      () => (onDesktop() ? this.connection(body) : this.apiKey(body)),
      () => fields.folders(),
      () => fields.structure(),
      () => fields.behavior(),
    ][this.step]();

    const last = this.step === TITLES.length - 1;
    const nav = new Setting(el);
    nav.settingEl.addClass("swc-wizard-nav");
    if (this.step > 0) nav.addButton((b) => b.setButtonText(t("previous")).onClick(() => this.go(-1)));
    nav.addButton((b) =>
      b.setButtonText(t(last ? "done" : "next")).setCta().onClick(() => (last ? void this.finish() : this.go(1))),
    );
  }

  private connection(el: HTMLElement) {
    el.createEl("p", { text: t("wizClaudeText") });
    const row = el.createDiv({ cls: "swc-check" });
    const status = row.createDiv({ cls: "swc-status", attr: { "aria-live": "polite" } });
    const again = row.createEl("button", { text: t("wizCheck") });
    const advanced = el.createEl("details", { cls: "swc-advanced" });
    advanced.createEl("summary", { text: t("setClaudePath") });
    // plain input, a Setting row adds a divider
    const path = advanced.createEl("input", {
      type: "text",
      cls: "swc-field",
      attr: { placeholder: "~/.local/bin/claude", "aria-label": t("setClaudePath") },
    });
    path.value = this.plugin.settings.claudePath;
    path.addEventListener("input", () => {
      this.plugin.settings.claudePath = path.value;
      void this.plugin.saveSettings();
    });

    const check = async () => {
      again.disabled = true;
      status.className = "swc-status";
      status.setText(t("wizChecking"));
      try {
        const ok = await checkConnection(this.plugin.settings.claudePath, this.plugin.unloaded.signal);
        status.addClass(ok ? "is-ok" : "is-error");
        status.setText(t(ok ? "wizConnected" : "wizNotLoggedIn"));
        advanced.open ||= !ok;
      } catch (error) {
        status.addClass("is-error");
        status.setText(error instanceof Error ? error.message : String(error));
        advanced.open = true;
      }
      again.disabled = false;
    };
    again.addEventListener("click", () => void check());
    void check();
  }

  private apiKey(el: HTMLElement) {
    el.createEl("p", { text: t("wizApiText") });
    const input = el.createEl("input", {
      type: "password",
      cls: "swc-field",
      attr: { placeholder: "sk-ant-…", "aria-label": t("setApiKey"), autocomplete: "off" },
    });
    input.value = getApiKey(this.app);
    input.addEventListener("input", () => setApiKey(this.app, input.value));
    const row = el.createDiv({ cls: "swc-check" });
    const status = row.createDiv({ cls: "swc-status", attr: { "aria-live": "polite" } });
    const again = row.createEl("button", { text: t("wizCheck") });
    again.addEventListener("click", async () => {
      again.disabled = true;
      status.className = "swc-status";
      status.setText(t("wizChecking"));
      try {
        await checkKey(getApiKey(this.app), this.plugin.unloaded.signal);
        status.addClass("is-ok");
        status.setText(t("wizConnected"));
      } catch (error) {
        status.addClass("is-error");
        status.setText(error instanceof Error ? error.message : String(error));
      }
      again.disabled = false;
    });
  }

  private go(delta: number) {
    this.step += delta;
    this.render();
  }

  private async finish() {
    this.plugin.settings.setupDone = true;
    await this.plugin.saveSettings();
    this.close();
    this.plugin.refreshViews();
    await this.plugin.openChat();
  }
}

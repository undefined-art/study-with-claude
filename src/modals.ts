import { App, Component, MarkdownRenderer, Modal, Setting, setIcon } from "obsidian";
import { t } from "./i18n.ts";
import { notePath, getFile } from "./notes.ts";
import { FolderSuggest } from "./settings.ts";
import type { Proposal } from "./study.ts";
import { sanitizeMarkdown, sanitizeName } from "./text.ts";

export class PromptModal extends Modal {
  constructor(app: App, title: string, submit: (value: string) => void, options: { multiline?: boolean; value?: string } = {}) {
    super(app);
    this.modalEl.addClass("swc-modal");
    this.setTitle(title);
    const attr = { "aria-label": title };
    const field = options.multiline
      ? this.contentEl.createEl("textarea", { attr: { ...attr, rows: "8" } })
      : this.contentEl.createEl("input", { type: "text", attr });
    field.addClass("swc-field");
    field.value = options.value ?? "";
    const done = () => {
      const value = field.value.trim();
      if (!value) return;
      this.close();
      submit(value);
    };
    field.addEventListener("keydown", (e: Event) => {
      const key = e as KeyboardEvent;
      if (key.key === "Enter" && !key.isComposing && (!options.multiline || key.metaKey || key.ctrlKey)) done();
    });
    new Setting(this.contentEl).addButton((b) => b.setButtonText(t("ok")).setCta().onClick(done));
  }
}

export class ConfirmModal extends Modal {
  constructor(app: App, text: string, action: string, confirm: () => unknown) {
    super(app);
    this.modalEl.addClass("swc-modal");
    this.setTitle(action);
    this.contentEl.createEl("p", { text });
    new Setting(this.contentEl)
      .addButton((b) => b.setButtonText(t("cancel")).onClick(() => this.close()))
      .addButton((b) =>
        b.setButtonText(action).setWarning().onClick(() => {
          this.close();
          void confirm();
        }),
      );
  }
}

export class FinalModal extends Modal {
  private rendered = new Component();
  private proposal: Proposal;
  private save: (proposal: Proposal) => Promise<void>;

  constructor(app: App, proposal: Proposal, save: (proposal: Proposal) => Promise<void>) {
    super(app);
    this.proposal = proposal;
    this.save = save;
  }

  onOpen() {
    this.modalEl.addClass("swc-modal", "swc-final");
    this.setTitle(t("finalTitle"));
    const result = { ...this.proposal };
    const el = this.contentEl;

    const name = el.createEl("input", { type: "text", cls: "swc-final-name", attr: { "aria-label": t("finalName"), placeholder: t("finalName") } });
    name.value = result.title;
    const place = el.createDiv({ cls: "swc-final-folder" });
    setIcon(place.createSpan(), "folder");
    const folder = place.createEl("input", { type: "text", attr: { "aria-label": t("finalFolder"), placeholder: t("finalFolder") } });
    folder.value = result.folder;
    new FolderSuggest(this.app, folder);

    const tabs = el.createDiv({ cls: "swc-tabs", attr: { role: "tablist" } });
    const panel = el.createDiv({ cls: "swc-panel" });
    const preview = panel.createDiv({ cls: "swc-preview markdown-rendered" });
    const editor = panel.createEl("textarea", { cls: "swc-editor", attr: { "aria-label": t("finalBody"), spellcheck: "false" } });
    editor.value = result.body;

    const footer = el.createDiv({ cls: "swc-final-footer" });
    const warning = footer.createDiv({ cls: "swc-final-warning", text: t("finalAppend") });
    const path = () => notePath(result.folder, sanitizeName(result.title));
    const check = () => warning.toggleClass("is-visible", !!getFile(this.app, path()));
    name.addEventListener("input", () => {
      result.title = name.value;
      check();
    });
    folder.addEventListener("input", () => {
      result.folder = folder.value;
      check();
    });
    check();

    const show = async (edit: boolean) => {
      buttons.forEach((button, i) => button.setAttribute("aria-selected", String(i === Number(edit))));
      preview.toggle(!edit);
      editor.toggle(edit);
      if (edit) return editor.focus();
      this.rendered.unload();
      this.rendered = new Component();
      this.rendered.load();
      preview.empty();
      await MarkdownRenderer.render(this.app, sanitizeMarkdown(editor.value), preview, path(), this.rendered);
    };
    const buttons = [t("tabPreview"), t("tabEdit")].map((label, i) => {
      const button = tabs.createEl("button", { text: label, attr: { role: "tab" } });
      button.addEventListener("click", () => void show(i === 1));
      return button;
    });
    void show(false);

    const cancel = footer.createEl("button", { text: t("cancel") });
    cancel.addEventListener("click", () => this.close());
    const save = footer.createEl("button", { text: t("save"), cls: "mod-cta" });
    save.addEventListener("click", async () => {
      save.disabled = true;
      try {
        await this.save({ ...result, body: editor.value });
        this.close();
      } finally {
        save.disabled = false;
      }
    });
  }

  onClose() {
    this.rendered.unload();
  }
}

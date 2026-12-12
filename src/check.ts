import { Component, MarkdownRenderer, Modal, Setting, TFile } from "obsidian";
import { askNotes, withNotice } from "./common.ts";
import { t } from "./i18n.ts";
import { PromptModal } from "./modals.ts";
import { sanitizeMarkdown } from "./text.ts";
import type StudyPlugin from "./main.ts";

export function checkUnderstanding(plugin: StudyPlugin, file: TFile) {
  const { app } = plugin;
  new PromptModal(app, t("checkPrompt", { name: file.basename }), (explanation) =>
    withNotice(t("checkRunning"), async () => {
      const content = await app.vault.cachedRead(file);
      const review = await askNotes(
        plugin,
        "Compare the student's explanation with the notes. Briefly: what is right, what is missing, what is wrong (with the correction), and one follow-up question. If the notes themselves are wrong, say so. Answer in the language of the explanation.",
        `<note>\n${content}\n</note>\n<explanation>\n${explanation}\n</explanation>`,
      );
      const modal = new Modal(app);
      modal.modalEl.addClass("swc-modal");
      modal.setTitle(t("checkTitle"));
      const component = new Component();
      component.load();
      modal.onClose = () => component.unload();
      modal.contentEl.createEl("details").createEl("summary", { text: t("checkYours") }).parentElement!.createEl("p", { text: explanation });
      await MarkdownRenderer.render(app, sanitizeMarkdown(review), modal.contentEl.createDiv(), file.path, component);
      const session = plugin.store.list().find((s) => s.draftPath === file.path);
      if (session) {
        new Setting(modal.contentEl).addButton((b) =>
          b.setButtonText(t("finalize")).onClick(async () => {
            modal.close();
            const view = await plugin.openChat();
            view?.openSession(session);
            await view?.finalize(session);
          }),
        );
      }
      modal.open();
    }),
  { multiline: true }).open();
}

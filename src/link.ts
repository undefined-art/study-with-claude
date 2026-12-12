import { App, Modal, Setting, TFile, getAllTags } from "obsidian";
import { askNotes, withNotice } from "./common.ts";
import { allLanguages, t } from "./i18n.ts";
import { PromptModal } from "./modals.ts";
import { createNew } from "./notes.ts";
import { appendUnderHeading, sanitizeMarkdown, sanitizeName } from "./text.ts";
import type StudyPlugin from "./main.ts";

// TODO: only the first 1000 titles, filter by tag/folder for big vaults
function catalog(app: App, except?: TFile) {
  const files = app.vault.getMarkdownFiles().filter((f) => f !== except).slice(0, 1000);
  const list = files
    .map((f) => {
      const cache = app.metadataCache.getFileCache(f);
      const tags = cache ? (getAllTags(cache) ?? []).join(" ") : "";
      return `${f.basename} ${tags}`.trim();
    })
    .join("\n");
  return { names: new Set(files.map((f) => f.basename)), list };
}

const strings = { type: "array", items: { type: "string" } };

export function suggestLinks(plugin: StudyPlugin, file: TFile) {
  return withNotice(t("linking"), async () => {
    const { app } = plugin;
    const content = await app.vault.cachedRead(file);
    const { names, list } = catalog(app, file);
    const { links } = await askNotes<{ links: string[] }>(
      plugin,
      "Pick the notes from the list that are really related to this one, at most 10. Copy names exactly, without tags.",
      `<note title="${file.basename}">\n${content}\n</note>\n<notes>\n${list}\n</notes>`,
      { type: "object", properties: { links: strings }, required: ["links"] },
    );
    const found = [...new Set(links)].filter((name) => names.has(name) && !content.includes(`[[${name}]]`));
    if (!found.length) throw new Error(t("noLinks"));
    new LinkModal(app, found, async (chosen) => {
      const bullets = chosen.map((name) => `- [[${name}]]`).join("\n");
      await app.vault.process(file, (data) => appendUnderHeading(data, [t("related"), ...allLanguages("related")].map((h) => `## ${h}`), bullets));
    }).open();
  });
}

class LinkModal extends Modal {
  constructor(app: App, names: string[], submit: (chosen: string[]) => unknown) {
    super(app);
    this.modalEl.addClass("swc-modal");
    this.setTitle(t("addLinks"));
    const chosen = new Set(names);
    for (const name of names) {
      new Setting(this.contentEl).setName(name).addToggle((t) =>
        t.setValue(true).onChange((on) => void (on ? chosen.add(name) : chosen.delete(name))),
      );
    }
    new Setting(this.contentEl).addButton((b) =>
      b.setButtonText(t("add")).setCta().onClick(() => {
        this.close();
        if (chosen.size) void submit([...chosen]);
      }),
    );
  }
}

export function buildMoc(plugin: StudyPlugin) {
  new PromptModal(plugin.app, t("mocPrompt"), (topic) =>
    withNotice(t("mocRunning"), async () => {
      const { app } = plugin;
      const { names, list } = catalog(app);
      const { sections } = await askNotes<{ sections: { heading: string; notes: string[] }[] }>(
        plugin,
        "Build a map of content for the topic: pick only the related notes from the list and group them into sections, with headings in the language of the topic. Copy names exactly, without tags.",
        `Topic: ${topic}\n<notes>\n${list}\n</notes>`,
        {
          type: "object",
          properties: {
            sections: {
              type: "array",
              items: { type: "object", properties: { heading: { type: "string" }, notes: strings }, required: ["heading", "notes"] },
            },
          },
          required: ["sections"],
        },
      );
      const body = sections
        .map((s) => ({ heading: s.heading.replace(/\n/g, " "), notes: s.notes.filter((n) => names.has(n)) }))
        .filter((s) => s.notes.length)
        .map((s) => `## ${s.heading}\n\n${s.notes.map((n) => `- [[${n}]]`).join("\n")}`)
        .join("\n\n");
      if (!body) throw new Error(t("noLinks"));
      const file = await createNew(app, plugin.settings.folder, `MOC ${sanitizeName(topic)}`, sanitizeMarkdown(body) + "\n");
      await app.workspace.getLeaf(true).openFile(file);
    }),
  ).open();
}

import { askNotes, withNotice } from "./common.ts";
import { t } from "./i18n.ts";
import { PromptModal } from "./modals.ts";
import { createNew } from "./notes.ts";
import { formatBoard, sanitizeName } from "./text.ts";
import type StudyPlugin from "./main.ts";

export function makePlan(plugin: StudyPlugin) {
  const { app } = plugin;
  new PromptModal(app, t("planPrompt"), (topic) =>
    withNotice(t("planRunning"), async () => {
      const { subtopics } = await askNotes<{ subtopics: string[] }>(
        plugin,
        "Make a study plan for the topic: 5 to 15 short subtopics in the order to study them, in the language of the request.",
        topic,
        { type: "object", properties: { subtopics: { type: "array", items: { type: "string" } } }, required: ["subtopics"] },
      );
      if (!subtopics.length) throw new Error(t("planEmpty"));
      const board = formatBoard(subtopics, app.vault.getName(), [t("todo"), t("doing"), t("finished")]);
      const file = await createNew(app, plugin.settings.folder, t("planFile", { topic: sanitizeName(topic) }), board);
      await app.workspace.getLeaf(true).openFile(file);
    }),
  ).open();
}

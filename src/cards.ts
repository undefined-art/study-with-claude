import { TFile } from "obsidian";
import { askNotes, withNotice } from "./common.ts";
import { allLanguages, t } from "./i18n.ts";
import { appendUnderHeading, formatCards, sanitizeMarkdown } from "./text.ts";
import type StudyPlugin from "./main.ts";

// Spaced Repetition plugin format
export function makeCards(plugin: StudyPlugin, file: TFile) {
  return withNotice(t("cardsRunning"), async () => {
    const content = await plugin.app.vault.cachedRead(file);
    const { cards } = await askNotes<{ cards: { question: string; answer: string }[] }>(
      plugin,
      `Make up to 10 spaced repetition flashcards from the note: one fact per card, one-line answer. Do not repeat existing cards; return an empty list if there is nothing new. Language: ${plugin.settings.noteLanguage.trim() || "the language of the note"}.`,
      content,
      {
        type: "object",
        properties: {
          cards: {
            type: "array",
            items: { type: "object", properties: { question: { type: "string" }, answer: { type: "string" } }, required: ["question", "answer"] },
          },
        },
        required: ["cards"],
      },
    );
    let block = sanitizeMarkdown(formatCards(cards));
    if (!block) throw new Error(t("noCards"));
    if (!content.includes("#flashcards")) block = `#flashcards\n\n${block}`;
    await plugin.app.vault.process(file, (data) => appendUnderHeading(data, [t("cards"), ...allLanguages("cards")].map((h) => `## ${h}`), `\n${block}`));
  });
}

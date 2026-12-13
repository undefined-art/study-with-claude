import { App, Notice, TFile } from "obsidian";
import { ask, getApiKey } from "./backend.ts";
import type StudyPlugin from "./main.ts";

export function askNotes<T = string>(plugin: StudyPlugin, system: string, prompt: string, schema?: object): Promise<T> {
  const { claudePath, noteModel } = plugin.settings;
  return ask<T>({ bin: claudePath, apiKey: getApiKey(plugin.app), model: noteModel, system, prompt, signal: plugin.unloaded.signal }, schema);
}

export async function withNotice(label: string, task: () => Promise<void>) {
  const notice = new Notice(`${label}…`, 0);
  try {
    await task();
  } catch (error) {
    new Notice(`${label}: ${error instanceof Error ? error.message : error}`, 10_000);
  } finally {
    notice.hide();
  }
}

export function onActiveNote(app: App, run: (file: TFile) => unknown) {
  return (checking: boolean) => {
    const file = app.workspace.getActiveFile();
    if (file?.extension !== "md") return false;
    if (!checking) void run(file);
    return true;
  };
}

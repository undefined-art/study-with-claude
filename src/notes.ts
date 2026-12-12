import { App, TFile, normalizePath } from "obsidian";
import { extensionOf } from "./attachments.ts";
import { allLanguages, t } from "./i18n.ts";
import { addLines, appendNote, fillTemplate, sanitizeName, splitSection } from "./text.ts";

const BUILTIN_TEMPLATE = `---
title: "{{title}}"
createdAt: {{date}}
tags: [{{tags}}]
---
`;

export const today = () => new Date().toLocaleDateString("sv");

export function getFile(app: App, path: string | undefined): TFile | undefined {
  const file = path ? app.vault.getAbstractFileByPath(path) : null;
  return file instanceof TFile ? file : undefined;
}

export async function ensureFolder(app: App, folder: string): Promise<string> {
  const path = normalizePath(folder.trim() || "/");
  if (path === "/") return "";
  if (path.split("/").includes("..")) throw new Error(t("badFolder", { path: folder }));
  let current = "";
  for (const part of path.split("/")) {
    current = current ? `${current}/${part}` : part;
    if (!app.vault.getAbstractFileByPath(current)) await app.vault.createFolder(current);
  }
  return path;
}

export function notePath(folder: string, name: string): string {
  return normalizePath(folder && folder !== "/" ? `${folder}/${name}.md` : `${name}.md`);
}

export async function freePath(app: App, folder: string, name: string): Promise<string> {
  const dir = await ensureFolder(app, folder);
  const base = sanitizeName(name) || t("untitled");
  let path = notePath(dir, base);
  for (let i = 2; app.vault.getAbstractFileByPath(path); i++) path = notePath(dir, `${base} ${i}`);
  return path;
}

interface FinalNote {
  title: string;
  folder: string;
  body: string;
  templatePath: string;
  tags: string;
}

// only ever appends to an existing note
export async function saveFinalNote(app: App, note: FinalNote): Promise<TFile> {
  const title = sanitizeName(note.title);
  if (!title) throw new Error(t("noName"));
  const path = notePath(await ensureFolder(app, note.folder), title);
  const existing = getFile(app, path);
  if (existing) {
    // merge into the existing attachments section
    const [body, links] = splitSection(note.body, attachmentHeadings());
    await app.vault.process(existing, (data) => addLines(body ? appendNote(data, body) : data, attachmentHeadings(), links));
    return existing;
  }
  let template = BUILTIN_TEMPLATE;
  if (note.templatePath.trim()) {
    const file = getFile(app, normalizePath(note.templatePath.trim()));
    if (!file) throw new Error(t("noTemplate", { path: note.templatePath }));
    template = await app.vault.cachedRead(file);
  }
  const head = fillTemplate(template, { title, date: today(), tags: note.tags });
  return app.vault.create(path, appendNote(head, note.body));
}

export async function createNew(app: App, folder: string, name: string, content: string): Promise<TFile> {
  const path = notePath(await ensureFolder(app, folder), sanitizeName(name));
  if (app.vault.getAbstractFileByPath(path)) throw new Error(t("fileExists", { path }));
  return app.vault.create(path, content);
}

export const attachmentHeadings = () => [t("attachments"), ...allLanguages("attachments")].map((h) => `## ${h}`);

export async function saveAttachments(app: App, files: File[], draftFolder: string): Promise<string[]> {
  const source = notePath(await ensureFolder(app, draftFolder), "attachment");
  const paths: string[] = [];
  for (const file of files) {
    const ext = extensionOf(file.name);
    const base = sanitizeName(file.name.slice(0, -ext.length - 1)) || "file";
    const path = await app.fileManager.getAvailablePathForAttachment(`${base}.${ext}`, source);
    await app.vault.createBinary(path, await file.arrayBuffer());
    paths.push(path);
  }
  return paths;
}

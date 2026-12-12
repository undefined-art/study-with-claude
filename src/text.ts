// no obsidian imports here (tests)
import { allLanguages } from "./i18n.ts";

export const serviceHeadings = () => [...allLanguages("related"), ...allLanguages("cards"), ...allLanguages("attachments")].map((h) => `## ${h}`);

export function sanitizeName(name: string): string {
  return name
    .replace(/[\/\\:#^\[\]|"*?<>\u0000-\u001f]/g, " ")
    .replace(/\s+/g, " ")
    .replace(/^[. ]+|[. ]+$/g, "")
    .slice(0, 100)
    .trim();
}

export function titleFrom(question: string): string {
  const words = sanitizeName(question).split(" ").slice(0, 7).join(" ");
  return words.length > 60 ? words.slice(0, 60).trim() : words;
}

// don't let Templater run model output or load remote images
export function sanitizeMarkdown(md: string): string {
  return md.replace(/<%/g, "<​%").replace(/!\[(?=[^\]]*\]\(\s*https?:)/gi, "[");
}

export function fillTemplate(template: string, vars: Record<string, string>): string {
  return template.replace(/\{\{(title|date|tags)\}\}/g, (_, key: string) => vars[key] ?? "");
}

export function stripFrontmatter(content: string): string {
  return content.replace(/^---\n[\s\S]*?\n---(\n|$)/, "").trim();
}

export function countSections(content: string): number {
  const body = stripFrontmatter(content);
  return body ? (body.match(/^#{1,6} /gm)?.length ?? 1) : 0;
}

// insert above links/cards
export function appendNote(content: string, addition: string): string {
  const positions = serviceHeadings().map((h) => findHeading(content, h)).filter((i) => i >= 0);
  const at = positions.length ? Math.min(...positions) : content.length;
  return join(content.slice(0, at), addition, content.slice(at));
}

// same heading in every language, first one wins for new sections
export function appendUnderHeading(content: string, headings: string[], addition: string): string {
  const heading = headings.find((h) => findHeading(content, h) >= 0) ?? headings[0];
  const start = findHeading(content, heading);
  if (start < 0) return join(content, `${heading}\n\n${addition.trim()}`, "");
  const rest = content.slice(start + heading.length);
  const next = rest.search(/\n#{1,2} /);
  const end = next < 0 ? content.length : start + heading.length + next;
  return `${content.slice(0, end).trimEnd()}\n${addition.trim()}\n${content.slice(end)}`;
}

function findHeading(content: string, heading: string): number {
  const match = new RegExp(`^${heading}[ \\t]*$`, "m").exec(content);
  return match ? match.index : -1;
}

function join(before: string, addition: string, after: string): string {
  const head = before.trimEnd();
  const tail = after ? `\n${after}` : "";
  return `${head}${head ? "\n\n" : ""}${addition.trim()}\n${tail}`;
}

export function formatCards(cards: { question: string; answer: string }[]): string {
  const line = (s: string) => s.replace(/\s*\n\s*/g, " ").replace(/::+/g, ":").trim();
  return cards
    .map((c) => [line(c.question), line(c.answer)])
    .filter(([q, a]) => q && a)
    .map(([q, a]) => `${q}::${a}`)
    .join("\n\n");
}

export function formatBoard(topics: string[], vaultName: string, columns: string[]): string {
  const enc = (s: string) => encodeURIComponent(s).replace(/\(/g, "%28").replace(/\)/g, "%29");
  const cards = topics
    .map(sanitizeName)
    .filter(Boolean)
    .map((name) => `- [ ] [${name}](obsidian://study-with-claude?vault=${enc(vaultName)}&topic=${enc(name)})`)
    .join("\n");
  const [todo, doing, done] = columns;
  return `---\n\nkanban-plugin: board\n\n---\n\n## ${todo}\n\n${cards}\n\n\n## ${doing}\n\n\n\n## ${done}\n\n`;
}

export function splitSection(content: string, headings: string[]): [rest: string, lines: string[]] {
  const heading = headings.find((h) => findHeading(content, h) >= 0);
  if (!heading) return [content, []];
  const start = findHeading(content, heading);
  const next = content.slice(start + heading.length).search(/\n#{1,2} /);
  const end = next < 0 ? content.length : start + heading.length + next;
  const lines = content.slice(start + heading.length, end).split("\n").filter((line) => line.trim());
  return [`${content.slice(0, start).trimEnd()}\n${content.slice(end)}`.trim(), lines];
}

export const linkLine = (path: string) => (/\.(png|jpe?g|gif|webp)$/i.test(path) ? `![[${path}]]` : `[[${path}]]`);

// skips duplicates
export function addLines(content: string, headings: string[], lines: string[]): string {
  const missing = lines.filter((line) => !content.includes(line));
  return missing.length ? appendUnderHeading(content, headings, missing.join("\n")) : content;
}

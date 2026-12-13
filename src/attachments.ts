const IMAGES: Record<string, string> = { png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", gif: "image/gif", webp: "image/webp" };
const TEXT = /^(md|txt|csv|json|ya?ml|xml|html|css|jsx?|tsx?|py|go|rb|rs|java|c|h|cpp|swift|kt|sh|sql|toml|ini|log)$/;
const MB = 1024 * 1024;
// base64 adds ~33%, stay under the API limit
const LIMITS = { image: 3.75 * MB, pdf: 20 * MB, text: 0.5 * MB };
export const TOTAL_LIMIT = 20 * MB;

export const extensionOf = (name: string) => name.slice(name.lastIndexOf(".") + 1).toLowerCase();

export function kindOf(name: string): keyof typeof LIMITS | undefined {
  const ext = extensionOf(name);
  if (IMAGES[ext]) return "image";
  if (ext === "pdf") return "pdf";
  return TEXT.test(ext) ? "text" : undefined;
}

export const fitsLimit = (name: string, size: number) => size <= LIMITS[kindOf(name) ?? "text"];

// no Buffer on mobile
function base64(bytes: ArrayBuffer) {
  const view = new Uint8Array(bytes);
  let binary = "";
  for (let i = 0; i < view.length; i += 0x8000) binary += String.fromCharCode(...view.subarray(i, i + 0x8000));
  return btoa(binary);
}

export function toBlock(name: string, bytes: ArrayBuffer): object {
  const kind = kindOf(name);
  const data = () => base64(bytes);
  if (kind === "image") return { type: "image", source: { type: "base64", media_type: IMAGES[extensionOf(name)], data: data() } };
  if (kind === "pdf") return { type: "document", source: { type: "base64", media_type: "application/pdf", data: data() } };
  return { type: "text", text: `<file name="${name}">\n${new TextDecoder().decode(bytes)}\n</file>` };
}

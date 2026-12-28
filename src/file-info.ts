import { basename, extname } from "node:path";

export interface FileInfo {
  filename: string;
  contentType: string;
  width?: number;
  height?: number;
  description?: string;
}

const UNPRINTABLE = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]+/gu;
const MAX_NAME_BYTES = 200;
const UNKNOWN_TYPE = "application/octet-stream";

const CONTENT_TYPES: Partial<Record<string, string>> = {
  ".csv": "text/csv",
  ".gif": "image/gif",
  ".html": "text/html",
  ".jpeg": "image/jpeg",
  ".jpg": "image/jpeg",
  ".json": "application/json",
  ".log": "text/plain",
  ".md": "text/markdown",
  ".mov": "video/quicktime",
  ".mp3": "audio/mpeg",
  ".mp4": "video/mp4",
  ".pdf": "application/pdf",
  ".png": "image/png",
  ".svg": "image/svg+xml",
  ".txt": "text/plain",
  ".wav": "audio/wav",
  ".webm": "video/webm",
  ".webp": "image/webp",
  ".zip": "application/zip",
};

const oneLine = (text: string): string => text.replace(UNPRINTABLE, " ").trim();

export function describeFile({ filename, contentType, width, height, description }: FileInfo): string {
  const size = width && height ? `, ${width}x${height}` : "";
  const cleanDescription = description ? oneLine(description) : "";
  const note = cleanDescription ? `: ${cleanDescription}` : "";
  const name = oneLine(filename) || "unnamed file";
  const type = oneLine(contentType) || "unknown type";
  return `${name} (${type}${size})${note}`;
}

export function safeFileName(filename: string): string {
  const name = oneLine(filename.split(/[/\\]/).at(-1) ?? "").replace(/^\.+/, "") || "file";
  const extension = extname(name).length <= 20 ? extname(name) : "";
  let stem = "";
  for (const character of name.slice(0, name.length - extension.length)) {
    if (Buffer.byteLength(stem + character + extension) > MAX_NAME_BYTES) { break; }
    stem += character;
  }
  return stem + extension;
}

export function contentTypeFor(path: string): string {
  return CONTENT_TYPES[extname(basename(path)).toLowerCase()] ?? UNKNOWN_TYPE;
}

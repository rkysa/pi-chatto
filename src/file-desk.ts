import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { readFile, stat } from "node:fs/promises";
import { basename, join, resolve } from "node:path";
import { describeError } from "./chatto-server.ts";
import { contentTypeFor, describeFile, safeFileName } from "./file-info.ts";
import type { FilePlace, FileServer, MessagePlace, OutgoingFiles, SharedFile } from "./file-server.ts";

export interface FileDeskOptions {
  /** Undefined while Chatto is not connected. */
  server(): FileServer | undefined;
  temporaryRoot: string;
}

export interface FilesToSend extends Omit<OutgoingFiles, "files"> {
  /** Relative paths start here. */
  cwd: string;
  paths: string[];
}

interface DownloadRequest {
  server: FileServer;
  roomId: string;
  file: SharedFile;
}

type Download = { status: "saved"; line: string } | { status: "failed"; line: string };

async function openFile(path: string): Promise<File> {
  const info = await stat(path).catch(() => { throw new Error(`${path} does not exist or cannot be read.`); });
  if (!info.isFile()) { throw new Error(`${path} is not a file.`); }
  if (info.size === 0) { throw new Error(`${path} is empty.`); }
  return new File([await readFile(path)], basename(path), { type: contentTypeFor(path) });
}

/** Moves files between Chatto and this computer. */
export class FileDesk {
  readonly #options: FileDeskOptions;
  #folder: string | undefined;

  constructor(options: FileDeskOptions) {
    this.#options = options;
  }

  async list(place: FilePlace, signal?: AbortSignal): Promise<string> {
    const files = await this.#server().listFiles(place, signal);
    if (files.length === 0) { return "No files here that the bot may see."; }
    return files.map(file => `- message_id ${file.messageId}: ${describeFile(file)}`).join("\n");
  }

  async download({ roomId, messageId }: MessagePlace, signal?: AbortSignal): Promise<string> {
    const server = this.#server();
    const files = await server.messageFiles({ roomId, messageId }, signal);
    if (files.length === 0) { throw new Error("This message has no files."); }
    const downloads: Download[] = [];
    for (const file of files) { downloads.push(await this.#download({ server, roomId, file }, signal)); }
    const text = downloads.map(({ line }) => line).join("\n");
    if (downloads.every(({ status }) => status === "failed")) { throw new Error(text); }
    return text;
  }

  async send({ cwd, paths, ...message }: FilesToSend, signal?: AbortSignal): Promise<string> {
    const server = this.#server();
    const files: File[] = [];
    for (const path of paths) { files.push(await openFile(resolve(cwd, path))); }
    const { messageId } = await server.sendFiles({ ...message, files }, signal);
    return `Sent ${files.map(({ name }) => name).join(", ")} as message ${messageId}.`;
  }

  clear(): void {
    if (this.#folder) { rmSync(this.#folder, { recursive: true, force: true }); }
    this.#folder = undefined;
  }

  async #download({ server, roomId, file }: DownloadRequest, signal?: AbortSignal): Promise<Download> {
    try {
      const data = await server.readFile(roomId, file, signal);
      return { status: "saved", line: `${this.#save(file, data)} — ${describeFile(file)}` };
    } catch (error) {
      signal?.throwIfAborted();
      return { status: "failed", line: `Could not download ${describeFile(file)}: ${describeError(error)}` };
    }
  }

  #server(): FileServer {
    const server = this.#options.server();
    if (!server) { throw new Error("Chatto is not connected in this session."); }
    return server;
  }

  #save({ id, filename }: SharedFile, data: Uint8Array): string {
    this.#folder ??= mkdtempSync(join(this.#options.temporaryRoot, "pi-chatto-files-"));
    const directory = join(this.#folder, safeFileName(id));
    mkdirSync(directory, { recursive: true, mode: 0o700 });
    const path = join(directory, safeFileName(filename));
    writeFileSync(path, data, { mode: 0o600 });
    return path;
  }
}

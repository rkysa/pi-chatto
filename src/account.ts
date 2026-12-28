import { createHash } from "node:crypto";
import { chmodSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";

export interface Account {
  serverUrl: string;
  apiKey: string;
}

const LOOPBACK = new Set(["localhost", "127.0.0.1", "[::1]"]);

export function serverOrigin(input: string): string {
  const text = input.trim();
  const url = URL.parse(/^[a-z][a-z\d+.-]*:\/\//i.test(text) ? text : `https://${text}`);
  if (!url?.hostname || !["http:", "https:"].includes(url.protocol)) { throw new Error("That is not a web address."); }
  if (url.username || url.password) { throw new Error("The address must not contain a username or password."); }
  if (url.protocol === "http:" && !LOOPBACK.has(url.hostname)) { throw new Error("The address must start with https, otherwise the key is sent unencrypted."); }
  return url.origin;
}

function trimHyphens(text: string): string {
  let start = 0;
  while (start < text.length && text[start] === "-") { start++; }
  let end = text.length;
  while (end > start && text[end - 1] === "-") { end--; }
  return text.slice(start, end);
}

export function accountPath(agentDir: string, projectRoot: string): string {
  const slug = trimHyphens(basename(projectRoot).replace(/[^\w.-]+/g, "-")) || "project";
  const hash = createHash("sha256").update(projectRoot).digest("hex").slice(0, 10);
  return join(agentDir, "chatto", `${slug}-${hash}`, "account.json");
}

const isMissing = (error: unknown): boolean => (error as NodeJS.ErrnoException).code === "ENOENT";

function parseAccount(text: string): Account {
  const { serverUrl, apiKey } = JSON.parse(text) as Partial<Account>;
  if (typeof serverUrl !== "string" || typeof apiKey !== "string" || !apiKey) { throw new Error("incomplete account"); }
  return { serverUrl: serverOrigin(serverUrl), apiKey };
}

export class AccountFile {
  readonly path: string;

  constructor(path: string) {
    this.path = path;
  }

  load(): Account | undefined {
    try {
      return parseAccount(readFileSync(this.path, "utf8"));
    } catch (error) {
      if (isMissing(error)) { return undefined; }
      throw new Error(`The saved Chatto account in ${this.path} cannot be used. Run /chatto setup again.`, { cause: error });
    }
  }

  save(account: Account): void {
    const directory = dirname(this.path);
    mkdirSync(directory, { recursive: true });
    chmodSync(directory, 0o700);
    const temporary = `${this.path}.${process.pid}.tmp`;
    try {
      writeFileSync(temporary, `${JSON.stringify(account, null, 2)}\n`, { mode: 0o600 });
      renameSync(temporary, this.path);
    } finally {
      rmSync(temporary, { force: true });
    }
  }

  remove(): boolean {
    try {
      rmSync(this.path);
      return true;
    } catch (error) {
      if (isMissing(error)) { return false; }
      throw error;
    }
  }
}

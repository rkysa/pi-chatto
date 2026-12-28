import type { ChangedEvent, InboxMessage, PushResult } from "@ranalubis/pi-inbox/contract";
import { AccountFile, accountPath, type Account } from "./account.ts";
import { ChattoConnection, type Connection, type ConnectionHost, type ConnectionStatus } from "./connection.ts";
import { SOURCE } from "./notification.ts";
import { statusLine } from "./status-line.ts";

export const NO_INBOX = "This session does not own the project's inbox. Install pi-inbox, or use /inbox take in this session.";

export interface SessionHost {
  push(message: InboxMessage): PushResult;
  setStatus(text: string | undefined): void;
  error(text: string): void;
  /** Gives the agent Chatto's own tools, or takes them away when there is no account. */
  offerTools(account: Account | undefined): void;
}

export interface SessionOptions {
  agentDir: string;
  host: SessionHost;
  openConnection?: (account: Account, host: ConnectionHost) => Connection;
}

interface OpenConnection {
  account: Account;
  connection: Connection;
}

/** Follows ownership of the inbox: Chatto is connected only while this session owns it. */
export class ChattoSession {
  readonly #options: Required<SessionOptions>;
  #projectRoot: string | undefined;
  #open: OpenConnection | undefined;

  constructor(options: SessionOptions) {
    this.#options = { openConnection: (account, host) => new ChattoConnection(account, host), ...options };
  }

  get projectRoot(): string | undefined {
    return this.#projectRoot;
  }

  get accountPath(): string | undefined {
    return this.#file()?.path;
  }

  inboxReady(projectRoot: string): void {
    this.#projectRoot = projectRoot;
    try {
      this.connect();
    } catch (error) {
      this.#options.host.error(error instanceof Error ? error.message : String(error));
    }
  }

  inboxClosed(): void {
    this.#close();
    this.#projectRoot = undefined;
    this.showStatus();
  }

  async changed(event: ChangedEvent): Promise<void> {
    if (event.source !== SOURCE) { return; }
    if (event.state === "unread") { event.ack(); return; }
    if (!this.#open) { return; }
    try {
      await this.#open.connection.markRead(event.id);
      event.ack();
    } catch {
      // The inbox repeats the event until it is acknowledged.
    }
  }

  connect(): "connected" | "no-account" {
    const account = this.#file()?.load();
    this.#close();
    if (account) { this.#start(account); }
    this.showStatus();
    return account ? "connected" : "no-account";
  }

  disconnect(): boolean {
    const wasOpen = this.#close();
    this.showStatus();
    return wasOpen;
  }

  /** `projectRoot` is the project the account was entered for. */
  useAccount(account: Account, projectRoot: string): void {
    const file = this.#file();
    if (!file || this.#projectRoot !== projectRoot) { throw new Error(NO_INBOX); }
    file.save(account);
    this.connect();
  }

  savedAccount(): Account | undefined {
    return this.#file()?.load();
  }

  forget(): boolean {
    this.#close();
    const removed = this.#file()?.remove() ?? false;
    this.showStatus();
    return removed;
  }

  status(): ConnectionStatus | undefined {
    return this.#open?.connection.status();
  }

  showStatus(): void {
    this.#options.host.setStatus(this.#statusText());
  }

  #statusText(): string | undefined {
    if (this.#open) { return statusLine(this.#open.connection.status()); }
    return this.#hasAccount() ? "chatto: off" : undefined;
  }

  #hasAccount(): boolean {
    try {
      return this.savedAccount() !== undefined;
    } catch {
      return true;
    }
  }

  #file(): AccountFile | undefined {
    return this.#projectRoot === undefined ? undefined : new AccountFile(accountPath(this.#options.agentDir, this.#projectRoot));
  }

  #start(account: Account): void {
    const { host, openConnection } = this.#options;
    const connection = openConnection(account, {
      push: message => host.push(message),
      updated: () => { if (this.#open?.connection === connection) { this.showStatus(); } },
    });
    this.#open = { account, connection };
    connection.start();
    host.offerTools(account);
  }

  #close(): boolean {
    const open = this.#open;
    this.#open = undefined;
    if (!open) { return false; }
    open.connection.stop();
    this.#options.host.offerTools(undefined);
    return true;
  }
}

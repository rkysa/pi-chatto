import type { InboxMessage, PushResult } from "@ranalubis/pi-inbox/contract";
import { BOT_MESSAGE_LIMIT, botRun, pauseNote } from "./bot-limit.ts";
import { describeError, type NotificationSource } from "./chatto-server.ts";
import { inboxMessage, messageSource, type MessageSource } from "./notification.ts";

export const RETRY_MS = 30_000;

export interface DeliveryOptions {
  server: NotificationSource;
  serverUrl: string;
  push(message: InboxMessage): PushResult;
  /** Called with undefined once everything works again. */
  problem(text: string | undefined): void;
}

/** Brings unread Chatto notifications into the inbox. The inbox recognises repeats across restarts. */
export class Delivery {
  readonly #options: DeliveryOptions;
  readonly #handled = new Set<string>();
  #running = false;
  #requested = false;
  #stopped = false;
  #retry: NodeJS.Timeout | undefined;

  constructor(options: DeliveryOptions) {
    this.#options = options;
  }

  request(): void {
    this.#requested = true;
    if (!this.#running) { void this.#runWhileRequested(); }
  }

  stop(): void {
    this.#stopped = true;
    clearTimeout(this.#retry);
  }

  async #runWhileRequested(): Promise<void> {
    this.#running = true;
    while (this.#requested && !this.#stopped) {
      this.#requested = false;
      clearTimeout(this.#retry);
      await this.#run();
    }
    this.#running = false;
  }

  async #run(): Promise<void> {
    try {
      await this.#deliverUnread();
      if (!this.#stopped) { this.#options.problem(undefined); }
    } catch (error) {
      if (this.#stopped) { return; }
      this.#options.problem(describeError(error));
      this.#retry = setTimeout(() => this.request(), RETRY_MS);
    }
  }

  async #deliverUnread(): Promise<void> {
    const waiting = (await this.#options.server.unread()).filter(({ id }) => !this.#handled.has(id)).reverse();
    for (const occurrence of waiting) {
      if (this.#stopped) { return; }
      const source = messageSource(occurrence);
      if (source && await this.#deliver(source) === "closed") { return; }
      this.#handled.add(occurrence.id);
    }
  }

  async #deliver(source: MessageSource): Promise<"done" | "closed"> {
    const note = source.fromBot ? await this.#botNote(source) : undefined;
    if (this.#stopped) { return "closed"; }
    if (note === null) { return "done"; }
    const text = await this.#options.server.messageText(source);
    if (this.#stopped) { return "closed"; }
    if (text.status === "missing") { return "done"; }
    const { body, files } = text.status === "found" ? text : { body: undefined, files: [] };
    const result = this.#options.push(inboxMessage(source, { body, files, serverUrl: this.#options.serverUrl, ...(note ? { note } : {}) }));
    if (result.status === "failed") { throw new Error(`The inbox could not store a message: ${result.reason}`); }
    return result.status === "closed" ? "closed" : "done";
  }

  /** Undefined delivers normally, null drops the bot message, a string adds a pause note. */
  async #botNote(source: MessageSource): Promise<string | undefined | null> {
    if (source.kind === "dm") { return null; }
    const history = await this.#options.server.threadHistory(source);
    if (history.status !== "found") { return null; }
    const run = botRun(history.messages, source.messageId);
    if (!run || run.count > BOT_MESSAGE_LIMIT) { return null; }
    if (run.count < BOT_MESSAGE_LIMIT) {
      return source.kind === "mention" ? undefined : null;
    }
    if (source.kind === "mention") { return pauseNote(run.firstPerson); }
    if (!run.nextBot) { return null; }
    const bot = await this.#options.server.bot();
    return bot.login === run.nextBot.login ? pauseNote(run.firstPerson) : null;
  }
}

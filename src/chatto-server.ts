import { createApi, type Api } from "@chatto/client";
import { NotificationService, ViewerService, type NotificationOccurrence } from "@chatto/client/types";
import { Code, ConnectError } from "@connectrpc/connect";
import type { Account } from "./account.ts";
import type { FileInfo } from "./file-info.ts";
import type { MessageSource } from "./notification.ts";

const PAGE_SIZE = 100;

export type MessageText =
  | { status: "found"; body: string; files: FileInfo[] }
  | { status: "missing" }
  | { status: "forbidden" };

export interface NotificationSource {
  /** Newest first. */
  unread(): Promise<NotificationOccurrence[]>;
  messageText(source: MessageSource): Promise<MessageText>;
}

export interface Bot {
  login: string;
  displayName: string;
}

export const hasCode = (error: unknown, ...codes: Code[]): boolean => error instanceof ConnectError && codes.includes(error.code);

export function describeError(error: unknown): string {
  if (hasCode(error, Code.Unauthenticated)) { return "Chatto rejected the bot's key"; }
  if (error instanceof ConnectError) { return error.rawMessage; }
  return error instanceof Error ? error.message : String(error);
}

export class ChattoServer implements NotificationSource {
  readonly #api: Api;

  constructor(account: Account) {
    this.#api = createApi(account);
  }

  async bot(): Promise<Bot> {
    const { user } = await this.#api.service(ViewerService).getViewer({});
    const profile = user?.profile;
    if (!profile) { throw new Error("Chatto did not say which account this key belongs to"); }
    if (!profile.bot) { throw new Error(`This key belongs to @${profile.login}, which is not a bot`); }
    return { login: profile.login, displayName: profile.displayName };
  }

  async unread(): Promise<NotificationOccurrence[]> {
    const notifications = this.#api.service(NotificationService);
    const found = new Map<string, NotificationOccurrence>();
    for (let offset = 0; ; offset += PAGE_SIZE) {
      const { occurrences, page, unreadCount } = await notifications.listNotificationOccurrences({ page: { limit: PAGE_SIZE, offset } });
      for (const occurrence of occurrences) { if (occurrence.unread) { found.set(occurrence.id, occurrence); } }
      if (found.size >= unreadCount || !page?.hasMore || occurrences.length === 0) { return [...found.values()]; }
    }
  }

  async messageText({ roomId, messageId }: MessageSource): Promise<MessageText> {
    try {
      const message = await this.#api.getMessage({ roomId, messageId });
      return message ? { status: "found", body: message.body ?? "", files: message.attachments ?? [] } : { status: "missing" };
    } catch (error) {
      if (hasCode(error, Code.PermissionDenied)) { return { status: "forbidden" }; }
      if (hasCode(error, Code.NotFound)) { return { status: "missing" }; }
      throw error;
    }
  }

  /** A notification that no longer exists counts as read. */
  async markRead(notificationId: string): Promise<void> {
    try {
      await this.#api.service(NotificationService).markNotificationRead({ notificationId });
    } catch (error) {
      if (!hasCode(error, Code.NotFound)) { throw error; }
    }
  }
}

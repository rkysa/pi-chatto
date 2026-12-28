import { createApi, type Api } from "@chatto/client";
import {
  NotificationService, RoomService, ThreadService, ViewerService,
  type Message as ChattoMessage, type NotificationOccurrence, type RoomTimelinePage, type User,
} from "@chatto/client/types";
import { Code, ConnectError } from "@connectrpc/connect";
import type { Account } from "./account.ts";
import type { ThreadEntry } from "./bot-limit.ts";
import type { FileInfo } from "./file-info.ts";
import type { MessageSource } from "./notification.ts";

const PAGE_SIZE = 100;

export type MessageText =
  | { status: "found"; body: string; files: FileInfo[] }
  | { status: "missing" }
  | { status: "forbidden" };

export type ThreadHistory =
  | { status: "found"; messages: ThreadEntry[] }
  | { status: "missing" }
  | { status: "forbidden" };

export interface NotificationSource {
  /** Newest first. */
  unread(): Promise<NotificationOccurrence[]>;
  messageText(source: MessageSource): Promise<MessageText>;
  threadHistory(source: MessageSource): Promise<ThreadHistory>;
  bot(): Promise<Bot>;
}

export interface Bot {
  login: string;
  displayName: string;
}

class IncompleteHistory extends Error {}

interface HistoryRecord {
  messageId: string;
  actorId: string;
  seconds: bigint;
  nanos: number;
}

function collectHistoryPage(
  page: RoomTimelinePage,
  events: Map<string, HistoryRecord>,
  users: Map<string, User>,
  include: (message: ChattoMessage) => boolean,
): void {
  for (const [id, user] of Object.entries(page.includes?.users ?? {})) { users.set(id, user); }
  for (const event of page.events) {
    if (event.event.case !== "messagePosted") { continue; }
    const message = event.event.value.message;
    if (!message || !include(message)) { continue; }
    events.set(event.id || message.id, {
      messageId: message.id || event.id,
      actorId: message.actorId || event.actorId,
      seconds: event.createdAt?.seconds ?? message.createdAt?.seconds ?? 0n,
      nanos: event.createdAt?.nanos ?? message.createdAt?.nanos ?? 0,
    });
  }
}

function compareHistory(a: HistoryRecord, b: HistoryRecord): number {
  if (a.seconds < b.seconds) { return -1; }
  if (a.seconds > b.seconds) { return 1; }
  return a.nanos - b.nanos;
}

function historyEntry({ messageId, actorId }: HistoryRecord, users: Map<string, User>): ThreadEntry {
  const user = users.get(actorId);
  if (!user?.login) { throw new IncompleteHistory(); }
  return {
    id: messageId,
    fromBot: Boolean(user.bot),
    sender: { login: user.login, displayName: user.displayName },
  };
}

const isTopLevelMessage = (message: ChattoMessage): boolean => !message.threadRootEventId && !message.echoOfEventId;

export const hasCode = (error: unknown, ...codes: Code[]): boolean => error instanceof ConnectError && codes.includes(error.code);

export function describeError(error: unknown): string {
  if (hasCode(error, Code.Unauthenticated)) { return "Chatto rejected the bot's key"; }
  if (error instanceof ConnectError) { return error.rawMessage; }
  return error instanceof Error ? error.message : String(error);
}

export class ChattoServer implements NotificationSource {
  readonly #api: Api;

  constructor(account: Account, api?: Api) {
    this.#api = api ?? createApi(account);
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

  async #readThreadHistory(
    source: MessageSource,
    events: Map<string, HistoryRecord>,
    users: Map<string, User>,
  ): Promise<boolean> {
    const thread = this.#api.service(ThreadService);
    let before: string | undefined;
    for (;;) {
      const { page } = await thread.getThreadEvents({
        roomId: source.roomId,
        threadRootEventId: source.threadRootId ?? source.messageId,
        limit: PAGE_SIZE,
        ...(before ? { cursor: { case: "before" as const, value: before } } : {}),
      });
      if (!page) { return false; }
      collectHistoryPage(page, events, users, () => true);
      if (!page.hasOlder || !page.startCursor || page.startCursor === before) { return true; }
      before = page.startCursor;
    }
  }

  async #readRoomHistory(
    source: MessageSource,
    events: Map<string, HistoryRecord>,
    users: Map<string, User>,
  ): Promise<boolean> {
    const { page } = await this.#api.service(RoomService).getRoomEventsAround({
      roomId: source.roomId, eventId: source.messageId, limit: PAGE_SIZE,
    });
    if (!page) { return false; }
    collectHistoryPage(page, events, users, isTopLevelMessage);
    return true;
  }

  async threadHistory(source: MessageSource): Promise<ThreadHistory> {
    try {
      const events = new Map<string, HistoryRecord>();
      const users = new Map<string, User>();
      const found = source.threadRootId
        ? await this.#readThreadHistory(source, events, users)
        : await this.#readRoomHistory(source, events, users);
      if (!found) { return { status: "missing" }; }
      if (![...events.values()].some(({ messageId }) => messageId === source.messageId)) { return { status: "missing" }; }
      const messages = [...events.values()].sort(compareHistory).map(entry => historyEntry(entry, users));
      return { status: "found", messages };
    } catch (error) {
      if (error instanceof IncompleteHistory) { return { status: "missing" }; }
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

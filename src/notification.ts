import type { NotificationOccurrence } from "@chatto/client/types";
import type { InboxMessage } from "@ranalubis/pi-inbox/contract";

export const SOURCE = "chatto";

type Kind = "dm" | "mention" | "reply" | "thread";

const KINDS: Partial<Record<string, Kind>> = {
  directMessageReceived: "dm",
  directMentionReceived: "mention",
  replyReceived: "reply",
  followedThreadActivity: "thread",
};

const TITLES: Record<Kind, (name: string, room: string) => string> = {
  dm: name => `Direct message from ${name}`,
  mention: (name, room) => `${name} mentioned you in ${room}`,
  reply: (name, room) => `${name} replied to you in ${room}`,
  thread: (name, room) => `${name} wrote in a thread you follow in ${room}`,
};

const UNREADABLE = "The bot is not allowed to read this message. Open the link to see it.";
const NO_TEXT = "(This message has no text. It may have an attachment.)";

export interface MessageSource {
  notificationId: string;
  kind: Kind;
  roomId: string;
  roomName: string;
  messageId: string;
  threadRootId?: string;
  sender?: { login: string; displayName: string };
  occurredAt: Date;
}

/** Undefined for notifications that are not a person writing to the bot. */
export function messageSource({ id, actor, signal, createdAt }: NotificationOccurrence): MessageSource | undefined {
  const kind = KINDS[signal?.kind.case ?? ""];
  const value = signal?.kind.value;
  const message = value && "message" in value ? value.message : undefined;
  if (!kind || !message?.room || !message.eventId || actor?.bot) { return undefined; }
  return {
    notificationId: id,
    kind,
    roomId: message.room.id,
    roomName: message.room.name,
    messageId: message.eventId,
    ...(message.threadRootEventId ? { threadRootId: message.threadRootEventId } : {}),
    ...(actor ? { sender: { login: actor.login, displayName: actor.displayName } } : {}),
    occurredAt: createdAt?.toDate() ?? new Date(),
  };
}

function messageUrl(serverUrl: string, { roomId, threadRootId, messageId }: MessageSource): string {
  const path = [roomId, ...(threadRootId ? [threadRootId] : []), "m", messageId].map(encodeURIComponent).join("/");
  return `${serverUrl}/chat/-/${path}`;
}

function senderText(sender: MessageSource["sender"]): string {
  if (!sender) { return "Unknown sender"; }
  return sender.displayName ? `${sender.displayName} (@${sender.login})` : `@${sender.login}`;
}

export interface MessageContent {
  /** Undefined when the bot is not allowed to read the message. */
  body: string | undefined;
  serverUrl: string;
}

export function inboxMessage(source: MessageSource, { body, serverUrl }: MessageContent): InboxMessage {
  const name = source.sender ? source.sender.displayName || `@${source.sender.login}` : "Someone";
  return {
    source: SOURCE,
    kind: source.kind,
    id: source.notificationId,
    title: TITLES[source.kind](name, source.roomName ? `#${source.roomName}` : "a room"),
    body: body === undefined ? UNREADABLE : body.trim() ? body : NO_TEXT,
    sender: senderText(source.sender),
    occurredAt: source.occurredAt.toISOString(),
    url: messageUrl(serverUrl, source),
    ref: {
      room_id: source.roomId,
      thread_root_message_id: source.threadRootId ?? source.messageId,
      in_reply_to_message_id: source.messageId,
    },
  };
}

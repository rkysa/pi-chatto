import type { NotificationOccurrence } from "@chatto/client/types";
import type { InboxMessage } from "@ranalubis/pi-inbox/contract";
import { describeFile, type FileInfo } from "./file-info.ts";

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
const NO_TEXT = "(This message has no text.)";
export const SKILL_NOTE = "Note from pi-chatto: read the `chatto` skill before you answer.";

export interface MessageSource {
  notificationId: string;
  kind: Kind;
  roomId: string;
  roomName: string;
  messageId: string;
  threadRootId?: string;
  sender?: { login: string; displayName: string };
  fromBot: boolean;
  occurredAt: Date;
}

/** Undefined for notifications that do not carry a supported message. */
export function messageSource({ id, actor, signal, createdAt }: NotificationOccurrence): MessageSource | undefined {
  const kind = KINDS[signal?.kind.case ?? ""];
  const value = signal?.kind.value;
  const message = value && "message" in value ? value.message : undefined;
  if (!kind || !message?.room || !message.eventId) { return undefined; }
  return {
    notificationId: id,
    kind,
    roomId: message.room.id,
    roomName: message.room.name,
    messageId: message.eventId,
    ...(message.threadRootEventId ? { threadRootId: message.threadRootEventId } : {}),
    ...(actor ? { sender: { login: actor.login, displayName: actor.displayName } } : {}),
    fromBot: Boolean(actor?.bot),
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
  files: readonly FileInfo[];
  serverUrl: string;
  note?: string;
}

function bodyText({ body, files }: MessageContent): string {
  if (body === undefined) { return UNREADABLE; }
  const list = files.length > 0 ? ["Attached files:", ...files.map(file => `- ${describeFile(file)}`)].join("\n") : "";
  return [body.trim() ? body : "", list].filter(Boolean).join("\n\n") || NO_TEXT;
}

export function inboxMessage(source: MessageSource, content: MessageContent): InboxMessage {
  const name = source.sender ? source.sender.displayName || `@${source.sender.login}` : "Someone";
  return {
    source: SOURCE,
    kind: source.kind,
    id: source.notificationId,
    title: TITLES[source.kind](name, source.roomName ? `#${source.roomName}` : "a room"),
    body: [bodyText(content), content.note, SKILL_NOTE].filter(Boolean).join("\n\n"),
    sender: senderText(source.sender),
    occurredAt: source.occurredAt.toISOString(),
    url: messageUrl(content.serverUrl, source),
    ref: {
      room_id: source.roomId,
      thread_root_message_id: source.threadRootId ?? source.messageId,
      in_reply_to_message_id: source.messageId,
    },
  };
}

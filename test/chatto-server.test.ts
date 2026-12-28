import assert from "node:assert/strict";
import { test } from "node:test";
import type { Api } from "@chatto/client";
import { Code, ConnectError } from "@connectrpc/connect";
import type { Account } from "../src/account.ts";
import { ChattoServer } from "../src/chatto-server.ts";
import type { MessageSource } from "../src/notification.ts";

const account: Account = { serverUrl: "https://chat.example.com", apiKey: "key" };

const source = (overrides: Partial<MessageSource> = {}): MessageSource => ({
  notificationId: "n1",
  kind: "mention",
  roomId: "R1",
  roomName: "general",
  messageId: "M-n1",
  sender: { login: "lake", displayName: "Lake" },
  fromBot: true,
  occurredAt: new Date("2026-12-28T10:00:00.000Z"),
  ...overrides,
});

const user = (login: string, bot = false) => ({
  login,
  displayName: login === "ana" ? "Ana" : login,
  bot: bot ? { ownerUserId: "U-olga" } : undefined,
});

function messageEvent(
  id: string,
  actorId: string,
  seconds: number,
  nanos = 0,
  extra: { message?: Record<string, unknown>; eventTime?: boolean } = {},
) {
  const createdAt = { seconds: BigInt(seconds), nanos };
  const message = { id, actorId, createdAt, threadRootEventId: "", echoOfEventId: "", ...extra.message };
  return {
    id,
    actorId,
    ...(extra.eventTime === false ? {} : { createdAt }),
    event: { case: "messagePosted", value: { message } },
  };
}

function page(
  events: unknown[],
  users: Record<string, unknown>,
  options: { hasOlder?: boolean; startCursor?: string } = {},
) {
  return {
    events,
    includes: { users },
    hasOlder: options.hasOlder ?? false,
    startCursor: options.startCursor ?? "",
  };
}

type Handler = (input: unknown) => Promise<unknown>;

function serverWith(thread?: Handler, room?: Handler) {
  const api = {
    service: () => ({
      getThreadEvents: thread,
      getRoomEventsAround: room,
    }),
  } as unknown as Api;
  return new ChattoServer(account, api);
}

test("thread history reads every older page and orders messages by time", async () => {
  const requests: unknown[] = [];
  let call = 0;
  const pages = [
    page([
      messageEvent("M-b1", "u2", 2),
      { id: "E-noise", actorId: "u1", createdAt: { seconds: 1n, nanos: 0 }, event: { case: "roomEvent", value: {} } },
    ], { u2: user("lake", true) }, { hasOlder: true, startCursor: "c1" }),
    page([
      { id: "E-empty", actorId: "u1", event: { case: "messagePosted", value: {} } },
      messageEvent("", "u1", 1, 0, { message: { id: "M-root", actorId: "", threadRootEventId: "M-root" }, eventTime: false }),
      messageEvent("M-n1", "u2", 2, 500),
    ], { u1: user("ana"), u2: user("lake", true) }, { hasOlder: true, startCursor: "c1" }),
  ];
  const server = serverWith(async input => {
    requests.push(input);
    return { page: pages[call++] };
  });

  const history = await server.threadHistory(source({ threadRootId: "M-root", messageId: "M-n1" }));

  assert.deepEqual(requests, [
    { roomId: "R1", threadRootEventId: "M-root", limit: 100 },
    { roomId: "R1", threadRootEventId: "M-root", limit: 100, cursor: { case: "before", value: "c1" } },
  ]);
  assert.deepEqual(history, {
    status: "found",
    messages: [
      { id: "M-root", fromBot: false, sender: { login: "ana", displayName: "Ana" } },
      { id: "M-b1", fromBot: true, sender: { login: "lake", displayName: "lake" } },
      { id: "M-n1", fromBot: true, sender: { login: "lake", displayName: "lake" } },
    ],
  });
});

test("room history keeps only top-level messages and ignores echoes", async () => {
  const requests: unknown[] = [];
  const events = [
    messageEvent("M-root", "u1", 1),
    messageEvent("M-echo", "u2", 2, 0, { message: { echoOfEventId: "M-root" } }),
    messageEvent("M-reply", "u2", 3, 0, { message: { threadRootEventId: "M-root" } }),
    messageEvent("M-n1", "u2", 4),
  ];
  const server = serverWith(undefined, async input => {
    requests.push(input);
    return { page: page(events, { u1: user("ana"), u2: user("lake", true) }) };
  });

  const history = await server.threadHistory(source({ messageId: "M-n1" }));

  assert.deepEqual(requests, [{ roomId: "R1", eventId: "M-n1", limit: 100 }]);
  assert.deepEqual(history, {
    status: "found",
    messages: [
      { id: "M-root", fromBot: false, sender: { login: "ana", displayName: "Ana" } },
      { id: "M-n1", fromBot: true, sender: { login: "lake", displayName: "lake" } },
    ],
  });
});

test("history is missing when Chatto returns no page or omits the target", async () => {
  const noThreadPage = serverWith(async () => ({ page: undefined }));
  assert.deepEqual(await noThreadPage.threadHistory(source({ threadRootId: "M-root" })), { status: "missing" });

  const noRoomPage = serverWith(undefined, async () => ({ page: undefined }));
  assert.deepEqual(await noRoomPage.threadHistory(source()), { status: "missing" });

  const targetMissing = serverWith(async () => ({ page: page([messageEvent("M-other", "u1", 1)], { u1: user("ana") }) }));
  assert.deepEqual(await targetMissing.threadHistory(source({ threadRootId: "M-root" })), { status: "missing" });
});

test("history is missing when a sender cannot be resolved", async () => {
  const server = serverWith(async () => ({ page: page([messageEvent("M-n1", "u-missing", 1)], { u1: user("ana") }) }));
  assert.deepEqual(await server.threadHistory(source({ threadRootId: "M-root" })), { status: "missing" });
});

test("history maps Chatto refusals to safe results and keeps temporary errors", async () => {
  const denied = serverWith(async () => { throw new ConnectError("denied", Code.PermissionDenied); });
  assert.deepEqual(await denied.threadHistory(source({ threadRootId: "M-root" })), { status: "forbidden" });

  const missing = serverWith(undefined, async () => { throw new ConnectError("gone", Code.NotFound); });
  assert.deepEqual(await missing.threadHistory(source()), { status: "missing" });

  const temporary = serverWith(async () => { throw new Error("fetch failed"); });
  await assert.rejects(() => temporary.threadHistory(source({ threadRootId: "M-root" })), /fetch failed/);
});

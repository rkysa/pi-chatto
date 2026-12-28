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

function serverWith(thread?: Handler, roomAround?: Handler, roomEvents?: Handler) {
  const api = {
    service: () => ({
      getThreadEvents: thread,
      getRoomEventsAround: roomAround,
      getRoomEvents: roomEvents,
    }),
  } as unknown as Api;
  return new ChattoServer(account, api);
}

test("thread history reads every older page and orders messages by time", async () => {
  const requests: unknown[] = [];
  let call = 0;
  const pages = [
    page([
      messageEvent("M-b1", "u2", 2, 0, { message: { body: "@chatto" } }),
      { id: "E-noise", actorId: "u1", createdAt: { seconds: 1n, nanos: 0 }, event: { case: "roomEvent", value: {} } },
    ], { u2: user("lake", true) }, { hasOlder: true, startCursor: "c1" }),
    page([
      { id: "E-empty", actorId: "u1", event: { case: "messagePosted", value: {} } },
      messageEvent("", "u1", 1, 0, { message: { id: "M-root", actorId: "", threadRootEventId: "M-root" }, eventTime: false }),
      messageEvent("M-n1", "u2", 2, 500, { message: { body: "Hi" } }),
    ], { u1: user("ana"), u2: user("lake", true) }, { hasOlder: false }),
  ];
  const server = serverWith(async input => {
    requests.push(input);
    return { page: pages[call++] };
  });

  const history = await server.threadHistory(source({ threadRootId: "M-root", messageId: "M-n1" }), "chatto");

  assert.deepEqual(requests, [
    { roomId: "R1", threadRootEventId: "M-root", limit: 100 },
    { roomId: "R1", threadRootEventId: "M-root", limit: 100, cursor: { case: "before", value: "c1" } },
  ]);
  assert.deepEqual(history, {
    status: "found",
    messages: [
      { id: "M-root", fromBot: false, sender: { login: "ana", displayName: "Ana" }, text: "" },
      { id: "M-b1", fromBot: true, sender: { login: "lake", displayName: "lake" }, text: "@chatto" },
      { id: "M-n1", fromBot: true, sender: { login: "lake", displayName: "lake" }, text: "Hi" },
    ],
  });
});

test("history is missing when an older page stalls without a new cursor", async () => {
  for (const stalled of [
    { hasOlder: true, startCursor: "" },
    { hasOlder: true, startCursor: "c1" },
  ]) {
    const pages = [
      page([messageEvent("M-n1", "u2", 2, 0, { message: { body: "@chatto" } })], { u2: user("lake", true) }, { hasOlder: true, startCursor: "c1" }),
      page([messageEvent("M-root", "u1", 1)], { u1: user("ana") }, stalled),
    ];
    let call = 0;
    const server = serverWith(async () => ({ page: pages[call++] }));
    assert.deepEqual(await server.threadHistory(source({ threadRootId: "M-root", messageId: "M-n1" }), "chatto"), { status: "missing" });
  }
});

test("an unknown author after the target does not drop the history", async () => {
  const events = [
    messageEvent("M-root", "u1", 1),
    messageEvent("M-n1", "u2", 2, 0, { message: { body: "@chatto" } }),
    messageEvent("M-after", "u-unknown", 3),
  ];
  const server = serverWith(async () => ({ page: page(events, { u1: user("ana"), u2: user("lake", true) }, { hasOlder: false }) }));

  const history = await server.threadHistory(source({ threadRootId: "M-root", messageId: "M-n1" }), "chatto");

  assert.deepEqual(history, {
    status: "found",
    messages: [
      { id: "M-root", fromBot: false, sender: { login: "ana", displayName: "Ana" }, text: "" },
      { id: "M-n1", fromBot: true, sender: { login: "lake", displayName: "lake" }, text: "@chatto" },
    ],
  });
});

test("room history keeps only top-level messages and ignores echoes", async () => {
  const requests: unknown[] = [];
  const events = [
    messageEvent("M-root", "u1", 1),
    messageEvent("M-echo", "u2", 2, 0, { message: { echoOfEventId: "M-root" } }),
    messageEvent("M-reply", "u2", 3, 0, { message: { threadRootEventId: "M-root" } }),
    messageEvent("M-n1", "u2", 4, 0, { message: { body: "@chatto" } }),
  ];
  const server = serverWith(undefined, async input => {
    requests.push(input);
    return { page: page(events, { u1: user("ana"), u2: user("lake", true) }) };
  });

  const history = await server.threadHistory(source({ messageId: "M-n1" }), "chatto");

  assert.deepEqual(requests, [{ roomId: "R1", eventId: "M-n1", limit: 100 }]);
  assert.deepEqual(history, {
    status: "found",
    messages: [
      { id: "M-root", fromBot: false, sender: { login: "ana", displayName: "Ana" }, text: "" },
      { id: "M-n1", fromBot: true, sender: { login: "lake", displayName: "lake" }, text: "@chatto" },
    ],
  });
});

test("top-level room history pages backwards until it finds a person", async () => {
  const requests: unknown[] = [];
  const aroundPage = page([
    messageEvent("M-b2", "u2", 2, 0, { message: { body: "@lake" } }),
    messageEvent("M-n1", "u3", 3, 0, { message: { body: "@lake" } }),
  ], { u2: user("chatto", true), u3: user("lake", true) }, { hasOlder: true, startCursor: "c1" });
  const olderPage = page([
    messageEvent("M-root", "u1", 1, 0, { message: { body: "hello" } }),
  ], { u1: user("ana") }, { hasOlder: true, startCursor: "c2" });
  const server = serverWith(
    undefined,
    async input => { requests.push({ kind: "around", input }); return { page: aroundPage }; },
    async input => { requests.push({ kind: "older", input }); return { page: olderPage }; },
  );

  const history = await server.threadHistory(source({ messageId: "M-n1" }), "lake");

  assert.deepEqual(requests, [
    { kind: "around", input: { roomId: "R1", eventId: "M-n1", limit: 100 } },
    { kind: "older", input: { roomId: "R1", limit: 100, cursor: { case: "before", value: "c1" } } },
  ]);
  assert.deepEqual(history, {
    status: "found",
    messages: [
      { id: "M-root", fromBot: false, sender: { login: "ana", displayName: "Ana" }, text: "hello" },
      { id: "M-b2", fromBot: true, sender: { login: "chatto", displayName: "chatto" }, text: "@lake" },
      { id: "M-n1", fromBot: true, sender: { login: "lake", displayName: "lake" }, text: "@lake" },
    ],
  });
});

test("top-level room history stops once more than twenty bot messages are counted", async () => {
  const requests: { kind: string; input: unknown }[] = [];
  const chronological = Array.from({ length: 21 }, (_, index) => messageEvent(
    index === 20 ? "M-n1" : `M-b${index + 1}`,
    index % 2 === 0 ? "u2" : "u3",
    index + 1,
    0,
    { message: { body: "@lake" } },
  ));
  const users = { u2: user("chatto", true), u3: user("lake", true) };
  const aroundPage = page(chronological.slice(11), users, { hasOlder: true, startCursor: "c1" });
  const olderPage = page(chronological.slice(0, 11), users, { hasOlder: true, startCursor: "c2" });
  const server = serverWith(
    undefined,
    async input => { requests.push({ kind: "around", input }); return { page: aroundPage }; },
    async input => { requests.push({ kind: "older", input }); return { page: olderPage }; },
  );

  const history = await server.threadHistory(source({ messageId: "M-n1" }), "lake");

  assert.deepEqual(requests.map(({ kind }) => kind), ["around", "older"]);
  assert.equal(history.status, "found");
  if (history.status === "found") { assert.equal(history.messages.length, 21); }
});

test("top-level room history is missing when older pages stall without a new cursor", async () => {
  for (const stalled of [
    { hasOlder: true, startCursor: "" },
    { hasOlder: true, startCursor: "c1" },
  ]) {
    const aroundPage = page([
      messageEvent("M-n1", "u3", 2, 0, { message: { body: "@lake" } }),
    ], { u3: user("lake", true) }, { hasOlder: true, startCursor: "c1" });
    const olderPage = page([
      messageEvent("M-b1", "u2", 1, 0, { message: { body: "@lake" } }),
    ], { u2: user("chatto", true) }, stalled);
    const server = serverWith(
      undefined,
      async () => ({ page: aroundPage }),
      async () => ({ page: olderPage }),
    );
    assert.deepEqual(await server.threadHistory(source({ messageId: "M-n1" }), "lake"), { status: "missing" });
  }
});

test("history is missing when Chatto returns no page or omits the target", async () => {
  const noThreadPage = serverWith(async () => ({ page: undefined }));
  assert.deepEqual(await noThreadPage.threadHistory(source({ threadRootId: "M-root" }), "chatto"), { status: "missing" });

  const noRoomPage = serverWith(undefined, async () => ({ page: undefined }));
  assert.deepEqual(await noRoomPage.threadHistory(source(), "chatto"), { status: "missing" });

  const targetMissing = serverWith(async () => ({ page: page([messageEvent("M-other", "u1", 1)], { u1: user("ana") }) }));
  assert.deepEqual(await targetMissing.threadHistory(source({ threadRootId: "M-root" }), "chatto"), { status: "missing" });
});

test("history is missing when a sender cannot be resolved", async () => {
  const server = serverWith(async () => ({ page: page([messageEvent("M-n1", "u-missing", 1)], { u1: user("ana") }) }));
  assert.deepEqual(await server.threadHistory(source({ threadRootId: "M-root" }), "chatto"), { status: "missing" });
});

test("history maps Chatto refusals to safe results and keeps temporary errors", async () => {
  const denied = serverWith(async () => { throw new ConnectError("denied", Code.PermissionDenied); });
  assert.deepEqual(await denied.threadHistory(source({ threadRootId: "M-root" }), "chatto"), { status: "forbidden" });

  const missing = serverWith(undefined, async () => { throw new ConnectError("gone", Code.NotFound); });
  assert.deepEqual(await missing.threadHistory(source(), "chatto"), { status: "missing" });

  const temporary = serverWith(async () => { throw new Error("fetch failed"); });
  await assert.rejects(() => temporary.threadHistory(source({ threadRootId: "M-root" }), "chatto"), /fetch failed/);
});

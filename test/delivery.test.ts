import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import type { NotificationOccurrence } from "@chatto/client/types";
import type { InboxMessage, PushResult } from "@ranalubis/pi-inbox/contract";
import type { ThreadHistory, MessageText, NotificationSource } from "../src/chatto-server.ts";
import { BOT_MESSAGE_LIMIT, type ThreadEntry } from "../src/bot-limit.ts";
import { Delivery, RETRY_MS } from "../src/delivery.ts";
import { occurrence } from "./helpers.ts";

const settle = async () => { for (let i = 0; i < 20; i++) { await Promise.resolve(); } };
const person = (login: string) => ({ login, displayName: login });
const human = (id: string, login = "ana"): ThreadEntry => ({ id, fromBot: false, sender: person(login), text: "" });
const bot = (id: string, login = "lake", text = login === "chatto" ? "@lake" : "@chatto"): ThreadEntry => ({ id, fromBot: true, sender: person(login), text });
const botSender = (login = "lake") => ({ login, displayName: login, bot: true });

interface SetupOptions {
  viewer?: { login: string; displayName: string };
  historyBox?: { history: ThreadHistory };
  timers?: boolean;
}

function setup(t: TestContext, unread: NotificationOccurrence[], options: SetupOptions = {}) {
  if (options.timers !== false) { t.mock.timers.enable({ apis: ["setTimeout"] }); }
  const pushed: InboxMessage[] = [], problems: (string | undefined)[] = [], bodyReads: string[] = [], historyReads: string[] = [];
  let history = { status: "found", messages: [] } as ThreadHistory;
  const state = {
    unread, answer: { status: "accepted" } as PushResult, lists: 0,
    viewer: options.viewer ?? { login: "chatto", displayName: "Chatto" },
    get history() { return options.historyBox?.history ?? history; },
    set history(value: ThreadHistory) { if (options.historyBox) { options.historyBox.history = value; } else { history = value; } },
    historyError: undefined as Error | undefined,
    list: async () => { state.lists++; return state.unread; },
    text: async (): Promise<MessageText> => ({ status: "found", body: "Hello", files: [] }),
  };
  const server: NotificationSource = {
    unread: () => state.list(),
    messageText: source => { bodyReads.push(source.messageId); return state.text(); },
    threadHistory: async (source, botLogin) => {
      assert.ok(botLogin);
      historyReads.push(source.messageId);
      if (state.historyError) { throw state.historyError; }
      return state.history;
    },
    bot: () => Promise.resolve(state.viewer),
  };
  const delivery = new Delivery({
    server, serverUrl: "https://chat.example.com",
    push: message => { if (state.answer.status === "accepted") { pushed.push(message); } return state.answer; },
    problem: text => problems.push(text),
  });
  return { delivery, state, pushed, problems, bodyReads, historyReads, ids: () => pushed.map(({ id }) => id), tick: (ms: number) => t.mock.timers.tick(ms) };
}

const mentionEntries = (count: number, root: ThreadEntry = human("M-root"), targetId = "M-n1"): ThreadEntry[] => {
  const entries = [root];
  for (let index = 1; index <= count; index++) {
    const login = index % 2 === 1 ? "chatto" : "lake";
    const recipient = login === "chatto" ? "lake" : "chatto";
    entries.push(bot(index === count ? targetId : `M-b${index}`, login, `@${recipient}`));
  }
  return entries;
};

const pausedThread = (): ThreadEntry[] => [
  human("M-root", "ana"), bot("M-early", "chatto", "@lake"), human("M-answer", "bob"), ...mentionEntries(BOT_MESSAGE_LIMIT).slice(1),
];

test("unread notifications are delivered oldest first and only once", async t => {
  const { delivery, ids, bodyReads, state } = setup(t, [occurrence("n2", { minute: 2 }), occurrence("n1", { minute: 1 })]);
  delivery.request();
  await settle();
  assert.deepEqual(ids(), ["n1", "n2"]);
  state.unread = [occurrence("n3", { minute: 3 }), ...state.unread];
  delivery.request();
  await settle();
  assert.deepEqual(ids(), ["n1", "n2", "n3"]);
  assert.equal(bodyReads.length, 3);
});

test("requests during a run lead to exactly one more run", async t => {
  const { delivery, state } = setup(t, []);
  delivery.request();
  delivery.request();
  delivery.request();
  await settle();
  assert.equal(state.lists, 2);
});

test("a deleted message is skipped, an unreadable one is still delivered", async t => {
  const { delivery, state, pushed } = setup(t, [occurrence("n1")]);
  state.text = async () => ({ status: "missing" });
  delivery.request();
  await settle();
  assert.equal(pushed.length, 0);
  state.unread = [occurrence("n2")];
  state.text = async () => ({ status: "forbidden" });
  delivery.request();
  await settle();
  assert.match(pushed[0]!.body, /not allowed to read/);
});

test("a server error is reported, retried and cleared", async t => {
  const { delivery, state, ids, problems, tick } = setup(t, [occurrence("n1")]);
  const list = state.list;
  state.list = async () => { throw new Error("fetch failed"); };
  delivery.request();
  await settle();
  assert.match(problems.at(-1) ?? "", /fetch failed/);
  state.list = list;
  tick(RETRY_MS);
  await settle();
  assert.deepEqual(ids(), ["n1"]);
  assert.equal(problems.at(-1), undefined);
});

test("a message the inbox could not store is tried again later", async t => {
  const { delivery, state, ids, tick } = setup(t, [occurrence("n1")]);
  state.answer = { status: "failed", reason: "disk full" };
  delivery.request();
  await settle();
  state.answer = { status: "accepted" };
  tick(RETRY_MS);
  await settle();
  assert.deepEqual(ids(), ["n1"]);
});

test("one refused message does not hold up the others, a closed inbox stops the run", async t => {
  const { delivery, state, bodyReads, tick } = setup(t, [occurrence("n2", { minute: 2 }), occurrence("n1", { minute: 1 })]);
  state.answer = { status: "invalid", reason: "too long" };
  delivery.request();
  await settle();
  assert.deepEqual(bodyReads, ["M-n1", "M-n2"]);
  state.unread = [occurrence("n4", { minute: 4 }), occurrence("n3", { minute: 3 })];
  state.answer = { status: "closed" };
  delivery.request();
  await settle();
  assert.deepEqual(bodyReads, ["M-n1", "M-n2", "M-n3"]);
  tick(RETRY_MS);
  await settle();
  assert.equal(bodyReads.length, 3);
});

test("nothing is delivered after it was stopped, even from a request already on its way", async t => {
  const { delivery, state, ids, tick } = setup(t, [occurrence("n1")]);
  const answer = Promise.withResolvers<NotificationOccurrence[]>();
  state.list = () => answer.promise;
  delivery.request();
  delivery.stop();
  answer.resolve([occurrence("n1")]);
  await settle();
  delivery.request();
  tick(RETRY_MS);
  await settle();
  assert.deepEqual(ids(), []);
});

test("a message's files are mentioned in the inbox", async t => {
  const { delivery, state, pushed } = setup(t, [occurrence("n1")]);
  state.text = async () => ({ status: "found", body: "", files: [{ filename: "login.png", contentType: "image/png" }] });
  delivery.request();
  await settle();
  assert.match(pushed[0]?.body ?? "", /login\.png/);
});

test("a bot's direct mention is delivered while it is under the limit", async t => {
  const { delivery, state, pushed, ids } = setup(t, [occurrence("n1", { sender: botSender(), threadRoot: "M-root" })]);
  state.history = { status: "found", messages: [human("M-root"), bot("M-n1")] };
  state.text = async () => ({ status: "found", body: "Hello bot", files: [] });
  delivery.request();
  await settle();
  assert.deepEqual(ids(), ["n1"]);
  assert.doesNotMatch(pushed[0]!.body, /has reached the limit/i);
});

test("a top-level bot mention is delivered while the room run is under the limit", async t => {
  const { delivery, state, pushed } = setup(t, [occurrence("n1", { sender: botSender() })]);
  state.history = { status: "found", messages: [human("M-root"), bot("M-n1")] };
  delivery.request();
  await settle();
  assert.deepEqual(pushed.map(({ id }) => id), ["n1"]);
});

test("a bot message that mentions no bot is not delivered", async t => {
  const { delivery, state, pushed, bodyReads } = setup(t, [occurrence("n1", { sender: botSender(), threadRoot: "M-root" })]);
  state.history = { status: "found", messages: [human("M-root"), bot("M-n1", "lake", "status update")] };
  delivery.request();
  await settle();
  assert.deepEqual(pushed, []);
  assert.deepEqual(bodyReads, []);
});

test("a top-level bot mention is dropped when the room history cannot be counted", async t => {
  const { delivery, state, pushed, bodyReads } = setup(t, [occurrence("n1", { sender: botSender() })]);
  state.history = { status: "forbidden" };
  delivery.request();
  await settle();
  assert.deepEqual(pushed, []);
  assert.deepEqual(bodyReads, []);
});

test("other bot notifications are dropped below the limit, but a person still gets through", async t => {
  const { delivery, state, pushed, bodyReads, historyReads } = setup(t, [
    occurrence("n1", { minute: 1, sender: botSender(), signal: "directMessageReceived", room: { id: "D1", name: "" } }),
    occurrence("n2", { minute: 2, sender: botSender(), signal: "replyReceived", threadRoot: "M-root" }),
    occurrence("n3", { minute: 3, sender: botSender(), signal: "followedThreadActivity", threadRoot: "M-root" }),
  ]);
  state.history = { status: "found", messages: [human("M-root"), bot("M-n2", "lake"), bot("M-n3", "lake")] };
  delivery.request();
  await settle();
  assert.deepEqual(pushed, []);
  assert.deepEqual(bodyReads, []);
  assert.equal(historyReads.includes("M-n1"), false);
  state.unread = [occurrence("n4", { minute: 4 })];
  delivery.request();
  await settle();
  assert.deepEqual(pushed.map(({ id }) => id), ["n4"]);
});

test("the twentieth bot message is delivered with a pause note that names the first person in a thread", async t => {
  const { delivery, state, pushed } = setup(t, [occurrence("n1", { sender: botSender(), threadRoot: "M-root" })]);
  state.history = { status: "found", messages: pausedThread() };
  state.text = async () => ({ status: "found", body: "Still working", files: [] });
  delivery.request();
  await settle();
  assert.equal(pushed.length, 1);
  assert.match(pushed[0]!.body, /Still working/);
  assert.match(pushed[0]!.body, /has reached the limit/i);
  assert.match(pushed[0]!.body, /@ana/);
  assert.doesNotMatch(pushed[0]!.body, /@bob/);
  assert.match(pushed[0]!.body, /Do not reply/i);
});

test("a top-level pause note names the closest person before the run", async t => {
  const { delivery, state, pushed } = setup(t, [occurrence("n1", { sender: botSender() })]);
  state.history = { status: "found", messages: pausedThread() };
  delivery.request();
  await settle();
  assert.equal(pushed.length, 1);
  assert.match(pushed[0]!.body, /has reached the limit/i);
  assert.match(pushed[0]!.body, /@bob/);
  assert.doesNotMatch(pushed[0]!.body, /@ana/);
});

test("bot messages whose count is above the limit are dropped", async t => {
  const entries = mentionEntries(BOT_MESSAGE_LIMIT + 1);
  const { delivery, state, pushed, bodyReads } = setup(t, [occurrence("n1", { sender: botSender("chatto"), threadRoot: "M-root" })]);
  state.history = { status: "found", messages: entries };
  delivery.request();
  await settle();
  assert.deepEqual(pushed, []);
  assert.deepEqual(bodyReads, []);
});

test("a person replying resets the limit, and late messages count only up to themselves", async t => {
  const { delivery, state, pushed } = setup(t, [
    occurrence("n1", { minute: 1, sender: botSender(), threadRoot: "M-root" }),
    occurrence("n2", { minute: 2, sender: botSender(), signal: "followedThreadActivity", threadRoot: "M-root" }),
  ]);
  state.history = {
    status: "found",
    messages: [human("M-root"), bot("M-b1"), bot("M-b2"), bot("M-b3"), human("M-human", "bob"), bot("M-n1"), bot("M-b4"), bot("M-b5")],
  };
  delivery.request();
  await settle();
  assert.deepEqual(pushed.map(({ id }) => id), ["n1"]);
  assert.doesNotMatch(pushed[0]!.body, /has reached the limit/i);
});

test("an unreadable thread history drops a bot message safely, without blocking a person", async t => {
  const { delivery, state, pushed, bodyReads } = setup(t, [occurrence("n1", { minute: 1, sender: botSender(), threadRoot: "M-root" })]);
  state.history = { status: "forbidden" };
  delivery.request();
  await settle();
  assert.deepEqual(pushed, []);
  assert.deepEqual(bodyReads, []);
  state.unread = [occurrence("n2", { minute: 2 })];
  delivery.request();
  await settle();
  assert.deepEqual(pushed.map(({ id }) => id), ["n2"]);
});

test("a temporary thread history error is retried instead of losing the message", async t => {
  const { delivery, state, pushed, problems, tick, bodyReads } = setup(t, [occurrence("n1", { sender: botSender(), threadRoot: "M-root" })]);
  state.history = { status: "found", messages: [human("M-root"), bot("M-n1")] };
  state.historyError = new Error("fetch failed");
  delivery.request();
  await settle();
  assert.deepEqual(pushed, []);
  assert.deepEqual(bodyReads, []);
  assert.deepEqual(problems, ["fetch failed"]);
  state.historyError = undefined;
  tick(RETRY_MS);
  await settle();
  assert.deepEqual(pushed.map(({ id }) => id), ["n1"]);
});

test("two bots alternate to the limit, stop, resume after a person, and reach the limit again", async t => {
  const historyBox: { history: ThreadHistory } = { history: { status: "found", messages: [human("M-root", "ana")] } };
  const deliver = {
    lake: setup(t, [], { viewer: { login: "lake", displayName: "Lake" }, historyBox }),
    chatto: setup(t, [], { viewer: { login: "chatto", displayName: "Chatto" }, historyBox, timers: false }),
  } as const;
  let minute = 0;
  const send = async (sender: "lake" | "chatto", recipient: "lake" | "chatto") => {
    minute++;
    const id = `M-n${minute}`;
    const entries = historyBox.history.status === "found" ? historyBox.history.messages : [];
    historyBox.history = { status: "found", messages: [...entries, bot(id, sender, `@${recipient}`)] };
    const occurrenceId = `n${minute}`;
    deliver[recipient].state.unread = [occurrence(occurrenceId, { minute, sender: botSender(sender) })];
    deliver[recipient].delivery.request();
    await settle();
  };

  for (let index = 1; index <= BOT_MESSAGE_LIMIT; index++) {
    const sender = index % 2 === 1 ? "chatto" : "lake";
    await send(sender, sender === "chatto" ? "lake" : "chatto");
  }

  assert.equal(deliver.lake.pushed.length + deliver.chatto.pushed.length, BOT_MESSAGE_LIMIT);
  const note = deliver.chatto.pushed.at(-1);
  assert.ok(note);
  assert.match(note.body, /has reached the limit/i);
  assert.match(note.body, /@ana/);
  assert.ok(deliver.lake.pushed.every(({ body }) => !/has reached the limit/i.test(body)));

  const pushedBeforeSilence = deliver.lake.pushed.length + deliver.chatto.pushed.length;
  await send("lake", "chatto");
  await send("chatto", "lake");
  assert.equal(deliver.lake.pushed.length + deliver.chatto.pushed.length, pushedBeforeSilence);

  const beforeResume = historyBox.history;
  assert.equal(beforeResume.status, "found");
  if (beforeResume.status === "found") {
    historyBox.history = { status: "found", messages: [...beforeResume.messages, human("M-human", "bob")] };
  }
  await send("chatto", "lake");
  assert.equal(deliver.lake.pushed.length + deliver.chatto.pushed.length, pushedBeforeSilence + 1);
  assert.doesNotMatch(deliver.lake.pushed.at(-1)!.body, /has reached the limit/i);

  for (let index = 1; index < BOT_MESSAGE_LIMIT; index++) {
    const sender = index % 2 === 1 ? "lake" : "chatto";
    await send(sender, sender === "chatto" ? "lake" : "chatto");
  }
  assert.equal(deliver.lake.pushed.length + deliver.chatto.pushed.length, pushedBeforeSilence + BOT_MESSAGE_LIMIT);
  const secondNote = deliver.chatto.pushed.at(-1);
  assert.ok(secondNote);
  assert.match(secondNote.body, /has reached the limit/i);
  assert.match(secondNote.body, /@bob/);
});

import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import type { NotificationOccurrence } from "@chatto/client/types";
import type { InboxMessage, PushResult } from "@ranalubis/pi-inbox/contract";
import type { MessageText, NotificationSource } from "../src/chatto-server.ts";
import { Delivery, RETRY_MS } from "../src/delivery.ts";
import { occurrence } from "./helpers.ts";

const settle = async () => { for (let i = 0; i < 20; i++) { await Promise.resolve(); } };

function setup(t: TestContext, unread: NotificationOccurrence[]) {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const pushed: InboxMessage[] = [], problems: (string | undefined)[] = [], bodyReads: string[] = [];
  const state = {
    unread, answer: { status: "accepted" } as PushResult, lists: 0,
    list: async () => { state.lists++; return state.unread; },
    text: async (): Promise<MessageText> => ({ status: "found", body: "Hello", files: [] }),
  };
  const server: NotificationSource = {
    unread: () => state.list(),
    messageText: source => { bodyReads.push(source.messageId); return state.text(); },
  };
  const delivery = new Delivery({
    server, serverUrl: "https://chat.example.com",
    push: message => { if (state.answer.status === "accepted") { pushed.push(message); } return state.answer; },
    problem: text => problems.push(text),
  });
  return { delivery, state, pushed, problems, bodyReads, ids: () => pushed.map(({ id }) => id), tick: (ms: number) => t.mock.timers.tick(ms) };
}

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

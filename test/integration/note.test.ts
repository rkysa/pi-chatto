import assert from "node:assert/strict";
import { test } from "node:test";
import { fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai";
import type { ReadyEvent } from "@ranalubis/pi-inbox/contract";
import { BOT_MESSAGE_LIMIT, pauseNote, type ThreadEntry } from "../../src/bot-limit.ts";
import type { NotificationSource } from "../../src/chatto-server.ts";
import { Delivery } from "../../src/delivery.ts";
import { InboxLink } from "../../src/inbox-link.ts";
import { occurrence, until } from "../helpers.ts";
import { assertNoteOutsideMessage, gitProject, inboxReadResult, startPi } from "./harness.ts";

const ana = { login: "a".repeat(64), displayName: "Ana" };
const lake = { login: "lake", displayName: "Lake" };

function serverAtTheLimit(): NotificationSource {
  const mentions = Array.from({ length: BOT_MESSAGE_LIMIT }, (_, index): ThreadEntry => ({
    id: index === BOT_MESSAGE_LIMIT - 1 ? "M-n1" : `M-b${index}`, fromBot: true, sender: lake, text: "@chatto",
  }));
  return {
    unread: async () => [occurrence("n1", { sender: { ...lake, bot: true }, threadRoot: "M-root" })],
    bot: async () => ({ login: "chatto", displayName: "Chatto" }),
    messageText: async () => ({ status: "found", body: "Please look again", files: [] }),
    threadHistory: async () => ({ status: "found", messages: [{ id: "M-root", fromBot: false, sender: ana, text: "" }, ...mentions] }),
  };
}

test("inbox_read shows the bot limit note above the untrusted message, in full", async t => {
  const { session, model, pi, errors } = await startPi(t, gitProject(t));
  const inbox = new InboxLink(pi.events);
  const problems: (string | undefined)[] = [];
  const delivery = new Delivery({
    server: serverAtTheLimit(), serverUrl: "https://chat.example.com",
    push: message => inbox.push(message), problem: text => problems.push(text),
  });
  t.after(() => delivery.stop());
  pi.events.on("inbox:ready", data => {
    inbox.ready(data as ReadyEvent);
    delivery.request();
  });
  model.setResponses([fauxAssistantMessage([fauxToolCall("inbox_read", { numbers: [1] })], { stopReason: "toolUse" }), fauxAssistantMessage("Done.")]);

  await session.prompt("/inbox release");
  await session.prompt("/inbox take");
  await until(() => inboxReadResult(session) !== undefined);

  assertNoteOutsideMessage(inboxReadResult(session) ?? "", { note: pauseNote(ana), body: "Please look again" });
  assert.deepEqual(problems, [undefined]);
  assert.deepEqual(errors, []);
});

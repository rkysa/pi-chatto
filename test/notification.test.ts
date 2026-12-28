import assert from "node:assert/strict";
import { test } from "node:test";
import { createJiti } from "jiti";
import type { FileInfo } from "../src/file-info.ts";
import { inboxMessage, messageSource, SKILL_NOTE } from "../src/notification.ts";
import { occurrence, type OccurrenceOptions } from "./helpers.ts";

const serverUrl = "https://chat.example.com";
let parseMessage: typeof import("@ranalubis/pi-inbox/contract").parseMessage;
try {
  ({ parseMessage } = await createJiti(import.meta.url, { moduleCache: false }).import<typeof import("@ranalubis/pi-inbox/contract")>("@ranalubis/pi-inbox/contract"));
} catch (error) {
  throw new Error("Could not load the pi-inbox contract for the notification tests", { cause: error });
}

function convert(options: OccurrenceOptions = {}, body: string | undefined = "Please check the build", files: FileInfo[] = []) {
  const item = occurrence("n1", options);
  const source = messageSource(item);
  assert.ok(source);
  return inboxMessage(source, { body, files, serverUrl });
}

test("a mention becomes a complete inbox message", () => {
  assert.deepEqual(convert(), {
    source: "chatto",
    kind: "mention",
    id: "n1",
    title: "Ana mentioned you in #general",
    body: `Please check the build\n\n${SKILL_NOTE}`,
    sender: "Ana (@ana)",
    occurredAt: "2026-12-28T10:00:00.000Z",
    url: "https://chat.example.com/chat/-/R1/m/M-n1",
    ref: { room_id: "R1", thread_root_message_id: "M-n1", in_reply_to_message_id: "M-n1" },
  });
});

test("each kind of notification has its own title", () => {
  const titles = (["directMessageReceived", "replyReceived", "followedThreadActivity"] as const).map(signal => {
    const { kind, title } = convert({ signal, ...(signal === "directMessageReceived" ? { room: { id: "D1", name: "" } } : {}) });
    return [kind, title];
  });
  assert.deepEqual(titles, [
    ["dm", "Direct message from Ana"],
    ["reply", "Ana replied to you in #general"],
    ["thread", "Ana wrote in a thread you follow in #general"],
  ]);
});

test("a message inside a thread is answered in that thread", () => {
  const { ref, url } = convert({ signal: "replyReceived", threadRoot: "M-root" });
  assert.deepEqual(ref, { room_id: "R1", thread_root_message_id: "M-root", in_reply_to_message_id: "M-n1" });
  assert.equal(url, "https://chat.example.com/chat/-/R1/M-root/m/M-n1");
});

test("the inbox accepts messages without text, name or readable content", () => {
  const unreadable = messageSource(occurrence("n1"));
  assert.ok(unreadable);
  const cases = [
    convert({}, ""),
    inboxMessage(unreadable, { body: undefined, files: [], serverUrl }),
    convert({ sender: null }),
    convert({ sender: { login: "ana", displayName: "" } }),
  ];
  for (const item of cases) { assert.equal(parseMessage(item).ok, true, JSON.stringify(item)); }
  assert.match(cases[0]!.body, /no text/);
  assert.match(cases[1]!.body, /not allowed to read/);
  assert.equal(cases[2]!.sender, "Unknown sender");
  assert.equal(cases[3]!.sender, "@ana");
});

test("notifications that are not written to the bot are left alone", () => {
  for (const signal of ["hereMentionReceived", "allMentionReceived", "roleMentionReceived"] as const) {
    assert.equal(messageSource(occurrence("n1", { signal })), undefined, signal);
  }
});

test("messages from other bots are marked so delivery can apply the limit", () => {
  const source = messageSource(occurrence("n1", { sender: { login: "lake", displayName: "Lake", bot: true } }));
  assert.equal(source?.fromBot, true);
  assert.equal(source?.sender?.login, "lake");
  assert.equal(messageSource(occurrence("n2"))?.fromBot, false);
});

test("every message ends with a pointer to the skill, after the sender's part", () => {
  assert.match(SKILL_NOTE, /pi-chatto.*`chatto` skill/);
  const source = messageSource(occurrence("n1"));
  assert.ok(source);
  for (const body of ["Please check the build", "", undefined]) {
    const item = inboxMessage(source, { body, files: [], serverUrl });
    assert.ok(item.body.endsWith(`\n\n${SKILL_NOTE}`), item.body);
  }
});

test("a pause note is added after the message text", () => {
  const source = messageSource(occurrence("n1"));
  assert.ok(source, "Expected a message source for the test notification");
  const item = inboxMessage(source, { body: "Here is the status", files: [], serverUrl, note: "The bot limit is reached" });
  assert.equal(item.body, `Here is the status\n\nThe bot limit is reached\n\n${SKILL_NOTE}`);
});

test("attached files are listed below the text, so the agent knows to open them", () => {
  const files = [{ filename: "login.png", contentType: "image/png", width: 800, height: 600 }, { filename: "log.txt", contentType: "text/plain" }];
  const list = "Attached files:\n- login.png (image/png, 800x600)\n- log.txt (text/plain)";
  assert.equal(convert({}, "See this", files).body, `See this\n\n${list}\n\n${SKILL_NOTE}`);
  assert.equal(convert({}, " ", files).body, `${list}\n\n${SKILL_NOTE}`);
});

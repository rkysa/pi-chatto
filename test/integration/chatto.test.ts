import assert from "node:assert/strict";
import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { createApi, passwordLogin } from "@chatto/client";
import { NotificationService, RoomService } from "@chatto/client/types";
import { fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai";
import { until } from "../helpers.ts";
import { gitProject, startPi } from "./harness.ts";

/** See the README for how to prepare a server for this test. */
const { CHATTO_URL: url = "", CHATTO_BOT_KEY: key = "", CHATTO_ROOM: roomId = "", CHATTO_LOGIN: login = "", CHATTO_PASSWORD: password = "" } = process.env;
const skip = url && key && roomId && login && password ? false : "needs a Chatto server";

test("without pi-inbox owning a project nothing is contacted, and /chatto explains why", async t => {
  const { session, notices, errors, status } = await startPi(t, gitProject(t));
  await session.prompt("/chatto");
  assert.match(notices.at(-1) ?? "", /No bot is set up/);
  await session.prompt("/inbox release");
  await session.prompt("/chatto setup");
  assert.match(notices.at(-1) ?? "", /does not own/);
  await session.prompt("/chatto whatever");
  assert.match(notices.at(-1) ?? "", /Use \/chatto/);
  assert.equal(status("chatto"), undefined);
  assert.deepEqual(errors, []);
});

test("a wrong key is refused and nothing is saved", { skip }, async t => {
  const project = gitProject(t);
  const { session, notices } = await startPi(t, { ...project, address: url, key: "cht_BK_wrong" });
  await session.prompt("/chatto setup");
  assert.match(notices.at(-1) ?? "", /rejected the bot's key/);
  assert.ok(!existsSync(join(project.agentDir, "chatto")));
});

test("a person's own key is refused", { skip }, async t => {
  const { token } = await passwordLogin(url, { login, password });
  const { session, notices } = await startPi(t, { ...gitProject(t), address: url, key: token });
  await session.prompt("/chatto setup");
  assert.match(notices.at(-1) ?? "", /not a bot/);
});

test("a mention wakes the agent, is marked read once read, and is answered in its thread", { skip }, async t => {
  const person = createApi({ serverUrl: url, apiKey: (await passwordLogin(url, { login, password })).token });
  const bot = createApi({ serverUrl: url, apiKey: key });
  const notifications = bot.service(NotificationService);
  for (const { id } of (await notifications.listNotificationOccurrences({})).occurrences) { await notifications.markNotificationRead({ notificationId: id }); }
  const unread = async () => (await notifications.listNotificationOccurrences({})).unreadCount;

  const project = gitProject(t);
  const pi = await startPi(t, { ...project, address: url, key });
  pi.model.setResponses([
    fauxAssistantMessage([fauxToolCall("inbox_read", { numbers: [1] })], { stopReason: "toolUse" }),
    ({ messages }) => {
      const text = JSON.stringify(messages.at(-1)).replaceAll("\\", "");
      const field = (name: string) => new RegExp(`"?${name}"?[:=] ?"?(\\w+)`).exec(text)?.[1];
      const reply = {
        room_id: field("room_id"), thread_root_message_id: field("thread_root_message_id"),
        in_reply_to_message_id: field("in_reply_to_message_id"), body: "Build 42 is green.",
      };
      const code = `const result = await tools.mcp__chatto_bot__post_message(${JSON.stringify(reply)}); text(JSON.stringify(result));`;
      return fauxAssistantMessage([fauxToolCall("codemode", { code })], { stopReason: "toolUse" });
    },
    fauxAssistantMessage("Done."),
  ]);
  await pi.session.prompt("/chatto setup");
  assert.match(pi.notices.at(-1) ?? "", /Connected as @/);
  assert.ok(!pi.notices.join().includes(key));
  await until(() => pi.status("chatto") === "chatto");

  const { viewerId } = await bot.ready();
  const botLogin = /Connected as @([\w.-]+)/.exec(pi.notices.at(-1) ?? "")?.[1];
  const sent = await person.createMessage({ roomId, threadRootId: "" }, `@${botLogin} please check build 42`);
  await until(() => JSON.stringify(pi.session.messages).includes("please check build 42"), 15_000);
  const seen = JSON.stringify(pi.session.messages);
  assert.ok(seen.includes(sent.id) && seen.includes(roomId), "the agent sees where to reply");
  for (let i = 0; i < 100 && await unread() > 0; i++) { await new Promise(resolve => setTimeout(resolve, 50)); }
  assert.equal(await unread(), 0);

  const thread = () => person.readThread({ roomId, threadRootId: sent.id });
  for (let i = 0; i < 100 && !JSON.stringify(await thread()).includes("Build 42 is green."); i++) { await new Promise(resolve => setTimeout(resolve, 100)); }
  const answer = JSON.stringify(await thread());
  assert.ok(answer.includes("Build 42 is green.") && answer.includes(viewerId), `${answer}\n${JSON.stringify(pi.session.messages.slice(-4))}`);

  await pi.quit();
  const dm = await person.service(RoomService).startDM({ participantIds: [viewerId] });
  await person.createMessage({ roomId: dm.room!.id, threadRootId: "" }, "sent while pi was closed");
  await until(() => true);
  await new Promise(resolve => setTimeout(resolve, 500));
  assert.equal(await unread(), 1);

  const again = await startPi(t, project);
  await until(() => again.status("inbox")?.includes("1") ?? false, 15_000);
  assert.equal(await unread(), 1, "waiting in the inbox does not count as read");
  assert.equal(readdirSync(join(project.agentDir, "chatto")).length, 1);
  assert.deepEqual([...pi.errors, ...again.errors], []);
});

import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { createApi, passwordLogin } from "@chatto/client";
import { ChattoFileServer } from "../../src/file-server.ts";
import { NotificationService, RoomService, ViewerService } from "@chatto/client/types";
import { fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai";
import { BOT_MESSAGE_LIMIT, pauseNote } from "../../src/bot-limit.ts";
import { until } from "../helpers.ts";
import { assertNoteOutsideMessage, gitProject, inboxReadResult, startPi } from "./harness.ts";

/** See the README for how to prepare a server for this test. */
const { CHATTO_URL: url = "", CHATTO_BOT_KEY: key = "", CHATTO_SECOND_BOT_KEY: secondKey = "", CHATTO_ROOM: roomId = "", CHATTO_LOGIN: login = "", CHATTO_PASSWORD: password = "" } = process.env;
const skip = url && key && roomId && login && password ? false : "needs a Chatto server";
const skipSecondBot = skip || !secondKey ? skip || "needs a second bot key" : false;

const PNG = readFileSync(new URL("fixture.png", import.meta.url));

async function markAllRead(api: ReturnType<typeof createApi>): Promise<void> {
  const notifications = api.service(NotificationService);
  for (const { id } of (await notifications.listNotificationOccurrences({})).occurrences) { await notifications.markNotificationRead({ notificationId: id }); }
}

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
  await markAllRead(bot);
  const notifications = bot.service(NotificationService);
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

test("a bot mention notifies another bot, and a read-interactions bot reads only its interactions", { skip: skipSecondBot }, async () => {
  const person = createApi({ serverUrl: url, apiKey: (await passwordLogin(url, { login, password })).token });
  const author = createApi({ serverUrl: url, apiKey: key });
  const recipient = createApi({ serverUrl: url, apiKey: secondKey });
  const profile = async (api: typeof author) => (await api.service(ViewerService).getViewer({})).user?.profile;
  const authorProfile = await profile(author);
  const recipientProfile = await profile(recipient);
  assert.ok(authorProfile?.bot && recipientProfile?.bot, "both keys must belong to bots");

  const stamp = `${Date.now()}-${Math.random()}`;
  const marker = `bot-mention-${stamp}`;
  const topMarker = `bot-top-mention-${stamp}`;
  const unrelatedMarker = `unrelated-${stamp}`;
  const unrelated = await person.createMessage({ roomId, threadRootId: "" }, unrelatedMarker);
  const root = await person.createMessage({ roomId, threadRootId: "" }, `bot thread ${stamp}`);
  const sent = await author.createMessage({ roomId, threadRootId: root.id }, `@${recipientProfile.login} ${marker}`);
  const topSent = await author.createMessage({ roomId, threadRootId: "" }, `@${recipientProfile.login} ${topMarker}`);

  const notifications = recipient.service(NotificationService);
  const waitForMention = async (eventId: string) => {
    const matching = async () => (await notifications.listNotificationOccurrences({ page: { limit: 100, offset: 0 } })).occurrences.find(occurrence =>
      occurrence.signal?.kind.case === "directMentionReceived" && occurrence.signal.kind.value.message?.eventId === eventId);
    let occurrence = await matching();
    for (let i = 0; i < 100 && !occurrence; i++) {
      await new Promise(resolve => setTimeout(resolve, 100));
      occurrence = await matching();
    }
    return occurrence;
  };
  for (const eventId of [sent.id, topSent.id]) {
    const occurrence = await waitForMention(eventId);
    assert.ok(occurrence, "Chatto should notify the mentioned bot about the other bot's message");
    assert.equal(occurrence.actor?.login, authorProfile.login);
    assert.ok(occurrence.actor?.bot, "the notification actor is a bot");
  }

  const message = await recipient.getMessage({ roomId, messageId: sent.id });
  assert.equal(message?.body, `@${recipientProfile.login} ${marker}`);
  const thread = await recipient.readThread({ roomId, threadRootId: root.id });
  assert.ok(JSON.stringify(thread).includes(marker), "the thread mention is visible to the read-interactions bot");
  const around = await recipient.service(RoomService).getRoomEventsAround({ roomId, eventId: topSent.id });
  assert.ok(around.page?.events.some(event => event.event.case === "messagePosted" && event.event.value.message?.id === topSent.id));
  const bodies = (await recipient.service(RoomService).getRoomEvents({ roomId, limit: 100 })).page?.events
    .map(event => event.event.case === "messagePosted" ? event.event.value.message?.body ?? "" : "") ?? [];
  assert.ok(bodies.some(body => body.includes(topMarker)), "the top-level mention is visible to the read-interactions bot");
  assert.ok(!bodies.some(body => body.includes(unrelatedMarker)), "an unrelated message is not visible to the read-interactions bot");
  await assert.rejects(
    () => recipient.service(RoomService).getRoomEventsAround({ roomId, eventId: unrelated.id }),
    /permission_denied|permission denied/i,
  );
});

test("at the bot limit the agent sees the note outside the other bot's message", { skip: skipSecondBot }, async t => {
  const person = createApi({ serverUrl: url, apiKey: (await passwordLogin(url, { login, password })).token });
  const bot = createApi({ serverUrl: url, apiKey: key });
  const other = createApi({ serverUrl: url, apiKey: secondKey });
  const profile = async (api: typeof bot) => (await api.service(ViewerService).getViewer({})).user?.profile;
  const [personProfile, botProfile, otherProfile] = [await profile(person), await profile(bot), await profile(other)];
  assert.ok(personProfile && botProfile && otherProfile);
  await markAllRead(bot);

  const root = await person.createMessage({ roomId, threadRootId: "" }, `bot limit ${Date.now()}`);
  const thread = { roomId, threadRootId: root.id };
  for (let count = 1; count < BOT_MESSAGE_LIMIT; count++) { await bot.createMessage(thread, `@${otherProfile.login} attempt ${count}`); }
  const last = "please look once more";
  await other.createMessage(thread, `@${botProfile.login} ${last}`);

  const pi = await startPi(t, { ...gitProject(t), address: url, key });
  pi.model.setResponses([fauxAssistantMessage([fauxToolCall("inbox_read", { numbers: [1] })], { stopReason: "toolUse" }), fauxAssistantMessage("Done.")]);
  await pi.session.prompt("/chatto setup");
  await until(() => inboxReadResult(pi.session) !== undefined, 15_000);
  assertNoteOutsideMessage(inboxReadResult(pi.session) ?? "", { note: pauseNote(personProfile), body: last });
  assert.deepEqual(pi.errors, []);
});

test("the agent opens a screenshot from an earlier message, and sends a file back", { skip }, async t => {
  const { token } = await passwordLogin(url, { login, password });
  const person = createApi({ serverUrl: url, apiKey: token }), bot = createApi({ serverUrl: url, apiKey: key });
  const { viewerId } = await bot.ready();
  const personFiles = new ChattoFileServer({ serverUrl: url, apiKey: token });
  const project = gitProject(t);
  writeFileSync(join(project.cwd, "report.png"), PNG);
  const pi = await startPi(t, { ...project, address: url, key });
  assert.ok(!pi.pi.getActiveTools().includes("chatto_send_files"));
  await pi.session.prompt("/chatto setup");
  await until(() => pi.status("chatto") === "chatto");
  assert.ok(pi.pi.getActiveTools().includes("chatto_send_files"));

  const dm = (await person.service(RoomService).startDM({ participantIds: [viewerId] })).room!.id;
  const shot = await personFiles.sendFiles({ roomId: dm, files: [new File([PNG], "login.png", { type: "image/png" })] });
  const root = await person.createMessage({ roomId: dm, threadRootId: "" }, "what is wrong in that screenshot?");
  const call = async (name: string, params: Parameters<typeof fauxToolCall>[1]) => {
    pi.model.setResponses([fauxAssistantMessage([fauxToolCall(name, params)], { stopReason: "toolUse" }), fauxAssistantMessage("Done.")]);
    await pi.session.agent.waitForIdle();
    await pi.session.prompt("go");
    const result = pi.session.messages.findLast(message => message.role === "toolResult");
    assert.ok(result && !result.isError, JSON.stringify(result));
    return result.content;
  };
  const text = (content: Awaited<ReturnType<typeof call>>) => content.map(part => part.type === "text" ? part.text : "").join("");

  const listed = text(await call("chatto_list_files", { room_id: dm }));
  assert.ok(listed.includes(`message_id ${shot.messageId}: login.png (image/png`), listed);
  const path = text(await call("chatto_download_files", { room_id: dm, message_id: shot.messageId })).split(" — ")[0]!;
  assert.deepEqual(readFileSync(path), PNG);
  assert.ok((await call("read", { path })).some(part => part.type === "image"));

  await call("chatto_send_files", { room_id: dm, thread_root_message_id: root.id, in_reply_to_message_id: root.id, paths: ["report.png"], body: "Fixed" });
  const [answer] = await personFiles.listFiles({ roomId: dm, threadRootId: root.id });
  assert.ok(answer);
  assert.deepEqual([answer.filename, answer.contentType], ["report.png", "image/png"]);
  assert.deepEqual(Buffer.from(await personFiles.readFile(dm, answer)), PNG);

  await pi.quit();
  assert.ok(!existsSync(path), "downloads are removed when the session ends");
  assert.deepEqual(pi.errors, []);
});

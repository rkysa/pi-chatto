import assert from "node:assert/strict";
import { test } from "node:test";
import { BOT_MESSAGE_LIMIT, botRun, mentionsBot, pauseNote, type ThreadEntry } from "../src/bot-limit.ts";

const person = (login: string) => ({ login, displayName: login });
const human = (id: string, login = "ana"): ThreadEntry => ({ id, fromBot: false, sender: person(login), text: "" });
const bot = (id: string, login = "lake", text = `@${login === "lake" ? "chatto" : "lake"}`): ThreadEntry => ({ id, fromBot: true, sender: person(login), text });

test("counts consecutive bot messages that mention a bot", () => {
  const entries = [human("root"), bot("b1", "chatto"), bot("b2", "lake"), bot("b3", "chatto"), bot("after", "lake")];
  const run = botRun(entries, "b2", "chatto");
  assert.ok(run);
  assert.equal(run.count, 2);
  assert.deepEqual(run.firstPerson, person("ana"));
  assert.deepEqual(run.closestPerson, person("ana"));
});

test("a person resets the bot count", () => {
  const entries = [human("root"), bot("b1", "chatto"), bot("b2", "lake"), human("answer", "bob"), bot("b3", "lake")];
  const run = botRun(entries, "b3", "lake");
  assert.ok(run);
  assert.equal(run.count, 1);
  assert.deepEqual(run.firstPerson, person("ana"));
  assert.deepEqual(run.closestPerson, person("bob"));
});

test("unmentioned bot messages neither count nor reset", () => {
  const entries = [
    human("root"),
    bot("b1", "chatto", "@lake one"),
    bot("status1", "chatto", "status update"),
    bot("b2", "lake", "@chatto two"),
    bot("status2", "lake", "another status"),
    bot("b3", "chatto", "@lake three"),
  ];
  const run = botRun(entries, "b3", "lake");
  assert.equal(run?.count, 3);
});

test("the target always counts, because Chatto already said it mentions this bot", () => {
  const entries = [human("root"), bot("b1", "chatto", "@lake one"), bot("b2", "lake", "a mention written another way")];
  assert.equal(botRun(entries, "b2", "chatto")?.count, 2);
});

test("a person still resets after unmentioned bot messages", () => {
  const entries = [human("root"), bot("b1", "chatto", "@lake"), bot("status", "chatto", "update"), human("answer", "bob"), bot("b2", "lake", "@chatto")];
  assert.equal(botRun(entries, "b2", "lake")?.count, 1);
});

test("a bot message after the limit has a count above the limit", () => {
  const entries = [
    human("root"),
    ...Array.from({ length: BOT_MESSAGE_LIMIT + 1 }, (_, index) => bot(`b${index + 1}`, index % 2 === 0 ? "chatto" : "lake")),
  ];
  assert.equal(botRun(entries, `b${BOT_MESSAGE_LIMIT}`, "lake")?.count, BOT_MESSAGE_LIMIT);
  assert.equal(botRun(entries, `b${BOT_MESSAGE_LIMIT + 1}`, "lake")?.count, BOT_MESSAGE_LIMIT + 1);
});

test("both bots reach the same count", () => {
  const entries = [human("root"), bot("b1", "chatto", "@lake.bot"), bot("b2", "lake.bot", "@chatto"), bot("b3", "chatto", "@lake.bot")];
  assert.equal(botRun(entries, "b3", "chatto")?.count, 3);
  assert.equal(botRun(entries, "b3", "lake.bot")?.count, 3);
});

test("finding the first person ignores bot roots and people who wrote later", () => {
  const entries = [bot("root", "chatto", "status"), bot("b1", "lake", "@chatto"), human("first", "ana"), bot("b2", "lake", "@chatto"), human("second", "bob"), bot("b3", "lake", "@chatto")];
  const run = botRun(entries, "b3", "lake");
  assert.deepEqual(run?.firstPerson, person("ana"));
  assert.deepEqual(run?.closestPerson, person("bob"));
  assert.equal(run?.count, 1);
});

test("missing target has no run", () => {
  assert.equal(botRun([human("root")], "missing", "lake"), undefined);
});

test("mentions match exact logins with dots and ignore code", () => {
  const logins = ["lake", "lake.bot"];
  assert.equal(mentionsBot("Hello @lake.bot, please look", logins), true);
  assert.equal(mentionsBot("Hello @lake.bot, please look", ["lake"]), false);
  assert.equal(mentionsBot("Hello @lake, please look", logins), true);
  assert.equal(mentionsBot("Hello @lake2", logins), false);
  assert.equal(mentionsBot("Try @lake in this example", logins), true);
  assert.equal(mentionsBot("```\n@lake\n```\nThanks", logins), false);
  assert.equal(mentionsBot("Inline `@lake` does not count", logins), false);
  assert.equal(mentionsBot("Fenced:\n~~~\n@lake\n~~~\nBut @lake.bot does", logins), true);
  assert.equal(mentionsBot("No mentions here", logins), false);
});

test("mentions on indented lines count, because they can be list text", () => {
  assert.equal(mentionsBot("- First point\n\n    @lake please check", ["lake"]), true);
  assert.equal(mentionsBot("1. Step\n\n   - Detail\n\n\t@lake", ["lake"]), true);
  assert.equal(mentionsBot("A paragraph\n    that continues @lake", ["lake"]), true);
});

test("inline code at the start of a line does not hide the rest of the message", () => {
  assert.equal(mentionsBot("```x``` @lake go on", ["lake"]), true);
  assert.equal(mentionsBot("```x```\n@lake go on", ["lake"]), true);
  assert.equal(mentionsBot("```@lake``` go on", ["lake"]), false);
  assert.equal(mentionsBot("```ts\n@lake\n```", ["lake"]), false);
});

test("inline code ends only at an equally long run of backticks", () => {
  assert.equal(mentionsBot("Use ``a ` @lake`` here", ["lake"]), false);
  assert.equal(mentionsBot("Use `a`` @lake` here", ["lake"]), false);
  assert.equal(mentionsBot("Unclosed ``a` @lake", ["lake"]), true);
});

test("long runs of backticks are read quickly", () => {
  const started = performance.now();
  assert.equal(mentionsBot(`x${"`".repeat(10_000)}${"x".repeat(10_000)} @lake`, ["lake"]), true);
  assert.equal(mentionsBot(`${"`".repeat(10_000)}x\` @lake`, ["lake"]), true);
  assert.ok(performance.now() - started < 500);
});

test("the pause note names the person and the limit", () => {
  const note = pauseNote(person("ana"));
  assert.match(note, /@ana/);
  assert.ok(note.includes(`mentioned each other ${BOT_MESSAGE_LIMIT} times in a row without a person writing`));
  assert.match(note, /Do not reply/i);
});

test("the pause note still explains what to do when no person has written", () => {
  const note = pauseNote(undefined);
  assert.match(note, /No person/i);
  assert.doesNotMatch(note, /@/);
});

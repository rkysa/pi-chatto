import assert from "node:assert/strict";
import { test } from "node:test";
import { BOT_MESSAGE_LIMIT, botRun, pauseNote, type ThreadEntry } from "../src/bot-limit.ts";

const person = (login: string) => ({ login, displayName: login });
const human = (id: string, login = "ana"): ThreadEntry => ({ id, fromBot: false, sender: person(login) });
const bot = (id: string, login = "lake"): ThreadEntry => ({ id, fromBot: true, sender: person(login) });

test("counts consecutive bot messages up to the target message", () => {
  const entries = [human("root"), bot("b1", "chatto"), bot("b2", "lake"), bot("b3", "chatto"), bot("after", "lake")];
  const run = botRun(entries, "b2");
  assert.ok(run);
  assert.equal(run.count, 2);
  assert.deepEqual(run.firstPerson, person("ana"));
  assert.deepEqual(run.nextBot, person("chatto"));
});

test("a person resets the bot count", () => {
  const entries = [human("root"), bot("b1"), bot("b2"), human("answer", "bob"), bot("b3")];
  const run = botRun(entries, "b3");
  assert.ok(run);
  assert.equal(run.count, 1);
  assert.deepEqual(run.firstPerson, person("ana"));
});

test("a bot message after the limit has a count above the limit", () => {
  const entries = [human("root"), ...Array.from({ length: BOT_MESSAGE_LIMIT + 1 }, (_, index) => bot(`b${index + 1}`, index % 2 === 0 ? "chatto" : "lake"))];
  assert.equal(botRun(entries, `b${BOT_MESSAGE_LIMIT}`)?.count, BOT_MESSAGE_LIMIT);
  assert.equal(botRun(entries, `b${BOT_MESSAGE_LIMIT + 1}`)?.count, BOT_MESSAGE_LIMIT + 1);
});

test("finding the first person ignores bot roots and people who wrote later", () => {
  const entries = [bot("root", "chatto"), bot("b1", "lake"), human("first", "ana"), bot("b2"), human("second", "bob"), bot("b3")];
  const run = botRun(entries, "b3");
  assert.deepEqual(run?.firstPerson, person("ana"));
  assert.equal(run?.count, 1);
});

test("the next bot is the latest other bot before the target", () => {
  const entries = [human("root"), bot("b1", "chatto"), bot("b2", "lake"), bot("b3", "chatto"), bot("b4", "lake")];
  assert.deepEqual(botRun(entries, "b4")?.nextBot, person("chatto"));
  assert.equal(botRun(entries, "missing"), undefined);
});

test("the pause note names the person and the limit", () => {
  const note = pauseNote(person("ana"));
  assert.match(note, new RegExp(String(BOT_MESSAGE_LIMIT)));
  assert.match(note, /@ana/);
  assert.match(note, /Do not reply/i);
});

test("the pause note still explains what to do when no person has written", () => {
  const note = pauseNote(undefined);
  assert.match(note, /No person/i);
  assert.doesNotMatch(note, /@/);
});

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { BOT_MESSAGE_LIMIT } from "../src/bot-limit.ts";

test("the skill names the limit that the extension applies", () => {
  const skill = readFileSync(new URL("../skills/chatto/SKILL.md", import.meta.url), "utf8");
  assert.ok(skill.includes(`After ${BOT_MESSAGE_LIMIT} bot messages in a row`));
});

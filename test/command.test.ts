import assert from "node:assert/strict";
import { test } from "node:test";
import { completeAction, parseAction } from "../src/command.ts";

test("no argument means status, a known word is that action, anything else is refused", () => {
  assert.equal(parseAction("  "), "status");
  assert.equal(parseAction(" Setup "), "setup");
  assert.equal(parseAction("cht_BK_secret"), undefined);
  assert.equal(parseAction("setup cht_BK_secret"), undefined);
});

test("actions are completed", () => {
  assert.deepEqual(completeAction("dis")?.map(({ value }) => value), ["disconnect"]);
  assert.equal(completeAction("x"), null);
});

import assert from "node:assert/strict";
import { test } from "node:test";
import { Code, ConnectError } from "@connectrpc/connect";
import { uploadError } from "../src/file-server.ts";

test("a refused upload names the permission the bot is missing", () => {
  assert.match(uploadError(new ConnectError("permission denied", Code.PermissionDenied)).message, /message\.attach/);
  assert.equal(uploadError(new ConnectError("attachment exceeds maximum size", Code.InvalidArgument)).message, "attachment exceeds maximum size");
});

import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test, type TestContext } from "node:test";
import type { FileServer, OutgoingFiles, SharedFile } from "../src/file-server.ts";
import { FileDesk } from "../src/file-desk.ts";
import { nth, tempDir } from "./helpers.ts";

const png: SharedFile = { id: "A1", messageId: "M1", filename: "login.png", contentType: "image/png", width: 8, height: 6 };
const log: SharedFile = { id: "A2", messageId: "M1", filename: "../log.txt", contentType: "text/plain" };

function setup(t: TestContext, files: SharedFile[] = [png, log]) {
  const base = tempDir(t), sent: OutgoingFiles[] = [];
  let connected = true;
  const server: FileServer = {
    listFiles: async () => files,
    messageFiles: async () => files,
    readFile: async (_roomId, { id }) => {
      if (id === "too-big") { throw new Error("Attachment is too large"); }
      return Buffer.from(`content of ${id}`);
    },
    sendFiles: async message => { sent.push(message); return { messageId: "M9" }; },
  };
  const desk = new FileDesk({ server: () => connected ? server : undefined, temporaryRoot: base });
  return { base, desk, sent, disconnect: () => { connected = false; } };
}

const pathsIn = (text: string) => text.split("\n").filter(line => line.startsWith("/")).map(line => line.split(" — ")[0]!);

test("listing names each file with the message to download it from", async t => {
  const text = await setup(t).desk.list({ roomId: "R1" });
  assert.match(text, /message_id M1.*login\.png \(image\/png, 8x6\)/);
  assert.match(await setup(t, []).desk.list({ roomId: "R1" }), /No files.*bot may see/);
});

test("downloads land in a private folder under safe names", async t => {
  const { base, desk } = setup(t);
  const paths = pathsIn(await desk.download({ roomId: "R1", messageId: "M1" }));
  assert.equal(paths.length, 2);
  assert.deepEqual(paths.map(path => readFileSync(path, "utf8")), ["content of A1", "content of A2"]);
  assert.ok(paths.every(path => path.startsWith(base)) && nth(paths, 1).endsWith("/log.txt"));
  assert.equal(statSync(nth(paths, 0)).mode & 0o777, 0o600);
  assert.equal(statSync(dirname(dirname(nth(paths, 0)))).mode & 0o777, 0o700);
  desk.clear();
  assert.ok(paths.every(path => !existsSync(path)));
  assert.equal(pathsIn(await desk.download({ roomId: "R1", messageId: "M1" })).length, 2, "it works again after clearing");
});

test("one file that fails does not hide the others", async t => {
  const { desk } = setup(t, [{ ...png, id: "too-big" }, log]);
  const text = await desk.download({ roomId: "R1", messageId: "M1" });
  assert.equal(pathsIn(text).length, 1);
  assert.match(text, /login\.png.*too large/);
  await assert.rejects(setup(t, [{ ...png, id: "too-big" }]).desk.download({ roomId: "R1", messageId: "M1" }), /too large/);
  await assert.rejects(setup(t, []).desk.download({ roomId: "R1", messageId: "M1" }), /no files/);
});

test("files are sent with their name, type and place in the conversation", async t => {
  const { base, desk, sent } = setup(t);
  writeFileSync(join(base, "shot.png"), "pixels");
  const text = await desk.send({ cwd: base, roomId: "R1", threadRootId: "M1", inReplyToId: "M2", body: "Fixed", paths: ["shot.png"] });
  assert.match(text, /shot\.png.*M9/s);
  const message = nth(sent, 0), file = nth(message.files, 0);
  assert.deepEqual([message.roomId, message.threadRootId, message.inReplyToId, message.body], ["R1", "M1", "M2", "Fixed"]);
  assert.deepEqual([file.name, file.type, await file.text()], ["shot.png", "image/png", "pixels"]);
});

test("nothing is sent when one of the paths is not a normal file", async t => {
  const { base, desk, sent } = setup(t);
  writeFileSync(join(base, "a.txt"), "a");
  writeFileSync(join(base, "empty.txt"), "");
  mkdirSync(join(base, "folder"));
  symlinkSync(join(base, "a.txt"), join(base, "link.txt"));
  await assert.rejects(desk.send({ cwd: base, roomId: "R1", paths: ["a.txt", "missing.txt"] }), /missing\.txt/);
  await assert.rejects(desk.send({ cwd: base, roomId: "R1", paths: ["a.txt", "folder"] }), /folder.*not a file/);
  await assert.rejects(desk.send({ cwd: base, roomId: "R1", paths: ["empty.txt"] }), /empty/);
  assert.equal(sent.length, 0);
  await desk.send({ cwd: base, roomId: "R1", paths: [join(base, "link.txt")] });
  assert.equal(nth(nth(sent, 0).files, 0).name, "link.txt");
});

test("files need a connection, but downloads survive losing it", async t => {
  const { desk, disconnect } = setup(t);
  const paths = pathsIn(await desk.download({ roomId: "R1", messageId: "M1" }));
  disconnect();
  await assert.rejects(desk.list({ roomId: "R1" }), /not connected/);
  assert.ok(paths.every(path => existsSync(path)));
});

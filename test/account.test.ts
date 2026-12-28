import assert from "node:assert/strict";
import { chmodSync, mkdirSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { AccountFile, accountPath, serverOrigin } from "../src/account.ts";
import { tempDir } from "./helpers.ts";

const account = { serverUrl: "https://chat.example.com", apiKey: "cht_BK_secret" };

test("a server address is reduced to its origin", () => {
  assert.equal(serverOrigin(" https://chat.example.com/chat/-/R1?x=1 "), "https://chat.example.com");
  assert.equal(serverOrigin("chat.example.com"), "https://chat.example.com");
  assert.equal(serverOrigin("http://localhost:4000/"), "http://localhost:4000");
  assert.equal(serverOrigin("http://127.0.0.1:4000"), "http://127.0.0.1:4000");
});

test("an address that would send the key unencrypted is refused", () => {
  assert.throws(() => serverOrigin("http://chat.example.com"), /https/);
});

test("an address that is not a web address is refused", () => {
  for (const input of ["", "   ", "ftp://chat.example.com", "https://user:pw@chat.example.com", "not an address"]) {
    assert.throws(() => serverOrigin(input), Error, input);
  }
});

test("projects with the same folder name have separate accounts", () => {
  const first = accountPath("/agent", "/work/one/shop");
  assert.match(first, /^\/agent\/chatto\/shop-[0-9a-f]{10}\/account\.json$/);
  assert.notEqual(first, accountPath("/agent", "/work/two/shop"));
});

test("every project folder keeps exactly the same saved account path", () => {
  const cases: [string, string][] = [
    ["/work/one/shop", "/agent/chatto/shop-99cf90e40f/account.json"],
    ["/work/two/shop", "/agent/chatto/shop-732257a9fa/account.json"],
    ["/work/my shop!", "/agent/chatto/my-shop-5d5e2f70cf/account.json"],
    ["/work/---", "/agent/chatto/project-5d76fb3cab/account.json"],
    ["/work/!!!", "/agent/chatto/project-04a99200f8/account.json"],
    ["/work/---a---", "/agent/chatto/a-473f9b52ff/account.json"],
    ["/work/a---b", "/agent/chatto/a---b-baf122f826/account.json"],
    ["/work/-.-", "/agent/chatto/.-691050cb77/account.json"],
    ["/work/🚀 café", "/agent/chatto/caf-f941b17ada/account.json"],
    [`/work/${"-".repeat(200)}`, "/agent/chatto/project-3c3a773589/account.json"],
    [`/work/a${"-".repeat(200)}b`, `/agent/chatto/a${"-".repeat(200)}b-ee95ea4b4a/account.json`],
    [`/work/${"-".repeat(100)}!${"-".repeat(100)}`, "/agent/chatto/project-2beb5a5b72/account.json"],
  ];
  for (const [root, path] of cases) {
    assert.equal(accountPath("/agent", root), path, JSON.stringify(root));
  }
});

test("an account can be saved, loaded, replaced and removed", t => {
  const file = new AccountFile(accountPath(tempDir(t), "/work/shop"));
  assert.equal(file.load(), undefined);
  file.save(account);
  assert.deepEqual(file.load(), account);
  file.save({ ...account, apiKey: "cht_BK_other" });
  assert.equal(file.load()?.apiKey, "cht_BK_other");
  assert.equal(file.remove(), true);
  assert.equal(file.load(), undefined);
  assert.equal(file.remove(), false);
});

test("only the user can read the saved key, and no temporary copy stays behind", t => {
  const path = accountPath(tempDir(t), "/work/shop");
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, "{}");
  chmodSync(path, 0o644);
  new AccountFile(path).save(account);
  assert.equal(statSync(path).mode & 0o777, 0o600);
  assert.equal(statSync(dirname(path)).mode & 0o777, 0o700);
  assert.deepEqual(readdirSync(dirname(path)), ["account.json"]);
});

test("a damaged account file is reported without showing its content", t => {
  const path = join(tempDir(t), "account.json");
  for (const content of ["cht_BK_secret", "[]", '{"serverUrl":"https://chat.example.com"}', '{"serverUrl":"http://chat.example.com","apiKey":"cht_BK_secret"}']) {
    writeFileSync(path, content);
    assert.throws(() => new AccountFile(path).load(), (error: Error) => /\/chatto setup/.test(error.message) && !error.message.includes("cht_BK"));
  }
});

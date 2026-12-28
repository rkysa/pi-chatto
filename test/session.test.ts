import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import type { ChangedEvent, ChangedState } from "@ranalubis/pi-inbox/contract";
import { AccountFile, accountPath, type Account } from "../src/account.ts";
import type { Connection, ConnectionHost } from "../src/connection.ts";
import { ChattoSession } from "../src/session.ts";
import { nth, tempDir } from "./helpers.ts";

const account: Account = { serverUrl: "https://chat.example.com", apiKey: "cht_BK_secret" };
const projectRoot = "/work/shop";

class FakeConnection implements Connection {
  readonly account: Account;
  readonly host: ConnectionHost;
  running = false;
  marked: string[] = [];
  failure: Error | undefined;
  current: ReturnType<Connection["status"]> = { stream: { status: "connecting" }, problem: undefined };

  constructor(account: Account, host: ConnectionHost) {
    this.account = account;
    this.host = host;
  }

  start(): void { this.running = true; }
  stop(): void { this.running = false; }
  status() { return this.current; }
  async markRead(id: string): Promise<void> {
    if (this.failure) { throw this.failure; }
    this.marked.push(id);
  }
  become(current: ReturnType<Connection["status"]>): void { this.current = current; this.host.updated(); }
}

function setup(t: TestContext, { saved = true } = {}) {
  const agentDir = tempDir(t);
  const file = new AccountFile(accountPath(agentDir, projectRoot));
  if (saved) { file.save(account); }
  const connections: FakeConnection[] = [], statuses: (string | undefined)[] = [], errors: string[] = [], tools: (Account | undefined)[] = [];
  const session = new ChattoSession({
    agentDir,
    host: {
      push: () => ({ status: "accepted" }),
      setStatus: text => statuses.push(text),
      error: text => errors.push(text),
      offerTools: item => tools.push(item),
    },
    openConnection: (item, host) => { const made = new FakeConnection(item, host); connections.push(made); return made; },
  });
  return { session, file, connections, errors, tools, status: () => statuses.at(-1) };
}

function change(state: ChangedState, changes: Partial<ChangedEvent> = {}) {
  let acks = 0;
  const event: ChangedEvent = { source: "chatto", id: "n1", state, by: "agent", ack: () => { acks++; }, ...changes };
  return { event, acks: () => acks };
}

test("it connects while this session owns the inbox, and only then", t => {
  const { session, connections, tools } = setup(t);
  assert.equal(connections.length, 0);
  session.inboxReady(projectRoot);
  assert.equal(nth(connections, 0).running, true);
  assert.deepEqual(nth(connections, 0).account, account);
  assert.deepEqual(tools, [account]);
  session.inboxClosed();
  assert.equal(nth(connections, 0).running, false);
  assert.equal(tools.at(-1), undefined);
});

test("a repeated ready event does not leave two connections running", t => {
  const { session, connections } = setup(t);
  session.inboxReady(projectRoot);
  session.inboxReady(projectRoot);
  assert.equal(connections.filter(({ running }) => running).length, 1);
});

test("without a saved key it stays quiet", t => {
  const { session, connections, errors, status } = setup(t, { saved: false });
  session.inboxReady(projectRoot);
  assert.deepEqual([connections.length, errors.length, status()], [0, 0, undefined]);
});

test("the footer shows what the connection is doing", t => {
  const { session, connections, status } = setup(t);
  session.inboxReady(projectRoot);
  const connection = nth(connections, 0);
  assert.equal(status(), "chatto: connecting");
  connection.become({ stream: { status: "connected" }, problem: undefined });
  assert.equal(status(), "chatto");
  connection.become({ stream: { status: "connected" }, problem: "permission denied" });
  assert.equal(status(), "chatto: permission denied");
  connection.become({ stream: { status: "waiting", reason: "The connection to Chatto was lost" }, problem: undefined });
  assert.equal(status(), "chatto: offline, trying again");
  connection.become({ stream: { status: "stopped", reason: "Chatto rejected the bot's key" }, problem: undefined });
  assert.equal(status(), "chatto: Chatto rejected the bot's key");
  session.disconnect();
  assert.equal(status(), "chatto: off");
  session.inboxClosed();
  assert.equal(status(), undefined);
});

test("a connection that was stopped cannot change the footer any more", t => {
  const { session, connections, status } = setup(t);
  session.inboxReady(projectRoot);
  session.disconnect();
  nth(connections, 0).become({ stream: { status: "connected" }, problem: undefined });
  assert.equal(status(), "chatto: off");
});

test("a read or dismissed message is marked read in Chatto before it is acknowledged", async t => {
  const { session, connections } = setup(t);
  session.inboxReady(projectRoot);
  for (const state of ["read", "dismissed"] as const) {
    const { event, acks } = change(state);
    const done = session.changed(event);
    assert.equal(acks(), 0);
    await done;
    assert.equal(acks(), 1);
  }
  assert.deepEqual(nth(connections, 0).marked, ["n1", "n1"]);
});

test("marking a message unread only concerns the inbox, because Chatto cannot undo a read", async t => {
  const { session, connections } = setup(t);
  session.inboxReady(projectRoot);
  const { event, acks } = change("unread");
  await session.changed(event);
  assert.deepEqual([acks(), nth(connections, 0).marked.length], [1, 0]);
});

test("a change is not acknowledged when Chatto was not told, so the inbox repeats it", async t => {
  const { session, connections } = setup(t);
  session.inboxReady(projectRoot);
  nth(connections, 0).failure = new Error("fetch failed");
  const failed = change("read");
  await session.changed(failed.event);
  session.disconnect();
  const offline = change("read");
  await session.changed(offline.event);
  assert.deepEqual([failed.acks(), offline.acks()], [0, 0]);
});

test("changes of other providers are ignored", async t => {
  const { session, connections } = setup(t);
  session.inboxReady(projectRoot);
  const { event, acks } = change("read", { source: "email" });
  await session.changed(event);
  assert.deepEqual([acks(), nth(connections, 0).marked.length], [0, 0]);
});

test("a new account is saved and replaces the running connection", t => {
  const { session, connections, file } = setup(t);
  session.inboxReady(projectRoot);
  const other = { ...account, apiKey: "cht_BK_other" };
  session.useAccount(other, projectRoot);
  assert.deepEqual(file.load(), other);
  assert.deepEqual(connections.map(({ running }) => running), [false, true]);
});

test("an account is not saved when the inbox moved to another session meanwhile", t => {
  const { session, connections, file } = setup(t, { saved: false });
  session.inboxReady(projectRoot);
  session.inboxClosed();
  assert.throws(() => session.useAccount(account, projectRoot), /inbox/);
  assert.equal(file.load(), undefined);
  assert.equal(connections.length, 0);
});

test("disconnect lasts until connect, forget removes the key", t => {
  const { session, connections, file, status } = setup(t);
  session.inboxReady(projectRoot);
  session.disconnect();
  assert.equal(nth(connections, 0).running, false);
  assert.equal(session.connect(), "connected");
  assert.equal(nth(connections, 1).running, true);
  assert.equal(session.forget(), true);
  assert.equal(nth(connections, 1).running, false);
  assert.equal(file.load(), undefined);
  assert.equal(status(), undefined);
  assert.equal(session.connect(), "no-account");
});

test("a damaged account is reported and does not stop pi", t => {
  const { session, file, errors, connections } = setup(t);
  file.save({ serverUrl: "nonsense://", apiKey: "x" });
  session.inboxReady(projectRoot);
  assert.match(nth(errors, 0), /\/chatto setup/);
  assert.equal(connections.length, 0);
});

import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { RealtimeCloseCode, RealtimeInitialState, RealtimeServerFrame, RealtimeSubscribe } from "@chatto/client/types";
import { NotificationStream, SILENCE_MS, type StreamSocket, type StreamState } from "../src/notification-stream.ts";
import { nth } from "./helpers.ts";

class FakeSocket extends EventTarget implements StreamSocket {
  binaryType: BinaryType = "blob";
  readonly url: string;
  readonly sent: Uint8Array[] = [];
  closed = false;

  constructor(url: string) {
    super();
    this.url = url;
  }

  send(data: Uint8Array): void { this.sent.push(data); }
  close(): void { this.closed = true; }
  open(): void { this.dispatchEvent(new Event("open")); }
  drop(): void { this.dispatchEvent(new Event("close")); }
  receive(frame: ConstructorParameters<typeof RealtimeServerFrame>[0]): void {
    const bytes = new RealtimeServerFrame(frame).toBinary();
    this.dispatchEvent(new MessageEvent("message", { data: bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) }));
  }
  caughtUp(): void { this.receive({ frame: { case: "caughtUp", value: {} } }); }
}

function start(t: TestContext) {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const sockets: FakeSocket[] = [], states: StreamState[] = [];
  let changes = 0;
  const stream = new NotificationStream({
    account: { serverUrl: "https://chat.example.com", apiKey: "cht_BK_secret" },
    host: { stateChanged: state => states.push(state), notificationsChanged: () => { changes++; } },
    openSocket: url => { const socket = new FakeSocket(url); sockets.push(socket); return socket; },
    random: () => 1,
  });
  stream.start();
  return { stream, sockets, states, changes: () => changes, tick: (ms: number) => t.mock.timers.tick(ms) };
}

test("it subscribes to live events with the bot's key", t => {
  const { sockets } = start(t);
  const socket = nth(sockets, 0);
  assert.equal(socket.url, "wss://chat.example.com/api/realtime");
  assert.equal(socket.binaryType, "arraybuffer");
  socket.open();
  const { bearerToken, protocolVersion, initialState } = RealtimeSubscribe.fromBinary(nth(socket.sent, 0));
  assert.deepEqual({ bearerToken, protocolVersion, initialState }, { bearerToken: "cht_BK_secret", protocolVersion: 4, initialState: RealtimeInitialState.LIVE_ONLY });
});

test("it asks for a sync once connected and after every notification change", t => {
  const { sockets, states, changes } = start(t);
  const socket = nth(sockets, 0);
  socket.open();
  assert.equal(changes(), 0);
  socket.caughtUp();
  assert.equal(changes(), 1);
  assert.deepEqual(states, [{ status: "connecting" }, { status: "connected" }]);
  socket.receive({ frame: { case: "event", value: { event: { case: "notificationOccurrencesChanged", value: { createdNotificationId: "n1" } } } } });
  assert.equal(changes(), 2);
  socket.receive({ frame: { case: "event", value: { event: { case: "userTyping", value: {} } } } });
  assert.equal(changes(), 2);
});

test("it reconnects with growing delays and starts over after a success", t => {
  const { sockets, states, tick } = start(t);
  nth(sockets, 0).drop();
  assert.equal(states.at(-1)?.status, "waiting");
  tick(999);
  assert.equal(sockets.length, 1);
  tick(1);
  assert.equal(sockets.length, 2);
  nth(sockets, 1).drop();
  tick(1_999);
  assert.equal(sockets.length, 2);
  tick(1);
  nth(sockets, 2).caughtUp();
  nth(sockets, 2).drop();
  tick(1_000);
  assert.equal(sockets.length, 4);
});

test("the delay never grows beyond a minute", t => {
  const { sockets, tick } = start(t);
  for (let i = 0; i < 12; i++) { nth(sockets, i).drop(); tick(60_000); }
  assert.equal(sockets.length, 13);
});

test("a silent connection is replaced, a heartbeat keeps it", t => {
  const { sockets, tick } = start(t);
  const socket = nth(sockets, 0);
  socket.caughtUp();
  tick(SILENCE_MS - 1);
  socket.receive({ frame: { case: "heartbeat", value: {} } });
  tick(SILENCE_MS - 1);
  assert.equal(socket.closed, false);
  tick(1);
  assert.equal(socket.closed, true);
  tick(1_000);
  assert.equal(sockets.length, 2);
});

test("the server decides how long to wait when it asks for a pause", t => {
  const { sockets, tick } = start(t);
  nth(sockets, 0).receive({ frame: { case: "close", value: { code: RealtimeCloseCode.TEMPORARILY_UNAVAILABLE, reconnect: true, retryAfter: { seconds: 20n } } } });
  tick(19_999);
  assert.equal(sockets.length, 1);
  tick(1);
  assert.equal(sockets.length, 2);
});

test("a rejected key and an unsupported version stop the connection for good", t => {
  const { sockets, states, tick, stream } = start(t);
  nth(sockets, 0).receive({ frame: { case: "close", value: { code: RealtimeCloseCode.AUTHENTICATION_REQUIRED } } });
  nth(sockets, 0).drop();
  tick(120_000);
  assert.equal(sockets.length, 1);
  assert.match(JSON.stringify(states.at(-1)), /stopped.*key/);
  stream.start();
  nth(sockets, 1).receive({ frame: { case: "close", value: { code: RealtimeCloseCode.UNSUPPORTED_PROTOCOL } } });
  tick(120_000);
  assert.equal(sockets.length, 2);
  assert.match(JSON.stringify(states.at(-1)), /stopped.*version/);
});

test("nothing happens after it was stopped", t => {
  const { stream, sockets, states, changes, tick } = start(t);
  const socket = nth(sockets, 0);
  stream.stop();
  assert.equal(socket.closed, true);
  const before = states.length;
  socket.caughtUp();
  socket.drop();
  tick(120_000);
  assert.deepEqual([sockets.length, states.length, changes()], [1, before, 0]);
});

test("a frame that cannot be read leads to a new connection", t => {
  const { sockets, tick } = start(t);
  const socket = nth(sockets, 0);
  socket.dispatchEvent(new MessageEvent("message", { data: new Uint8Array([255, 255, 255]).buffer }));
  assert.equal(socket.closed, true);
  tick(1_000);
  assert.equal(sockets.length, 2);
});

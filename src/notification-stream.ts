import { RealtimeCloseCode, RealtimeInitialState, RealtimeServerFrame, RealtimeSubscribe, type RealtimeClose } from "@chatto/client/types";
import type { Account } from "./account.ts";

/** Chatto sends a heartbeat every 15 seconds. */
export const SILENCE_MS = 45_000;
const PROTOCOL_VERSION = 4;
const FIRST_DELAY_MS = 1_000;
const LONGEST_DELAY_MS = 60_000;

export type StreamState =
  | { status: "connecting" }
  | { status: "connected" }
  | { status: "waiting"; reason: string }
  /** Trying again cannot help. */
  | { status: "stopped"; reason: string };

export interface StreamHost {
  stateChanged(state: StreamState): void;
  notificationsChanged(): void;
}

export interface StreamSocket extends EventTarget {
  binaryType: BinaryType;
  send(data: Uint8Array<ArrayBuffer>): void;
  close(): void;
}

export interface StreamOptions {
  account: Account;
  host: StreamHost;
  openSocket?: (url: string) => StreamSocket;
  random?: () => number;
}

const FATAL = new Map<RealtimeCloseCode, string>([
  [RealtimeCloseCode.AUTHENTICATION_REQUIRED, "Chatto rejected the bot's key"],
  [RealtimeCloseCode.SESSION_TERMINATED, "Chatto ended the session of the bot's key"],
  [RealtimeCloseCode.UNSUPPORTED_PROTOCOL, "This Chatto version is not supported"],
]);

export class NotificationStream {
  readonly #options: Required<StreamOptions>;
  #socket: StreamSocket | undefined;
  #timer: NodeJS.Timeout | undefined;
  #failures = 0;

  constructor(options: StreamOptions) {
    this.#options = { openSocket: url => new WebSocket(url), random: Math.random, ...options };
  }

  start(): void {
    this.stop();
    this.#failures = 0;
    this.#connect();
  }

  stop(): void {
    clearTimeout(this.#timer);
    const socket = this.#socket;
    this.#socket = undefined;
    socket?.close();
  }

  #connect(): void {
    const { account, host, openSocket } = this.#options;
    host.stateChanged({ status: "connecting" });
    const socket = openSocket(`${account.serverUrl.replace(/^http/, "ws")}/api/realtime`);
    socket.binaryType = "arraybuffer";
    this.#socket = socket;
    this.#expectActivity();
    const whileCurrent = (handle: (event: Event) => void) => (event: Event) => { if (this.#socket === socket) { handle(event); } };
    socket.addEventListener("open", whileCurrent(() => socket.send(new Uint8Array(new RealtimeSubscribe({
      protocolVersion: PROTOCOL_VERSION, bearerToken: account.apiKey, initialState: RealtimeInitialState.LIVE_ONLY,
    }).toBinary()))));
    socket.addEventListener("message", whileCurrent(event => this.#receive((event as MessageEvent<ArrayBuffer>).data)));
    socket.addEventListener("close", whileCurrent(() => this.#reconnect("The connection to Chatto was lost")));
  }

  #receive(data: ArrayBuffer): void {
    let frame: RealtimeServerFrame["frame"];
    try {
      ({ frame } = RealtimeServerFrame.fromBinary(new Uint8Array(data)));
    } catch {
      this.#reconnect("Chatto sent something unreadable");
      return;
    }
    this.#expectActivity();
    if (frame.case === "close") { this.#closedByServer(frame.value); }
    if (frame.case === "event" && frame.value.event.case === "notificationOccurrencesChanged") { this.#options.host.notificationsChanged(); }
    if (frame.case === "caughtUp") {
      this.#failures = 0;
      this.#options.host.stateChanged({ status: "connected" });
      this.#options.host.notificationsChanged();
    }
  }

  #closedByServer({ code, message, retryAfter }: RealtimeClose): void {
    const reason = FATAL.get(code);
    if (reason) {
      this.stop();
      this.#options.host.stateChanged({ status: "stopped", reason });
      return;
    }
    this.#reconnect(message || "Chatto closed the connection", Number(retryAfter?.seconds ?? 0n) * 1_000);
  }

  #expectActivity(): void {
    clearTimeout(this.#timer);
    this.#timer = setTimeout(() => this.#reconnect("Chatto stopped responding"), SILENCE_MS);
  }

  #reconnect(reason: string, shortestDelayMs = 0): void {
    this.stop();
    const delay = Math.min(LONGEST_DELAY_MS, FIRST_DELAY_MS * 2 ** this.#failures++);
    const jittered = delay * (0.5 + this.#options.random() / 2);
    this.#options.host.stateChanged({ status: "waiting", reason });
    this.#timer = setTimeout(() => this.#connect(), Math.max(shortestDelayMs, jittered));
  }
}

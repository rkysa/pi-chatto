import type { InboxMessage, PushResult } from "@ranalubis/pi-inbox/contract";
import type { Account } from "./account.ts";
import { ChattoServer } from "./chatto-server.ts";
import { Delivery } from "./delivery.ts";
import { NotificationStream, type StreamState } from "./notification-stream.ts";

export interface ConnectionStatus {
  stream: StreamState;
  /** Set while messages cannot be fetched or stored. */
  problem: string | undefined;
}

export interface ConnectionHost {
  push(message: InboxMessage): PushResult;
  updated(): void;
}

export interface Connection {
  start(): void;
  stop(): void;
  status(): ConnectionStatus;
  markRead(notificationId: string): Promise<void>;
}

export class ChattoConnection implements Connection {
  readonly #server: ChattoServer;
  readonly #stream: NotificationStream;
  readonly #delivery: Delivery;
  #status: ConnectionStatus = { stream: { status: "connecting" }, problem: undefined };

  constructor(account: Account, host: ConnectionHost) {
    const update = (changes: Partial<ConnectionStatus>) => {
      this.#status = { ...this.#status, ...changes };
      host.updated();
    };
    this.#server = new ChattoServer(account);
    this.#delivery = new Delivery({
      server: this.#server,
      serverUrl: account.serverUrl,
      push: message => host.push(message),
      problem: problem => update({ problem }),
    });
    this.#stream = new NotificationStream({
      account,
      host: { stateChanged: stream => update({ stream }), notificationsChanged: () => this.#delivery.request() },
    });
  }

  start(): void {
    this.#stream.start();
  }

  stop(): void {
    this.#stream.stop();
    this.#delivery.stop();
  }

  status(): ConnectionStatus {
    return this.#status;
  }

  markRead(notificationId: string): Promise<void> {
    return this.#server.markRead(notificationId);
  }
}

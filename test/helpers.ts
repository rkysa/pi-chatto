import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { TestContext } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { Timestamp } from "@bufbuild/protobuf";
import { NotificationOccurrence } from "@chatto/client/types";
import { createJiti } from "jiti";

export function nth<T>(list: ArrayLike<T> | undefined, index: number): T {
  const item = list?.[index];
  assert.ok(item !== undefined, `expected an item at index ${index}`);
  return item;
}

/** Node does not run TypeScript from node_modules, so pi's own loader is used. */
export function inboxContract(): Promise<typeof import("@ranalubis/pi-inbox/contract")> {
  return createJiti(import.meta.url, { moduleCache: false }).import("@ranalubis/pi-inbox/contract");
}

export function tempDir(t: TestContext): string {
  const dir = mkdtempSync(join(tmpdir(), "pi-chatto-test-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

export async function until(condition: () => boolean, timeoutMs = 8_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!condition()) {
    if (Date.now() > deadline) { throw new Error("timed out waiting for a condition"); }
    await sleep(10);
  }
}

export type SignalCase = NonNullable<NonNullable<NotificationOccurrence["signal"]>["kind"]["case"]>;

export interface OccurrenceOptions {
  signal?: SignalCase;
  unread?: boolean;
  minute?: number;
  threadRoot?: string;
  sender?: { login: string; displayName: string; bot?: boolean } | null;
  room?: { id: string; name: string };
}

export function occurrence(id: string, options: OccurrenceOptions = {}): NotificationOccurrence {
  const { signal = "directMentionReceived", unread = true, minute = 0, threadRoot, room = { id: "R1", name: "general" } } = options;
  const sender = options.sender === undefined ? { login: "ana", displayName: "Ana" } : options.sender;
  const message = { room, eventId: `M-${id}`, ...(threadRoot ? { threadRootEventId: threadRoot } : {}) };
  return new NotificationOccurrence({
    id,
    unread,
    createdAt: Timestamp.fromDate(new Date(Date.UTC(2026, 11, 28, 10, minute))),
    ...(sender ? { actor: { id: `U-${sender.login}`, login: sender.login, displayName: sender.displayName, ...(sender.bot ? { bot: { ownerUserId: "U-olga" } } : {}) } } : {}),
    signal: { kind: { case: signal, value: { message } } as never },
  });
}

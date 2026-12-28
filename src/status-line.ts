import type { ConnectionStatus } from "./connection.ts";

export function statusLine({ stream, problem }: ConnectionStatus): string {
  switch (stream.status) {
    case "connecting": return "chatto: connecting";
    case "waiting": return "chatto: offline, trying again";
    case "stopped": return `chatto: ${stream.reason}`;
    case "connected": return problem ? `chatto: ${problem}` : "chatto";
  }
}

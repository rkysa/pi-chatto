import { tmpdir } from "node:os";
import { getAgentDir, type ExtensionAPI, type ExtensionContext } from "@earendil-works/pi-coding-agent";
import type { ChangedEvent, InboxMessage, PushRequest, PushResult, ReadyEvent } from "@ranalubis/pi-inbox/contract";
import type { Account } from "./account.ts";
import { completeAction, parseAction, runAction, USAGE } from "./command.ts";
import { FileDesk } from "./file-desk.ts";
import { ChattoFileServer, type FileServer } from "./file-server.ts";
import { registerFileTools, setFileToolsActive } from "./file-tools.ts";
import { ChattoSession } from "./session.ts";

const STATUS_KEY = "chatto";
/** Not "chatto": a server of that name in the user's mcp.json would win, and the agent would post as the user. */
const MCP_NAME = "chatto_bot";
const MCP_DESCRIPTION =
  "Chatto chat server, acting as this project's bot. To answer an inbox message with source chatto, call post_message with the fields of its ref and your reply as body. Files are handled by the separate chatto_*_files tools.";

export default function chatto(pi: ExtensionAPI): void {
  let ui: ExtensionContext["ui"] | undefined;
  let fileServer: FileServer | undefined;
  const desk = new FileDesk({ server: () => fileServer, temporaryRoot: tmpdir() });

  function push(message: InboxMessage): PushResult {
    let result: PushResult = { status: "closed" };
    const request: PushRequest = { message, ack: answer => { result = answer; } };
    pi.events.emit("inbox:push", request);
    return result;
  }

  function offerTools(account: Account | undefined): void {
    fileServer = account && new ChattoFileServer(account);
    setFileToolsActive(pi, account !== undefined);
    if (!account) { pi.unregisterMcpServer(MCP_NAME); return; }
    pi.registerMcpServer(MCP_NAME, {
      url: `${account.serverUrl}/mcp`,
      headers: { Authorization: `Bearer ${account.apiKey}` },
      description: MCP_DESCRIPTION,
    });
  }

  const session = new ChattoSession({
    agentDir: getAgentDir(),
    host: {
      push,
      offerTools,
      setStatus: text => ui?.setStatus(STATUS_KEY, text),
      error: text => ui?.notify(text, "error"),
    },
  });

  pi.events.on("inbox:ready", data => session.inboxReady((data as ReadyEvent).projectRoot));
  pi.events.on("inbox:closed", () => session.inboxClosed());
  pi.events.on("inbox:changed", data => { void session.changed(data as ChangedEvent); });

  pi.on("session_start", (_event, ctx) => {
    ui = ctx.ui;
    session.showStatus();
  });
  pi.on("session_shutdown", () => {
    session.inboxClosed();
    desk.clear();
  });

  registerFileTools(pi, desk);

  pi.registerCommand("chatto", {
    description: "Connect this project's Chatto bot to the inbox",
    getArgumentCompletions: completeAction,
    handler: async (args, ctx) => {
      const action = parseAction(args);
      if (!action) { ctx.ui.notify(USAGE, "warning"); return; }
      await runAction(action, ctx, session);
    },
  });
}

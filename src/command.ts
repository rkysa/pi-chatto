import type { ExtensionCommandContext } from "@earendil-works/pi-coding-agent";
import type { AutocompleteItem } from "@earendil-works/pi-tui";
import { serverOrigin, type Account } from "./account.ts";
import { ChattoServer, describeError } from "./chatto-server.ts";
import { SecretPrompt } from "./secret-prompt.ts";
import { NO_INBOX, type ChattoSession } from "./session.ts";
import { statusLine } from "./status-line.ts";

export type ChattoAction = "status" | "setup" | "connect" | "disconnect" | "forget";

const DESCRIPTIONS = new Map<ChattoAction, string>([
  ["status", "Show which bot is connected"],
  ["setup", "Set the server address and the bot's key for this project"],
  ["connect", "Connect again with the saved key"],
  ["disconnect", "Stop receiving Chatto messages in this session"],
  ["forget", "Delete the saved key"],
]);

export const USAGE = `Use /chatto ${[...DESCRIPTIONS.keys()].join(" | ")}`;

export function parseAction(args: string): ChattoAction | undefined {
  const word = args.trim().toLowerCase() || "status";
  return [...DESCRIPTIONS.keys()].find(action => action === word);
}

export function completeAction(prefix: string): AutocompleteItem[] | null {
  const typed = prefix.trim().toLowerCase();
  const items = [...DESCRIPTIONS].filter(([action]) => action.startsWith(typed)).map(([value, description]) => ({ value, label: value, description }));
  return items.length > 0 ? items : null;
}

const askForKey = (ctx: ExtensionCommandContext, serverUrl: string): Promise<string | undefined> =>
  ctx.ui.custom<string | undefined>((tui, theme, _keybindings, done) => new SecretPrompt({
    title: `Bot key for ${serverUrl}`, theme, done, requestRender: () => tui.requestRender(),
  }));

function savedServerUrl(session: ChattoSession): string | undefined {
  try {
    return session.savedAccount()?.serverUrl;
  } catch {
    return undefined;
  }
}

async function askForAccount(ctx: ExtensionCommandContext, session: ChattoSession): Promise<Account | undefined> {
  const saved = savedServerUrl(session);
  const address = await ctx.ui.input(saved ? `Chatto address (empty keeps ${saved})` : "Chatto address", saved ?? "https://chat.example.com");
  if (address === undefined || !(address.trim() || saved)) { return undefined; }
  const serverUrl = serverOrigin(address.trim() || saved!);
  const apiKey = (await askForKey(ctx, serverUrl))?.trim();
  return apiKey ? { serverUrl, apiKey } : undefined;
}

async function setup(ctx: ExtensionCommandContext, session: ChattoSession): Promise<string> {
  const { projectRoot } = session;
  if (projectRoot === undefined) { throw new Error(NO_INBOX); }
  const account = await askForAccount(ctx, session);
  if (!account) { return "Nothing was changed."; }
  const { login } = await new ChattoServer(account).bot();
  session.useAccount(account, projectRoot);
  return `Connected as @${login}. Direct messages, mentions and replies to it now arrive in the inbox.\nThe key is saved in ${session.accountPath}, readable only by you.`;
}

async function describeStatus(session: ChattoSession): Promise<string> {
  if (session.projectRoot === undefined) { return NO_INBOX; }
  const account = session.savedAccount();
  if (!account) { return "No bot is set up for this project. Use /chatto setup."; }
  const status = session.status();
  if (!status) { return `Not connected to ${account.serverUrl}. Use /chatto connect.`; }
  const { login } = await new ChattoServer(account).bot();
  return `@${login} on ${account.serverUrl}\n${statusLine(status)}`;
}

function perform(action: ChattoAction, ctx: ExtensionCommandContext, session: ChattoSession): string | Promise<string> {
  switch (action) {
    case "status": return describeStatus(session);
    case "setup": return setup(ctx, session);
    case "connect":
      if (session.projectRoot === undefined) { return NO_INBOX; }
      return session.connect() === "connected" ? "Connecting to Chatto." : "No bot is set up for this project. Use /chatto setup.";
    case "disconnect": return session.disconnect() ? "Disconnected from Chatto. Messages wait there until you connect again." : "Chatto was not connected.";
    case "forget": return session.forget() ? "The key was deleted from this computer. Revoke it in Chatto if you no longer need it." : "No key was saved.";
  }
}

export async function runAction(action: ChattoAction, ctx: ExtensionCommandContext, session: ChattoSession): Promise<void> {
  try {
    ctx.ui.notify(await perform(action, ctx, session), "info");
  } catch (error) {
    ctx.ui.notify(describeError(error), "error");
  }
}

export const BOT_MESSAGE_LIMIT = 20;

export interface Person {
  login: string;
  displayName: string;
}

export interface ThreadEntry {
  id: string;
  fromBot: boolean;
  sender?: Person;
  text?: string;
}

export interface BotRun {
  count: number;
  firstPerson?: Person;
  closestPerson?: Person;
}

const MENTION = /@([A-Za-z0-9_-]+(?:\.[A-Za-z0-9_-]+)*)/g;
/** What Chatto accepts as a login, up to its default maximum length of 64. */
const LOGIN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,62}[A-Za-z0-9_-]$/;
const FENCE = /^ {0,3}(`{3,}(?=[^`]*$)|~{3,})/;
const INLINE_CODE = /(?<!`)(`+)(?!`).*?(?<!`)\1(?!`)/g;

function closesFence(line: string, fence: string): boolean {
  const marker = FENCE.exec(line)?.[1];
  return marker !== undefined && marker.startsWith(fence) && line.trim() === marker;
}

function stripCode(text: string): string {
  const lines: string[] = [];
  let fence: string | undefined;
  for (const line of text.split("\n")) {
    if (fence) {
      if (closesFence(line, fence)) { fence = undefined; }
      continue;
    }
    fence = FENCE.exec(line)?.[1];
    if (fence) { continue; }
    lines.push(line.replace(INLINE_CODE, ""));
  }
  return lines.join("\n");
}

export function mentionsBot(text: string, logins: readonly string[]): boolean {
  const wanted = new Set(logins.map(login => login.toLowerCase()));
  for (const match of stripCode(text).matchAll(MENTION)) {
    if (wanted.has(match[1]!.toLowerCase())) { return true; }
  }
  return false;
}

/** Counts the target, which Chatto reported as a mention, and the bot messages before it that mention a bot. */
export function botRun(entries: readonly ThreadEntry[], targetId: string, selfLogin?: string): BotRun | undefined {
  const targetIndex = entries.findIndex(entry => entry.id === targetId);
  if (targetIndex < 0) { return undefined; }
  const logins = entries
    .filter(entry => entry.fromBot && entry.sender?.login)
    .map(entry => entry.sender!.login);
  if (selfLogin) { logins.push(selfLogin); }

  let count = 1;
  let runStart = targetIndex;
  for (let index = targetIndex - 1; index >= 0; index--) {
    const entry = entries[index]!;
    if (!entry.fromBot) { break; }
    if (mentionsBot(entry.text ?? "", logins)) {
      count++;
      runStart = index;
    }
  }
  const people = entries.slice(0, runStart).filter(entry => !entry.fromBot && entry.sender?.login).map(entry => entry.sender!);
  const firstPerson = people[0];
  const closestPerson = people.at(-1);
  return {
    count,
    ...(firstPerson ? { firstPerson } : {}),
    ...(closestPerson ? { closestPerson } : {}),
  };
}

function statusRequest(person: Person | undefined): string {
  const post = "Post the status and what is still unsolved in this thread";
  if (!person) { return `${post}. No person wrote before the bots.`; }
  return LOGIN.test(person.login)
    ? `${post}, and mention this account: @${person.login}`
    : `${post}, and mention the person who wrote last before the bots.`;
}

/** The agent sees this outside the untrusted text, so it must not contain any other text from Chatto. */
export function pauseNote(person: Person | undefined): string {
  return [
    `Bots have mentioned each other ${BOT_MESSAGE_LIMIT} times in a row without a person writing, which is the limit.`,
    "Do not reply to the other bot.",
    "Wait for a person to reply and mention the next bot before continuing.",
    statusRequest(person),
  ].join(" ");
}

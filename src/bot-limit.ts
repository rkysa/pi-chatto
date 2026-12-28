export const BOT_MESSAGE_LIMIT = 20;

export interface Person {
  login: string;
  displayName: string;
}

export interface ThreadEntry {
  id: string;
  fromBot: boolean;
  sender?: Person;
}

export interface BotRun {
  count: number;
  firstPerson?: Person;
  nextBot?: Person;
}

/** Counts the consecutive bot messages ending at the target message. */
export function botRun(entries: readonly ThreadEntry[], targetId: string): BotRun | undefined {
  const targetIndex = entries.findIndex(entry => entry.id === targetId);
  if (targetIndex < 0) { return undefined; }
  const target = entries[targetIndex]!;
  let start = targetIndex;
  while (start > 0 && entries[start - 1]!.fromBot) { start--; }
  const firstPerson = entries.slice(0, start).find(entry => !entry.fromBot && entry.sender?.login)?.sender;
  let nextBot: Person | undefined;
  for (let index = targetIndex - 1; index >= start; index--) {
    const entry = entries[index]!;
    if (entry.fromBot && entry.sender?.login && entry.sender.login !== target.sender?.login) {
      nextBot = entry.sender;
      break;
    }
  }
  return {
    count: target.fromBot ? targetIndex - start + 1 : 0,
    ...(firstPerson ? { firstPerson } : {}),
    ...(nextBot ? { nextBot } : {}),
  };
}

export function pauseNote(person: Person | undefined): string {
  const resume = person
    ? `Post the status and what is still unsolved in this thread and mention @${person.login}.`
    : "No person has written in this thread yet; post the status and what is still unsolved in this thread.";
  return [
    `This thread has reached the limit of ${BOT_MESSAGE_LIMIT} consecutive bot messages.`,
    "Do not reply to the other bot.",
    resume,
    "Wait for a person to reply and mention the next bot before continuing.",
  ].join(" ");
}

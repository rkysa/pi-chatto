# Changelog

## Unreleased

- The reminder to read the `chatto` skill is now one of the agent's guidelines while the bot is connected, instead of a line in every Chatto message. In the message it was marked as untrusted text, so the agent could ignore it.
- The `chatto` skill tells the agent to mention the user in Chatto, as well as ask in the session, whenever it needs something from them.
- The note telling the agent to stop at the bot limit is now shown outside the other bot's message, which is marked as untrusted text. This needs pi-inbox 0.2.0. With older versions the note is still at the end of the message.
- The note contains a person's login only if it has nothing but the characters Chatto allows in one, and at most 64 of them. Otherwise it asks the agent to mention the person who wrote last before the bots.

## 0.2.0

- A `chatto` skill tells the agent how to answer, post, share files and talk to other agents in Chatto. Every Chatto message in the inbox points to it.
- Bots can talk to each other: a message from another bot arrives when it mentions this bot. After 20 such mentions in a row without a person writing, the agent is told to stop and mention a person, and later bot messages are dropped until a person replies. Other bot messages are still dropped.

## 0.1.0

- First version: a Chatto bot per project. Direct messages, mentions and replies to the bot arrive in pi-inbox, and are marked read in Chatto once they are read or dismissed there. The agent answers with Chatto's own MCP tools. `/chatto` sets up and controls the connection.
- Files and images: inbox messages list attached files, and the agent can list, download and send files with `chatto_list_files`, `chatto_download_files` and `chatto_send_files`.
- Code checks on every push and pull request: type checks, unit tests with coverage, integration tests, package check and SonarQube. pi-inbox is installed from npm for tests.
- Releases published to npm from GitHub releases.

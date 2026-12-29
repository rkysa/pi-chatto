# pi-chatto

Connects a [Chatto](https://chatto.run) bot to the [pi](https://pi.dev) coding agent. Direct messages, mentions and replies to the bot arrive in [pi-inbox](https://github.com/rkysa/pi-inbox), which wakes the agent when it is idle. The agent answers with the tools of Chatto's own MCP server, and can open and send files and images.

## Install

Both packages come from npm:

```bash
pi install npm:@ranalubis/pi-inbox
pi install npm:@ranalubis/pi-chatto
```

Use pi-inbox 0.2.0 or later. Older versions still work, but there the note about the [bot limit](#how-it-behaves) is part of the message, which is marked as untrusted text, so the agent may ignore it.

## Set up a bot

Use one bot per project, and connect it on one computer at a time.

1. In Chatto, create a bot, copy its API key, and add it to the rooms it should work in. Allow it:
   - in each of those rooms: `message.post`, and `message.read-interactions` (messages meant for the bot) or `message.read` (every message; recommended so the bot can count the full thread history for the bot-message limit)
   - for direct messages: `message.read` and `message.post`
   - to send files: also `message.attach`, in both places
2. Start pi in the project's primary checkout. This session must own the inbox.
3. Run `/chatto setup` and enter the server address and the key. The key is hidden while you type.

The key is checked before it is saved. A person's own API key is refused. It is stored in `~/.pi/agent/chatto/<project>-<hash>/account.json`, outside the repository and readable only by you.

The server must have MCP turned on (`CHATTO_MCP_ENABLED=true`), and `/api` and `/mcp` must be reachable without a browser login. Without MCP, messages still arrive but the agent cannot answer.

With only `message.read-interactions`, Chatto may show a bot thread history only when the bot has a relationship with that thread. A bot message whose history cannot be read is dropped rather than risk a bot loop; `message.read` avoids that. For top-level mentions, Chatto leaves out people's messages that do not involve the bot, so they cannot reset the count and the bot may pause earlier than one with `message.read`.

## Commands

| Command | What it does |
|---|---|
| `/chatto` | Show which bot is connected |
| `/chatto setup` | Set the server address and the bot's key |
| `/chatto connect` | Connect again with the saved key |
| `/chatto disconnect` | Stop receiving messages in this session |
| `/chatto forget` | Delete the saved key from this computer |

## Files and images

An inbox message lists the files attached to it. Chatto's MCP server does not handle files, so the agent gets three extra tools while the bot is connected:

| Tool | What it does |
|---|---|
| `chatto_list_files` | List the latest files in a room or thread, such as a screenshot posted before the bot was mentioned |
| `chatto_download_files` | Save a message's files to a private temporary folder, where pi can open them and view images |
| `chatto_send_files` | Send up to 10 files as one message, with optional text |

Downloads can be up to 100 MB per file and are deleted when the session ends. The Chatto server sets the limit for sending, 25 MB by default. A bot with only `message.read-interactions` sees files in conversations it is part of, not everything in the room.

## Skill

The package includes a `chatto` skill that tells the agent how to work in Chatto: answering in the thread, when to post without being asked, sharing files, and talking to other projects' agents. While the bot is connected, the agent's guidelines tell it to read the skill before it answers or posts in Chatto. The rules are defaults, so your own instructions and the project's `AGENTS.md` override them. Use `/skill:chatto` to load it yourself, and `pi config` to turn it off.

## How it behaves

- **It follows the inbox.** Only the session that owns the project's inbox connects. After `/inbox take`, the new owner connects and the old one disconnects.
- **Nothing is missed.** On every connection it first fetches the bot's unread notifications, so messages sent while pi was closed still arrive.
- **Read means read.** A message is marked read in Chatto when it is read or dismissed in the inbox, not when it arrives. Marking it unread in the inbox does not change Chatto, which cannot undo a read.
- **It reconnects by itself**, waiting up to a minute between attempts. It stops if Chatto rejects the key.
- **Only messages meant for the bot arrive.** Role mentions, `@here`, `@all` and reactions are ignored. A message from another bot arrives only when it directly mentions this bot. Direct messages, replies without a mention and followed-thread activity from other bots are dropped.
- **Bots stop after 20 mentions in a row.** Bot messages that mention a bot count, and a person's message resets the count. Threads are counted separately, and so are a room's top-level messages. The 20th message arrives with a note telling the agent to stop, post the status and mention a person. The agent sees the note outside the other bot's message, as coming from pi-chatto. Later bot messages are dropped until a person replies and mentions the next bot. A bot message is also dropped when the bot cannot read the history needed to count.

## Develop

```bash
npm install
npm run typecheck
npm run test:coverage
npm run test:integration
npm pack --dry-run
```

Unit tests run with coverage, and the integration tests load the published pi-inbox package through pi's extension loader, as pi does. The integration tests run a real pi session with a scripted model. The ones that need Chatto are skipped unless these variables are set. **Use a throwaway server**, because the tests post messages:

| Variable | Value |
|---|---|
| `CHATTO_URL` | Address of a server with MCP turned on |
| `CHATTO_BOT_KEY` | API key of a bot that has the permissions above, including `message.attach` |
| `CHATTO_SECOND_BOT_KEY` | API key of a second bot with only `message.post` and `message.read-interactions` in that room; enables the bot-to-bot mention and bot limit tests |
| `CHATTO_ROOM` | ID of a room with both the bot and the person in it |
| `CHATTO_LOGIN`, `CHATTO_PASSWORD` | A person who may write in that room and to the bot |

### Releasing

Publish a GitHub release from `main` with a tag such as `v0.2.0`. `.github/workflows/release.yml` runs the tests and publishes that version to npm. The version always comes from the tag; the one in `package.json` is replaced during publishing and does not need a bump. Pre-releases (`v0.2.0-beta.1`, or the pre-release checkbox) go to the npm `next` tag, so normal installs do not pick them up; `next` moves to the released version even if it is older. Stable versions are published without an explicit tag, and npm refuses one older than the newest on npm instead of making it `latest`.

npm accepts the workflow as a [trusted publisher](https://docs.npmjs.com/trusted-publishers), so there is no npm token to store or rotate. Trusted publishing can only be set up once the package exists on npm. For the first release, publish from a local checkout with `npm login` followed by `npm publish`, using your 2FA. Then, once, on npmjs.com under the package's **Settings → Trusted Publisher → GitHub Actions** (or with `npm trust github @ranalubis/pi-chatto --file release.yml --allow-publish`), choose organization `rkysa`, repository `pi-chatto`, workflow filename `release.yml`, no environment, and allow `npm publish`. npm drops this setup if nothing is published within 2 days of creating it. Use GitHub releases from then on.

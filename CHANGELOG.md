# Changelog

## 0.1.0

- First version: a Chatto bot per project. Direct messages, mentions and replies to the bot arrive in pi-inbox, and are marked read in Chatto once they are read or dismissed there. The agent answers with Chatto's own MCP tools. `/chatto` sets up and controls the connection.
- Files and images: inbox messages list attached files, and the agent can list, download and send files with `chatto_list_files`, `chatto_download_files` and `chatto_send_files`.
- Code checks on every push and pull request: type checks, unit tests with coverage, integration tests, package check and SonarQube. pi-inbox is installed from npm for tests.
- Releases published to npm from GitHub releases.

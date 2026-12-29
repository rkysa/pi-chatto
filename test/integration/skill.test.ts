import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readdirSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import { AccountFile, accountPath } from "../../src/account.ts";
import { nth, tempDir } from "../helpers.ts";
import { gitProject, startPi } from "./harness.ts";

const repository = fileURLToPath(new URL("../../", import.meta.url));

function unpackedPackage(t: TestContext): string {
  const folder = tempDir(t);
  execFileSync("npm", ["pack", "--ignore-scripts", "--pack-destination", folder], { cwd: repository, stdio: "pipe" });
  const archive = nth(readdirSync(folder), 0);
  execFileSync("tar", ["-xzf", archive], { cwd: folder });
  const root = join(folder, "package");
  symlinkSync(join(repository, "node_modules"), join(root, "node_modules"));
  return root;
}

test("npm pack includes the skill", () => {
  const output = execFileSync("npm", ["pack", "--dry-run", "--ignore-scripts", "--json"], { cwd: repository, encoding: "utf8", stdio: "pipe" });
  assert.ok(output.includes('"skills/chatto/SKILL.md"'));
});

test("the packaged extension offers the skill to the agent without warnings", async t => {
  const packageRoot = unpackedPackage(t);
  const { session, resourceLoader, notices, errors } = await startPi(t, { ...gitProject(t), packageRoot });
  const { skills, diagnostics } = resourceLoader.getSkills();
  assert.deepEqual(diagnostics, []);
  assert.deepEqual(resourceLoader.getExtensions().errors, []);
  const skill = skills.find(({ name }) => name === "chatto");
  assert.equal(skill?.filePath, join(packageRoot, "skills/chatto/SKILL.md"));
  assert.ok(session.systemPrompt.includes(skill.filePath), "the agent is told about the skill");
  await session.prompt("/chatto");
  assert.match(notices.at(-1) ?? "", /No bot is set up/);
  assert.deepEqual(errors, []);
});

test("the agent is told to read the skill only while the bot is connected", async t => {
  const project = gitProject(t);
  new AccountFile(accountPath(project.agentDir, project.cwd)).save({ serverUrl: "http://127.0.0.1:1", apiKey: "cht_BK_test" });
  const { session, status } = await startPi(t, project);
  const guideline = "- Before you answer a Chatto message or post in Chatto, read the `chatto` skill.";
  const told = () => session.systemPrompt.split("\n").includes(guideline);

  assert.equal(told(), true, "connected at start");
  await session.prompt("/chatto disconnect");
  assert.equal(status("chatto"), "chatto: off");
  assert.equal(told(), false, "disconnected");
  await session.prompt("/chatto connect");
  assert.equal(told(), true, "connected again");
  await session.prompt("/inbox release");
  assert.equal(told(), false, "the inbox was released");
});

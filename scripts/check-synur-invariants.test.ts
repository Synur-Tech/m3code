// @effect-diagnostics nodeBuiltinImport:off - Drives the real invariant script against git fixtures.
import * as NodeChildProcess from "node:child_process";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { describe, expect, it } from "vite-plus/test";

const script = NodePath.resolve(import.meta.dirname, "check-synur-invariants.sh");
const repositoryRoot = NodePath.resolve(import.meta.dirname, "..");

const compliantTree: Record<string, string> = {
  "packages/contracts/src/providerPolicy.ts":
    'export const DEFAULT_RUNTIME_MODE: RuntimeMode = "approval-required";\n',
  "packages/contracts/src/settings.ts": [
    "  allowAgentAutoEnableScheduledTasks: Schema.Boolean.pipe(",
    "    Schema.withDecodingDefault(Effect.succeed(false)),",
    "  ),",
    "  sanitizeProviderEnvironment: Schema.Boolean.pipe(",
    "    Schema.withDecodingDefault(Effect.succeed(true)),",
    "  ),",
    "",
  ].join("\n"),
  "apps/server/src/usage/cliproxyApi.ts": 'call("https://api.anthropic.com/api/oauth/usage");\n',
  "apps/server/src/inference/LocalEngineManager.ts":
    "spawn(a, b, { env: { ...process.env, ...env } });\n",
};

const checkTree = async (overrides: Record<string, string>) => {
  const tree = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "synur-invariants-"));
  try {
    for (const [path, contents] of Object.entries({ ...compliantTree, ...overrides })) {
      await NodeFSP.mkdir(NodePath.dirname(NodePath.join(tree, path)), { recursive: true });
      await NodeFSP.writeFile(NodePath.join(tree, path), contents);
    }
    NodeChildProcess.execFileSync("git", ["init", "-q"], { cwd: tree });
    NodeChildProcess.execFileSync("git", ["add", "-A"], { cwd: tree });
    return NodeChildProcess.spawnSync("bash", [script, tree], { encoding: "utf8" });
  } finally {
    await NodeFSP.rm(tree, { recursive: true, force: true });
  }
};

describe("check-synur-invariants.sh", () => {
  it("passes on this repository", () => {
    const result = NodeChildProcess.spawnSync("bash", [script, repositoryRoot], {
      encoding: "utf8",
    });
    expect(result.status, result.stdout + result.stderr).toBe(0);
  });

  it("passes on a compliant tree, ignoring comments and tests", async () => {
    const result = await checkTree({
      "apps/server/src/provider/claudeResetCredits.ts":
        " * Disabled to avoid reading Claude.ai OAuth tokens from `.credentials.json`.\n",
      "apps/server/src/provider/claude.test.ts": 'read(".credentials.json");\n',
      "apps/server/src/thing.test.ts": "spawn(a, b, { env: { ...process.env } });\n",
    });
    expect(result.status, result.stdout + result.stderr).toBe(0);
  });

  it.each([
    [
      "a full-access runtime default",
      {
        "packages/contracts/src/providerPolicy.ts":
          'export const DEFAULT_RUNTIME_MODE: RuntimeMode = "full-access";\n',
      },
      "DEFAULT_RUNTIME_MODE",
    ],
    ["the PR sweep workflow", { ".github/workflows/pr-sweep.yml": "name: sweep\n" }, "pr-sweep"],
    [
      "a Claude credentials read",
      { "apps/server/src/provider/scrape.ts": 'readFile(join(home, ".credentials.json"));\n' },
      "credentials",
    ],
    [
      "a Claude OAuth token field",
      { "packages/shared/src/token.ts": "const token = file.claudeAiOauth.accessToken;\n" },
      "credentials",
    ],
    [
      "the OAuth usage endpoint outside the allow-list",
      {
        "apps/server/src/usage/direct.ts": 'fetch("https://api.anthropic.com/api/oauth/usage");\n',
      },
      "oauth/usage",
    ],
    [
      "unsanitized provider environments by default",
      {
        "packages/contracts/src/settings.ts": compliantTree[
          "packages/contracts/src/settings.ts"
        ]!.replace("succeed(true)", "succeed(false)"),
      },
      "sanitizeProviderEnvironment",
    ],
    [
      "agent-enabled scheduled tasks by default",
      {
        "packages/contracts/src/settings.ts": compliantTree[
          "packages/contracts/src/settings.ts"
        ]!.replace("succeed(false)", "succeed(true)"),
      },
      "allowAgentAutoEnableScheduledTasks",
    ],
    [
      "a process.env spread in an unreviewed file",
      {
        "apps/server/src/provider/NewProvider.ts": "spawn(cli, [], { env: { ...process.env } });\n",
      },
      "apps/server/src/provider/NewProvider.ts",
    ],
    [
      "an extra process.env spread in a reviewed file",
      {
        "apps/server/src/inference/LocalEngineManager.ts":
          "spawn(a, b, { env: { ...process.env, ...env } });\n".repeat(3),
      },
      "apps/server/src/inference/LocalEngineManager.ts",
    ],
  ])("fails on %s", async (_name, overrides, message) => {
    const result = await checkTree(overrides);
    expect(result.status).toBe(1);
    expect(result.stdout).toContain(message);
  });
});

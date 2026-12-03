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
    "  sanitizeProviderEnvironment: Schema.optionalKey(Schema.Boolean),",
    "  allowOutOfWorkspaceFileReads: Schema.Boolean.pipe(",
    "    Schema.withDecodingDefault(Effect.succeed(false)),",
    "  ),",
    "  allowOutOfWorkspaceFileReads: Schema.optionalKey(Schema.Boolean),",
    "",
  ].join("\n"),
  "packages/shared/src/cliRelease.ts":
    'export const CLI_RELEASE_REPOSITORY = "Synur-Tech/m3code";\n',
  "apps/server/src/mcp/mcpEnvironmentReferences.ts":
    "export const expand = (lookup: (name: string) => string | undefined) => lookup;\n",
  "apps/server/src/usage/cliproxyApi.ts": 'call("https://api.anthropic.com/api/oauth/usage");\n',
  "apps/server/src/inference/LocalEngineManager.ts":
    "spawn(a, b, { env: { ...process.env, ...env } });\n",
  "packages/provider-cursor/src/server/CursorAgentSdkProcessRunner.ts":
    "const env = sanitizeHostEnvironment(hostEnvironment);\n",
};

const shells = ["bash", "/bin/bash"];

const git = (tree: string, args: ReadonlyArray<string>) =>
  NodeChildProcess.execFileSync("git", args, { cwd: tree, encoding: "utf8" });

const checkTree = async (
  shell: string,
  overrides: Record<string, string>,
  afterStaging: (tree: string) => Promise<void> = async () => {},
) => {
  const tree = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "synur-invariants-"));
  try {
    for (const [path, contents] of Object.entries({ ...compliantTree, ...overrides })) {
      await NodeFSP.mkdir(NodePath.dirname(NodePath.join(tree, path)), { recursive: true });
      await NodeFSP.writeFile(NodePath.join(tree, path), contents);
    }
    git(tree, ["init", "-q"]);
    git(tree, ["add", "-A"]);
    await afterStaging(tree);
    return NodeChildProcess.spawnSync(shell, [script, tree], { encoding: "utf8" });
  } finally {
    await NodeFSP.rm(tree, { recursive: true, force: true });
  }
};

describe.each(shells)("check-synur-invariants.sh under %s", (shell) => {
  it("passes on this repository", () => {
    const result = NodeChildProcess.spawnSync(shell, [script, repositoryRoot], {
      encoding: "utf8",
    });
    expect(result.status, result.stdout + result.stderr).toBe(0);
  });

  it("passes on a compliant tree, ignoring comments and tests", async () => {
    const result = await checkTree(shell, {
      "apps/server/src/provider/claudeResetCredits.ts":
        " * Disabled to avoid reading Claude.ai OAuth tokens from `.credentials.json`.\n",
      "apps/server/src/provider/claude.test.ts": 'read(".credentials.json");\n',
      "apps/server/src/thing.test.ts": "spawn(a, b, { env: { ...process.env } });\n",
      "apps/server/src/provider/notes.ts": [
        "// reads `.credentials.json`",
        "/* claudeAiOauth */",
        "/**",
        " * `.credentials.json`",
        " */",
        "",
      ].join("\n"),
      "apps/server/src/config.ts": "resolve({ env: process.env.HOME });\n",
      "apps/server/src/paths.ts": "const path = env ?? process.env.PATH;\n",
      "apps/server/src/feed.ts": "const id = segment.comment.id;\n",
      "apps/server/src/ws.ts": "const flags = { otlpTracesEnabled: false };\n",
      "apps/server/src/analytics.test.ts": 'import posthog from "posthog-js";\n',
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
    [
      "a credentials read hidden from git grep by .gitattributes",
      {
        ".gitattributes": "*.ts -diff\n",
        "apps/server/src/provider/scrape.ts": 'readFile(join(home, ".credentials.json"));\n',
      },
      "credentials",
    ],
    [
      "a process.env spread in a non-ASCII file name",
      { "apps/server/src/\u00e9.ts": "spawn(cli, [], { env: { ...process.env } });\n" },
      "process.env",
    ],
    [
      "a credentials read after an inline block comment",
      { "apps/server/src/provider/scrape.ts": '/* x */ readFile(".credentials.json");\n' },
      "credentials",
    ],
    [
      "a credentials read after a closing block comment",
      { "apps/server/src/provider/scrape.ts": ' * x */ readFile(".credentials.json");\n' },
      "credentials",
    ],
    [
      "the full host environment passed as env",
      { "apps/server/src/provider/NewProvider.ts": "spawn(cli, [], { env: process.env });\n" },
      "apps/server/src/provider/NewProvider.ts",
    ],
    [
      "the full host environment copied with Object.assign",
      {
        "apps/server/src/provider/NewProvider.ts":
          "spawn(cli, [], { env: Object.assign({}, process.env) });\n",
      },
      "apps/server/src/provider/NewProvider.ts",
    ],
    [
      "a Cursor SDK runner that does not sanitize the host environment",
      {
        "packages/provider-cursor/src/server/CursorAgentSdkProcessRunner.ts":
          "const env = hostEnvironment;\n",
      },
      "sanitizeHostEnvironment",
    ],
    [
      "out-of-workspace file reads allowed by default",
      {
        "packages/contracts/src/settings.ts": compliantTree[
          "packages/contracts/src/settings.ts"
        ]!.replace(/(allowOutOfWorkspaceFileReads[^)]*succeed\()false/, "$1true"),
      },
      "allowOutOfWorkspaceFileReads",
    ],
    [
      "CLI releases from the upstream repository",
      {
        "packages/shared/src/cliRelease.ts":
          'export const CLI_RELEASE_REPOSITORY = "pingdotgg/t3code";\n',
      },
      "CLI_RELEASE_REPOSITORY",
    ],
    [
      "CLI releases from the previous fork's repository",
      {
        "packages/shared/src/cliRelease.ts":
          'export const CLI_RELEASE_REPOSITORY = "MiaAI-Lab/m3code";\n',
      },
      "CLI_RELEASE_REPOSITORY",
    ],
    [
      "MCP references expanded from the raw host environment",
      {
        "apps/server/src/mcp/mcpEnvironmentReferences.ts":
          "const environment = yield* HostProcess.Environment;\n",
      },
      "mcpEnvironmentReferences.ts",
    ],
    [
      "a telemetry SDK import",
      { "apps/web/src/analytics.ts": 'import posthog from "posthog-js";\n' },
      "telemetry",
    ],
    [
      "a telemetry SDK dependency",
      { "packages/shared/package.json": '{ "dependencies": { "@sentry/node": "1.0.0" } }\n' },
      "@sentry/node",
    ],
    [
      "a host environment fallback in an unreviewed file",
      {
        "apps/server/src/provider/NewProvider.ts":
          "spawn(cli, [], { env: env ?? process.env });\n",
      },
      "apps/server/src/provider/NewProvider.ts",
    ],
    [
      "a HostProcess.Environment spread in an unreviewed file",
      {
        "apps/server/src/provider/NewProvider.ts":
          "spawn(cli, [], { env: { ...(yield* HostProcess.Environment) } });\n",
      },
      "apps/server/src/provider/NewProvider.ts",
    ],
    [
      "a decoy settings default while the real default is unsanitized",
      {
        "packages/contracts/src/settings.ts": `${compliantTree[
          "packages/contracts/src/settings.ts"
        ]!.replace("succeed(true)", "succeed(false)")}const Decoy = Schema.Struct({
  sanitizeProviderEnvironment: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed(true))),
});
`,
      },
      "sanitizeProviderEnvironment",
    ],
  ])("fails on %s", async (_name, overrides, message) => {
    const result = await checkTree(shell, overrides);
    expect(result.status).toBe(1);
    expect(result.stdout).toContain(message);
  });

  it("checks committed content when .gitattributes re-encodes the checkout", async () => {
    const scrapePath = "apps/server/src/provider/scrape.ts";
    const result = await checkTree(
      shell,
      { [scrapePath]: 'readFile(join(home, ".credentials.json"));\n' },
      async (tree) => {
        await NodeFSP.writeFile(
          NodePath.join(tree, ".gitattributes"),
          "*.ts working-tree-encoding=UTF-16\n",
        );
        git(tree, ["add", ".gitattributes"]);
        for (const path of Object.keys(compliantTree).concat(scrapePath)) {
          await NodeFSP.rm(NodePath.join(tree, path));
        }
        git(tree, ["checkout", "--", "."]);
        const checkedOut = await NodeFSP.readFile(NodePath.join(tree, scrapePath));
        expect(checkedOut.includes(Buffer.from(".credentials.json"))).toBe(false);
      },
    );
    expect(result.status, result.stdout + result.stderr).toBe(1);
    expect(result.stdout).toContain("credentials");
    expect(result.stdout).not.toContain("DEFAULT_RUNTIME_MODE");
    expect(result.stdout).not.toContain("settings.ts");
    expect(result.stdout).not.toContain("sanitizeHostEnvironment");
    expect(result.stdout).not.toContain("CLI_RELEASE_REPOSITORY");
  });

  it("exits 2 when git grep cannot read a committed file", async () => {
    const result = await checkTree(shell, {}, async (tree) => {
      const blob = git(tree, ["rev-parse", ":apps/server/src/usage/cliproxyApi.ts"]).trim();
      await NodeFSP.rm(NodePath.join(tree, ".git", "objects", blob.slice(0, 2), blob.slice(2)));
    });
    expect(result.status, result.stdout + result.stderr).toBe(2);
    expect(result.stderr).toContain("git grep");
  });

  it("exits 2 when git grep fails on a corrupt index", async () => {
    const result = await checkTree(shell, {}, async (tree) => {
      await NodeFSP.writeFile(NodePath.join(tree, ".git", "index"), "not an index");
    });
    expect(result.status, result.stdout + result.stderr).toBe(2);
    expect(result.stderr).toContain("git grep failed with status 128");
  });
});

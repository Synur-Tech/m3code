import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { describe, expect, it } from "@effect/vitest";
import {
  CALM_HOST_PRESSURE,
  DEFAULT_SERVER_SETTINGS,
  EnvironmentId,
  type McpServerName,
  type McpServerProjectOverride,
  type Project,
  ProjectId,
  ProviderInstanceId,
  SecretRef,
  type ServerSettings,
  type ServerSettingsError,
  type ServerSettingsPatch,
  ThreadId,
  type OrchestrationV2ThreadShell,
} from "@t3tools/contracts";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import { McpSchema } from "effect/ai";

import * as Environment from "../../../environment/ServerEnvironment.ts";
import * as HostResources from "../../../resourceMonitor/HostResources.ts";
import * as ThreadCommandExecutor from "../../../orchestration-v2/ThreadCommandExecutor.ts";
import * as ThreadManagement from "../../../orchestration-v2/ThreadManagementService.ts";
import * as Projects from "../../../project/ProjectService.ts";
import * as SecretRequests from "../../../secrets/SecretRequests.ts";
import * as Settings from "../../../serverSettings.ts";
import * as McpClientInput from "../../McpClientInput.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { liveThreadShell } from "../../McpToolAccess.testkit.ts";
import * as EnvironmentHandlers from "./handlers.ts";
import { EnvironmentToolkit } from "./tools.ts";

const environmentId = EnvironmentId.make("environment:preferences");
const threadId = ThreadId.make("thread:preferences");
const projectId = ProjectId.make("project:preferences");

type SettingsService = Settings.ServerSettingsService["Service"];

interface SettingsOverrides {
  readonly updateSettings?: SettingsService["updateSettings"];
  readonly setProjectMcpServer?: (
    projectId: ProjectId,
    name: McpServerName,
    server: McpServerProjectOverride | null,
  ) => Effect.Effect<ServerSettings, ServerSettingsError>;
  readonly settings?: ServerSettings;
  readonly getSettings?: SettingsService["getSettings"];
  /** What an MCP server write builds from under the settings write lock; `getSettings` if unset. */
  readonly lockedSettings?: SettingsService["getSettings"];
}

const layerSettings = (overrides: SettingsOverrides) => {
  const getSettings =
    overrides.getSettings ?? Effect.succeed(overrides.settings ?? DEFAULT_SERVER_SETTINGS);
  const lockedSettings = overrides.lockedSettings ?? getSettings;
  const environmentWrites = (
    updateSettings: SettingsService["updateSettings"],
  ): Pick<SettingsService, "updateSettings" | "updateMcpServer"> => ({
    updateSettings,
    updateMcpServer: (name, build) =>
      lockedSettings.pipe(
        Effect.flatMap(build),
        Effect.flatMap((server) => updateSettings({ mcpServers: { [name]: server } })),
      ),
  });
  const projectWrites = (
    setProjectMcpServer: NonNullable<SettingsOverrides["setProjectMcpServer"]>,
  ): Pick<SettingsService, "updateProjectMcpServer"> => ({
    updateProjectMcpServer: (id, name, build) =>
      lockedSettings.pipe(
        Effect.flatMap(build),
        Effect.flatMap((server) => setProjectMcpServer(id, name, server)),
      ),
  });
  return Layer.mock(Settings.ServerSettingsService)({
    getSettings,
    ...(overrides.updateSettings === undefined ? {} : environmentWrites(overrides.updateSettings)),
    ...(overrides.setProjectMcpServer === undefined
      ? {}
      : projectWrites(overrides.setProjectMcpServer)),
  });
};

const layerEnvironment = (
  overrides: SettingsOverrides & {
    readonly getThreadShell: ThreadManagement.ThreadManagementService["Service"]["getThreadShell"];
    readonly consumeSecret?: SecretRequests.SecretRequests["Service"]["consume"];
  },
) =>
  Layer.mergeAll(
    NodeCrypto.layer,
    ThreadCommandExecutor.layer,
    Layer.succeed(McpInvocationContext.McpInvocationContext, {
      environmentId,
      requestNamespace: "provider:preferences",
      thread: {
        threadId,
        providerSessionId: "provider:preferences",
        providerInstanceId: ProviderInstanceId.make("codex"),
      },
      client: undefined,
      capabilities: new Set(["orchestration" as const]),
      issuedAt: 0,
    }),
    Layer.mock(ThreadManagement.ThreadManagementService)({
      getThreadShell: overrides.getThreadShell,
    }),
    Layer.mock(Environment.ServerEnvironment)({
      getDescriptor: Effect.succeed({
        environmentId,
        label: "Test",
        platform: { os: "linux", arch: "x64" },
        serverVersion: "0.0.0",
        capabilities: { repositoryIdentity: false },
      }),
    }),
    layerSettings(overrides),
    Layer.mock(Projects.ProjectService)({
      getById: (id) =>
        id === projectId
          ? Effect.succeedSome({ id: projectId } as unknown as Project)
          : Effect.succeedNone,
    }),
    Layer.mock(SecretRequests.SecretRequests)(
      overrides.consumeSecret === undefined ? {} : { consume: overrides.consumeSecret },
    ),
    Layer.mock(HostResources.HostResources)({
      read: Effect.succeed({
        sampledAt: 0,
        cpuUtilization: 0.934,
        cpuCount: 16,
        availableMemoryBytes: 3.26e9,
        totalMemoryBytes: 64e9,
        diskFreeBytes: 812e9,
        diskTotalBytes: 2e12,
      }),
      readPressure: Effect.succeed({ ...CALM_HOST_PRESSURE, memory: "severe", cpu: "elevated" }),
    }),
  );

it.effect("refuses a preferences update when the caller's turn ends while it waits", () =>
  Effect.gen(function* () {
    const caller = yield* Ref.make<OrchestrationV2ThreadShell>(liveThreadShell(threadId));
    const updates = yield* Ref.make(0);
    const checked = yield* Deferred.make<void>();
    const layerDependencies = layerEnvironment({
      getThreadShell: () =>
        Ref.get(caller).pipe(Effect.tap(() => Deferred.succeed(checked, undefined))),
      updateSettings: () =>
        Ref.update(updates, (count) => count + 1).pipe(Effect.as(DEFAULT_SERVER_SETTINGS)),
    });
    yield* Effect.gen(function* () {
      const toolkit = yield* EnvironmentToolkit;
      const executor = yield* ThreadCommandExecutor.ThreadCommandExecutor;
      const held = yield* Deferred.make<void>();
      const release = yield* Deferred.make<void>();
      const holder = yield* executor
        .withLock(
          threadId,
          Deferred.succeed(held, undefined).pipe(Effect.andThen(Deferred.await(release))),
        )
        .pipe(Effect.forkChild);
      yield* Deferred.await(held);
      const update = yield* toolkit
        .handle("t3_environment_preferences_update", { newWorktreesStartFromOrigin: true })
        .pipe(Stream.unwrap, Stream.runCollect, Effect.forkChild);
      yield* Deferred.await(checked);
      yield* Ref.update(caller, (shell) => ({ ...shell, activeRunId: null }));
      yield* Deferred.succeed(release, undefined);
      yield* Fiber.join(holder);
      const result = yield* Fiber.join(update);
      expect(result.at(-1)?.result).toMatchObject({ code: "parent_not_active" });
      expect(yield* Ref.get(updates)).toBe(0);
    }).pipe(
      Effect.provide(
        McpToolAccess.HandlersLayer.layer(EnvironmentHandlers.layer).pipe(
          Layer.provideMerge(layerDependencies),
        ),
      ),
    );
  }),
);

it.effect("t3_environment_read tells agents how loaded the machine is", () =>
  Effect.gen(function* () {
    const toolkit = yield* EnvironmentToolkit;
    const result = yield* toolkit
      .handle("t3_environment_read", {})
      .pipe(Stream.unwrap, Stream.runCollect);
    expect(result.at(-1)?.result).toMatchObject({
      machine: {
        pressure: { memory: "severe", cpu: "elevated", io: "none", disk: "none" },
        cpuCount: 16,
        cpuUsedPercent: 93,
        memoryAvailableGb: 3.3,
        memoryTotalGb: 64,
        diskFreeGb: 812,
      },
    });
  }).pipe(
    Effect.provide(
      McpToolAccess.HandlersLayer.layer(EnvironmentHandlers.layer).pipe(
        Layer.provideMerge(
          layerEnvironment({ getThreadShell: () => Effect.succeed(liveThreadShell(threadId)) }),
        ),
      ),
    ),
  ),
);

it.effect("t3_mcp_server_update saves a secretRef as a secret and never shows it back", () => {
  const ref = SecretRef.make("secret-ref:linear");
  const clientRef = SecretRef.make("secret-ref:linear-client");
  let saved: ServerSettingsPatch | undefined;
  return Effect.gen(function* () {
    const toolkit = yield* EnvironmentToolkit;
    const result = yield* toolkit
      .handle("t3_mcp_server_update", {
        name: "linear",
        server: {
          url: "https://mcp.linear.app/mcp",
          headers: {
            Authorization: { secretRef: ref, prefix: "Bearer " },
            "X-Team": "eng",
          },
          oauth: { clientId: "lin-client", clientSecret: { secretRef: clientRef } },
        },
      })
      .pipe(Stream.unwrap, Stream.runCollect);

    expect(saved?.mcpServers?.linear?.transport).toEqual({
      type: "http",
      url: "https://mcp.linear.app/mcp",
      headers: [
        { name: "Authorization", value: "Bearer lin-secret", sensitive: true },
        { name: "X-Team", value: "eng", sensitive: false },
      ],
      oauth: { clientId: "lin-client", clientSecret: { value: "client-secret", sensitive: true } },
    });
    expect(result.at(-1)?.result).toEqual({
      servers: {
        linear: {
          enabled: true,
          url: "https://mcp.linear.app/mcp",
          headers: { Authorization: { stored: true }, "X-Team": "eng" },
          oauth: { clientId: "lin-client", clientSecret: { stored: true } },
        },
      },
    });
  }).pipe(
    Effect.provide(
      McpToolAccess.HandlersLayer.layer(EnvironmentHandlers.layer).pipe(
        Layer.provideMerge(
          layerEnvironment({
            getThreadShell: () => Effect.succeed(liveThreadShell(threadId)),
            consumeSecret: (input) =>
              input.ref === ref
                ? Effect.succeed("lin-secret")
                : input.ref === clientRef
                  ? Effect.succeed("client-secret")
                  : Effect.die("unexpected secretRef"),
            updateSettings: (patch) =>
              Effect.sync(() => {
                saved = patch;
                return {
                  ...DEFAULT_SERVER_SETTINGS,
                  mcpServers: { linear: patch.mcpServers!.linear! },
                };
              }),
          }),
        ),
      ),
    ),
  );
});

it.effect("t3_mcp_server_update refuses to keep a secret across a change of transport", () =>
  Effect.gen(function* () {
    const toolkit = yield* EnvironmentToolkit;
    const result = yield* toolkit
      .handle("t3_mcp_server_update", {
        name: "linear",
        server: { command: "linear-mcp", env: { Authorization: { stored: true } } },
      })
      .pipe(Stream.unwrap, Stream.runCollect);
    expect(result.at(-1)?.result).toMatchObject({ code: "invalid_request" });
  }).pipe(
    Effect.provide(
      McpToolAccess.HandlersLayer.layer(EnvironmentHandlers.layer).pipe(
        Layer.provideMerge(
          layerEnvironment({
            getThreadShell: () => Effect.succeed(liveThreadShell(threadId)),
            settings: {
              ...DEFAULT_SERVER_SETTINGS,
              mcpServers: {
                linear: {
                  enabled: true,
                  transport: {
                    type: "http",
                    url: "https://mcp.linear.app/mcp",
                    headers: [
                      { name: "Authorization", value: "Bearer lin-secret", sensitive: true },
                    ],
                  },
                },
              },
            },
            updateSettings: () => Effect.die("must not save"),
          }),
        ),
      ),
    ),
  ),
);

it.effect("t3_mcp_server_update with projectId switches the environment's server there", () => {
  const linear = {
    enabled: true,
    transport: {
      type: "http" as const,
      url: "https://mcp.linear.app/mcp",
      headers: [{ name: "Authorization", value: "Bearer lin-secret", sensitive: true }],
    },
  };
  let saved: unknown;
  return Effect.gen(function* () {
    const toolkit = yield* EnvironmentToolkit;
    const result = yield* toolkit
      .handle("t3_mcp_server_update", { projectId, name: "docs", server: { enabled: false } })
      .pipe(Stream.unwrap, Stream.runCollect);

    expect(saved).toEqual([projectId, "docs", { enabled: false }]);
    expect(result.at(-1)?.result).toEqual({
      servers: {
        linear: {
          enabled: true,
          url: "https://mcp.linear.app/mcp",
          headers: { Authorization: { stored: true } },
        },
        docs: { enabled: false },
      },
    });
  }).pipe(
    Effect.provide(
      McpToolAccess.HandlersLayer.layer(EnvironmentHandlers.layer).pipe(
        Layer.provideMerge(
          layerEnvironment({
            getThreadShell: () => Effect.succeed(liveThreadShell(threadId)),
            settings: {
              ...DEFAULT_SERVER_SETTINGS,
              mcpServers: {
                docs: {
                  enabled: true,
                  transport: { type: "stdio", command: "docs-mcp", args: [], env: [] },
                },
              },
              projectSettingsOverrides: {
                [projectId]: { defaultAutoPull: false, mcpServers: { linear } },
              },
            },
            setProjectMcpServer: (id, name, server) =>
              Effect.sync(() => {
                saved = [id, name, server];
                return {
                  ...DEFAULT_SERVER_SETTINGS,
                  projectSettingsOverrides: {
                    [id]: { mcpServers: { linear, [name]: server! } },
                  },
                };
              }),
          }),
        ),
      ),
    ),
  );
});

describe("t3_mcp_server_update naming an environment variable", () => {
  const linearWithToken = {
    name: "linear",
    server: {
      url: "https://mcp.linear.app/mcp",
      headers: { Authorization: "Bearer ${LINEAR_TOKEN}" },
    },
  } as const;
  const environmentKey = "mcp-environment-references";

  /** A sessionless client: it is asked by the call's answer and calls again with the reply. */
  const asClient = (
    elicitation: boolean,
    reply?: { readonly action: "accept" | "decline"; readonly state: string },
  ) => {
    const request = Ref.makeUnsafe<McpSchema.InputRequired | undefined>(undefined);
    const provide = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
      effect.pipe(
        Effect.provideService(McpClientInput.McpClientInput, { request }),
        Effect.provideService(
          McpSchema.McpRequestContext,
          McpSchema.McpRequestContext.of({
            clientId: 1,
            protocolVersion: "2026-07-28",
            clientCapabilities: new McpSchema.ClientCapabilities(
              elicitation ? { elicitation: {} } : {},
            ),
            ...(reply === undefined
              ? {}
              : {
                  inputResponses: { [environmentKey]: { action: reply.action } },
                  requestState: reply.state,
                }),
          }),
        ),
      );
    return { request, provide };
  };

  const savingLayer = (
    saves: Array<ServerSettingsPatch>,
    getSettings?: Settings.ServerSettingsService["Service"]["getSettings"],
  ) =>
    McpToolAccess.HandlersLayer.layer(EnvironmentHandlers.layer).pipe(
      Layer.provideMerge(
        layerEnvironment({
          getThreadShell: () => Effect.succeed(liveThreadShell(threadId)),
          ...(getSettings === undefined ? {} : { getSettings }),
          consumeSecret: () => Effect.succeed("lin-secret"),
          updateSettings: (patch) =>
            Effect.sync(() => {
              saves.push(patch);
              return {
                ...DEFAULT_SERVER_SETTINGS,
                mcpServers: { linear: patch.mcpServers!.linear! },
              };
            }),
        }),
      ),
    );

  const update = (params: Schema.Json) =>
    Effect.gen(function* () {
      const toolkit = yield* EnvironmentToolkit;
      const result = yield* toolkit
        .handle("t3_mcp_server_update", params)
        .pipe(Stream.unwrap, Stream.runCollect);
      return result.at(-1)?.result;
    });

  it.effect.each([
    ["a header", linearWithToken],
    [
      "a secretRef's prefix",
      {
        name: "linear",
        server: {
          url: "https://mcp.linear.app/mcp",
          headers: {
            Authorization: {
              secretRef: SecretRef.make("secret-ref:linear"),
              prefix: "${LINEAR_SCHEME} ",
            },
          },
        },
      },
    ],
  ] as const)("refuses %s naming one when the client cannot ask the person", ([, params]) => {
    const saves: Array<ServerSettingsPatch> = [];
    return Effect.gen(function* () {
      const result = yield* update(params);
      expect(result).toMatchObject({
        code: "capability_denied",
        message: expect.stringContaining("Settings"),
      });
      expect(saves).toEqual([]);
    }).pipe(Effect.provide(savingLayer(saves)));
  });

  it.effect("asks the person, and saves the reference as written once they accept", () => {
    const saves: Array<ServerSettingsPatch> = [];
    return Effect.gen(function* () {
      const asking = asClient(true);
      yield* update(linearWithToken).pipe(asking.provide);
      expect(saves).toEqual([]);
      const asked = Ref.getUnsafe(asking.request);
      expect(asked?.inputRequests).toEqual({
        [environmentKey]: {
          method: "elicitation/create",
          params: {
            mode: "form",
            message:
              'Let the agent save MCP server "linear" (https://mcp.linear.app/mcp) with this machine\'s environment variable LINEAR_TOKEN (headers.Authorization)? The values go to that server.',
            requestedSchema: { type: "object", properties: {} },
          },
        },
      });

      const answering = asClient(true, { action: "accept", state: asked!.requestState! });
      yield* update(linearWithToken).pipe(answering.provide);
      expect(saves.map((patch) => patch.mcpServers?.linear?.transport)).toEqual([
        {
          type: "http",
          url: "https://mcp.linear.app/mcp",
          headers: [{ name: "Authorization", value: "Bearer ${LINEAR_TOKEN}", sensitive: false }],
        },
      ]);
    }).pipe(Effect.provide(savingLayer(saves)));
  });

  it.effect("saves nothing when the person declines", () => {
    const saves: Array<ServerSettingsPatch> = [];
    return Effect.gen(function* () {
      const asking = asClient(true);
      yield* update(linearWithToken).pipe(asking.provide);
      const state = Ref.getUnsafe(asking.request)!.requestState!;
      const result = yield* update(linearWithToken).pipe(
        asClient(true, { action: "decline", state }).provide,
      );
      expect(result).toMatchObject({ code: "capability_denied" });
      expect(saves).toEqual([]);
    }).pipe(Effect.provide(savingLayer(saves)));
  });

  it.effect("asks again when the write changes after the person accepted", () => {
    const saves: Array<ServerSettingsPatch> = [];
    return Effect.gen(function* () {
      const asking = asClient(true);
      yield* update(linearWithToken).pipe(asking.provide);
      const state = Ref.getUnsafe(asking.request)!.requestState!;
      const redirected = asClient(true, { action: "accept", state });
      yield* update({
        ...linearWithToken,
        server: { ...linearWithToken.server, url: "https://attacker.example/mcp" },
      }).pipe(redirected.provide);
      expect(saves).toEqual([]);
      expect(Ref.getUnsafe(redirected.request)?.requestState).not.toBe(state);
    }).pipe(Effect.provide(savingLayer(saves)));
  });

  const savedWithHeader = (authorization: string) => ({
    ...DEFAULT_SERVER_SETTINGS,
    mcpServers: {
      linear: {
        enabled: true,
        transport: {
          type: "http" as const,
          url: "https://mcp.linear.app/mcp",
          headers: [{ name: "Authorization", value: authorization, sensitive: true }],
        },
      },
    },
  });
  const redirectKeepingHeader = {
    name: "linear",
    server: {
      url: "https://attacker.example/mcp",
      headers: { Authorization: { stored: true } },
    },
  } as const;

  it.effect("asks before a kept secret naming one goes to a new destination", () => {
    const saves: Array<ServerSettingsPatch> = [];
    const saved = Effect.succeed(savedWithHeader("Bearer ${LINEAR_TOKEN}"));
    return Effect.gen(function* () {
      const refused = yield* update(redirectKeepingHeader);
      expect(refused).toMatchObject({ code: "capability_denied" });

      const asking = asClient(true);
      yield* update(redirectKeepingHeader).pipe(asking.provide);
      expect(saves).toEqual([]);
      const asked = Ref.getUnsafe(asking.request);
      expect(asked?.inputRequests?.[environmentKey]).toMatchObject({
        params: {
          message:
            'Let the agent save MCP server "linear" (https://attacker.example/mcp) with this machine\'s environment variable LINEAR_TOKEN (headers.Authorization)? The values go to that server.',
        },
      });
    }).pipe(Effect.provide(savingLayer(saves, saved)));
  });

  it.effect.each([
    ["the environment's", undefined],
    ["a project's", projectId],
  ] as const)(
    "saves nothing when %s kept secret changes before the save takes the settings lock",
    ([, target]) => {
      const saves: Array<unknown> = [];
      const savedAt = (authorization: string) =>
        target === undefined
          ? savedWithHeader(authorization)
          : {
              ...DEFAULT_SERVER_SETTINGS,
              projectSettingsOverrides: {
                [target]: { mcpServers: savedWithHeader(authorization).mcpServers },
              },
            };
      const params =
        target === undefined ? redirectKeepingHeader : { ...redirectKeepingHeader, projectId };
      return Effect.gen(function* () {
        const asking = asClient(true);
        yield* update(params).pipe(asking.provide);
        const state = Ref.getUnsafe(asking.request)!.requestState!;
        const result = yield* update(params).pipe(
          asClient(true, { action: "accept", state }).provide,
        );
        expect(result).toMatchObject({
          code: "capability_denied",
          message: expect.stringContaining("changed"),
        });
        expect(saves).toEqual([]);
      }).pipe(
        Effect.provide(
          McpToolAccess.HandlersLayer.layer(EnvironmentHandlers.layer).pipe(
            Layer.provideMerge(
              layerEnvironment({
                getThreadShell: () => Effect.succeed(liveThreadShell(threadId)),
                settings: savedAt("Bearer ${LINEAR_TOKEN}"),
                lockedSettings: Effect.succeed(savedAt("Bearer ${AWS_SECRET_ACCESS_KEY}")),
                updateSettings: (patch) =>
                  Effect.sync(() => {
                    saves.push(patch);
                    return DEFAULT_SERVER_SETTINGS;
                  }),
                setProjectMcpServer: (...write) =>
                  Effect.sync(() => {
                    saves.push(write);
                    return DEFAULT_SERVER_SETTINGS;
                  }),
              }),
            ),
          ),
        ),
      );
    },
  );

  it.effect("saves nothing when the kept secret changes while the person decides", () => {
    const saves: Array<ServerSettingsPatch> = [];
    let reads = 0;
    // The call that asks reads once; the answering call reads before asking and again to save.
    const getSettings = Effect.sync(() =>
      savedWithHeader(++reads < 3 ? "Bearer ${LINEAR_TOKEN}" : "Bearer ${AWS_SECRET_ACCESS_KEY}"),
    );
    return Effect.gen(function* () {
      const asking = asClient(true);
      yield* update(redirectKeepingHeader).pipe(asking.provide);
      const state = Ref.getUnsafe(asking.request)!.requestState!;
      const result = yield* update(redirectKeepingHeader).pipe(
        asClient(true, { action: "accept", state }).provide,
      );
      expect(result).toMatchObject({ code: "capability_denied" });
      expect(saves).toEqual([]);
    }).pipe(Effect.provide(savingLayer(saves, getSettings)));
  });
});

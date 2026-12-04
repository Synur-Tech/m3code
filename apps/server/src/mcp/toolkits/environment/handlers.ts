import {
  type McpServerConfig,
  type McpServerName,
  type McpServerProjectOverride,
  type McpServerVariable,
  OrchestratorMcpFailure,
  type ProjectId,
  type SecretRef,
  type ServerSettings,
} from "@t3tools/contracts";
import * as Digest from "effect/crypto/Digest";
import * as Effect from "effect/Effect";
import * as Hex from "effect/encoding/Hex";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Environment from "../../../environment/ServerEnvironment.ts";
import * as HostResources from "../../../resourceMonitor/HostResources.ts";
import * as ThreadCommandExecutor from "../../../orchestration-v2/ThreadCommandExecutor.ts";
import * as Project from "../../../project/ProjectService.ts";
import * as SecretRequests from "../../../secrets/SecretRequests.ts";
import * as Settings from "../../../serverSettings.ts";
import * as McpClientInput from "../../McpClientInput.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { referencedVariableNames } from "../../mcpEnvironmentReferences.ts";
import { readCaller, unavailable } from "../../threadAccess.ts";
import { EnvironmentToolkit } from "./tools.ts";

export function preferences(settings: ServerSettings) {
  const {
    defaultThreadEnvMode,
    newWorktreesStartFromOrigin,
    enableProviderUpdateChecks,
    backgroundActivity,
    sourceControlWritingStyle,
  } = settings;
  const characters = Array.from(sourceControlWritingStyle.customInstructions);
  return {
    defaultThreadEnvMode,
    newWorktreesStartFromOrigin,
    enableProviderUpdateChecks,
    backgroundActivity: { profile: backgroundActivity.profile },
    sourceControlWritingStyle: {
      ...sourceControlWritingStyle,
      customInstructions: characters.slice(0, 4000).join(""),
      truncated: characters.length > 4000,
    },
  };
}
type McpServerEntry = McpServerConfig | McpServerProjectOverride;

/** MCP servers as `t3_mcp_servers_read` shows them: a secret only as `{ stored }`. */
function mcpServersView(servers: { readonly [name: string]: McpServerEntry }) {
  const values = (variables: ReadonlyArray<McpServerVariable>) =>
    Object.fromEntries(
      variables.map((variable) => [
        variable.name,
        variable.sensitive ? { stored: variable.value !== "" } : variable.value,
      ]),
    );
  return {
    servers: Object.fromEntries(
      Object.entries(servers).map(([name, { enabled, transport }]) => [
        name,
        transport === undefined
          ? { enabled }
          : transport.type === "stdio"
            ? {
                enabled,
                command: transport.command,
                args: transport.args,
                env: values(transport.env),
              }
            : {
                enabled,
                url: transport.url,
                headers: values(transport.headers),
                ...(transport.oauth === undefined
                  ? {}
                  : {
                      oauth: {
                        clientId: transport.oauth.clientId,
                        ...(transport.oauth.clientSecret === undefined
                          ? {}
                          : {
                              clientSecret: transport.oauth.clientSecret.sensitive
                                ? { stored: transport.oauth.clientSecret.value !== "" }
                                : transport.oauth.clientSecret.value,
                            }),
                      },
                    }),
              },
      ]),
    ),
  };
}

type McpValue =
  | string
  | { readonly secretRef: SecretRef; readonly prefix?: string }
  | { readonly stored: true };
interface McpServerInput {
  readonly enabled?: boolean;
  readonly command?: string;
  readonly args?: ReadonlyArray<string>;
  readonly env?: { readonly [name: string]: McpValue };
  readonly url?: string;
  readonly headers?: { readonly [name: string]: McpValue };
  readonly oauth?: { readonly clientId: string; readonly clientSecret?: McpValue };
}
const invalid = (message: string) =>
  new OrchestratorMcpFailure({ code: "invalid_request", message });

const savedEntry = (
  settings: ServerSettings,
  projectId: ProjectId | undefined,
  name: McpServerName,
): McpServerEntry | undefined =>
  projectId === undefined
    ? settings.mcpServers[name]
    : settings.projectSettingsOverrides[projectId]?.mcpServers?.[name];

/**
 * The saved secrets a `{ stored: true }` keeps. The settings service stores each under its server,
 * transport kind (env, header or OAuth) and name, so one carries over only on the same transport.
 */
function retainedSecrets(server: McpServerInput, existing: McpServerEntry | undefined) {
  const transport = existing?.transport;
  const sameTransport =
    transport !== undefined && (server.command !== undefined) === (transport.type === "stdio");
  const variables = new Map(
    (!sameTransport ? [] : transport.type === "stdio" ? transport.env : transport.headers).flatMap(
      (variable) =>
        variable.sensitive && variable.value !== ""
          ? [[variable.name, variable.value] as const]
          : [],
    ),
  );
  const oauthSecret = transport?.type === "http" ? transport.oauth?.clientSecret : undefined;
  return {
    variables,
    oauthSecret:
      oauthSecret?.sensitive === true && oauthSecret.value !== "" ? oauthSecret.value : undefined,
  };
}

/** Each `${VAR}` the server is launched with, and the fields naming it, kept values included. */
function environmentReferences(server: McpServerInput, existing: McpServerEntry | undefined) {
  const retained = retainedSecrets(server, existing);
  const text = (value: McpValue | undefined, saved: string | undefined) =>
    value === undefined
      ? undefined
      : typeof value === "string"
        ? value
        : "secretRef" in value
          ? (value.prefix ?? "")
          : saved;
  const fields: ReadonlyArray<readonly [field: string, value: string | undefined]> = [
    ["command", server.command],
    ...(server.args ?? []).map((arg) => ["args", arg] as const),
    ...Object.entries(server.env ?? {}).map(
      ([name, value]) => [`env.${name}`, text(value, retained.variables.get(name))] as const,
    ),
    ["url", server.url],
    ...Object.entries(server.headers ?? {}).map(
      ([name, value]) => [`headers.${name}`, text(value, retained.variables.get(name))] as const,
    ),
    ["oauth.clientId", server.oauth?.clientId],
    ["oauth.clientSecret", text(server.oauth?.clientSecret, retained.oauthSecret)],
  ];
  const references = new Map<string, Set<string>>();
  for (const [field, value] of fields) {
    for (const name of referencedVariableNames([value ?? ""])) {
      references.set(name, (references.get(name) ?? new Set<string>()).add(field));
    }
  }
  return [...references].map(([name, named]) => ({ name, fields: [...named] }));
}

const ENVIRONMENT_REFERENCES_KEY = "mcp-environment-references";
const encodeJsonString = Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown));
const ENVIRONMENT_REFERENCES_REFUSED = {
  declined:
    "The person declined to give this MCP server environment variables from this machine. Nothing was saved.",
  unconfirmed:
    "M3 Code has no approval from the person for these environment variables. Nothing was saved. Call again to ask.",
  unavailable:
    "A `${VAR}` reference needs the person's approval, and this client cannot ask. Nothing was saved. Ask the person to add it in Settings, or pass the secret as `{ secretRef }` from `request_secret`.",
  // Never read: the question is this call's answer.
  asked: "Waiting for approval.",
} satisfies Record<Exclude<McpClientInput.Approval, "accepted">, string>;

interface McpServerWrite {
  readonly projectId: ProjectId | undefined;
  readonly name: McpServerName;
  readonly server: McpServerInput;
}

/**
 * What an approval is for: this exact write and, by field, the variables it hands the server,
 * kept secrets included. Secret values stay out: the state goes back to the agent.
 */
const environmentReferenceRequest = Effect.fn("EnvironmentToolkit.environmentReferenceRequest")(
  function* (write: McpServerWrite, existing: McpServerEntry | undefined) {
    const references = environmentReferences(write.server, existing);
    const target = write.server.command ?? write.server.url;
    // Without either, the write is refused as invalid before anything is saved.
    if (references.length === 0 || target === undefined) return undefined;
    const digester = yield* Digest.Digest;
    const encoded = yield* encodeJsonString({ ...write, references }).pipe(
      Effect.mapError(unavailable),
    );
    const state = yield* digester
      .digest(Digest.sha256, new TextEncoder().encode(encoded))
      .pipe(Effect.map(Hex.encode), Effect.mapError(unavailable));
    const named = references.map(({ name, fields }) => `${name} (${fields.join(", ")})`);
    return {
      state,
      message: `Let the agent save MCP server "${write.name}" (${target}) with this machine's ${named.length === 1 ? "environment variable" : "environment variables"} ${named.join(", ")}? The values go to that server.`,
    };
  },
);

/**
 * A `${VAR}` hands the server a variable from this machine's environment, so an agent's write
 * naming one waits for the person. Returns the state approved, which the save must still match.
 */
const approveEnvironmentReferences = Effect.fn("EnvironmentToolkit.approveEnvironmentReferences")(
  function* (write: McpServerWrite, existing: McpServerEntry | undefined) {
    const request = yield* environmentReferenceRequest(write, existing);
    if (request === undefined) return undefined;
    const answer = yield* McpClientInput.askApproval({
      key: ENVIRONMENT_REFERENCES_KEY,
      state: request.state,
      message: request.message,
    });
    if (answer === "accepted") return request.state;
    return yield* new OrchestratorMcpFailure({
      code: "capability_denied",
      message: ENVIRONMENT_REFERENCES_REFUSED[answer],
    });
  },
);

/** The saved server may change while the person decides; its kept secrets must be as approved. */
const requireApprovedReferences = Effect.fn("EnvironmentToolkit.requireApprovedReferences")(
  function* (
    write: McpServerWrite,
    existing: McpServerEntry | undefined,
    approved: string | undefined,
  ) {
    const request = yield* environmentReferenceRequest(write, existing);
    if (request?.state === approved) return;
    return yield* new OrchestratorMcpFailure({
      code: "capability_denied",
      message:
        "The saved MCP server changed while this waited for approval. Nothing was saved. Call again.",
    });
  },
);

const mcpServerConfig = Effect.fn("EnvironmentToolkit.mcpServerConfig")(function* (
  server: McpServerInput,
  existing: McpServerEntry | undefined,
  projectId: ProjectId | undefined,
) {
  if ((server.command === undefined) === (server.url === undefined)) {
    return yield* invalid("Give either `command` or `url`.");
  }
  if (server.command !== undefined && server.headers !== undefined) {
    return yield* invalid("`headers` go with `url`.");
  }
  if (server.url !== undefined && (server.args !== undefined || server.env !== undefined)) {
    return yield* invalid("`args` and `env` go with `command`.");
  }
  if (server.command !== undefined && server.oauth !== undefined) {
    return yield* invalid("`oauth` goes with `url`.");
  }
  const entries = Object.entries(
    (server.command === undefined ? server.headers : server.env) ?? {},
  );
  const retained = retainedSecrets(server, existing);
  // Checked before any secretRef is used: each one is good for a single save.
  for (const [name, value] of entries) {
    if (typeof value === "string") continue;
    if ("stored" in value && !retained.variables.has(name)) {
      return yield* invalid(`No secret is stored for ${name}.`);
    }
    if ("secretRef" in value && projectId === undefined) {
      return yield* invalid("A `secretRef` can only be used from the thread that asked for it.");
    }
  }
  const oauthSecret = server.oauth?.clientSecret;
  if (oauthSecret !== undefined && typeof oauthSecret !== "string") {
    if ("stored" in oauthSecret && retained.oauthSecret === undefined) {
      return yield* invalid("No OAuth client secret is stored for this server.");
    }
    if ("secretRef" in oauthSecret && projectId === undefined) {
      return yield* invalid("A `secretRef` can only be used from the thread that asked for it.");
    }
  }
  const secretRequests = yield* SecretRequests.SecretRequests;
  const variables = yield* Effect.forEach(
    entries,
    ([name, value]): Effect.Effect<McpServerVariable, OrchestratorMcpFailure> =>
      typeof value === "string"
        ? Effect.succeed({ name, value, sensitive: false })
        : "stored" in value
          ? Effect.succeed({ name, value: "", sensitive: true, valueRedacted: true })
          : secretRequests.consume({ ref: value.secretRef, projectId: projectId! }).pipe(
              Effect.mapError((error) => invalid(error.message)),
              Effect.map((secret) => ({
                name,
                value: (value.prefix ?? "") + secret,
                sensitive: true,
              })),
            ),
  );
  const clientSecret =
    oauthSecret === undefined
      ? undefined
      : typeof oauthSecret === "string"
        ? { value: oauthSecret, sensitive: false }
        : "stored" in oauthSecret
          ? { value: "", sensitive: true, valueRedacted: true }
          : yield* secretRequests
              .consume({ ref: oauthSecret.secretRef, projectId: projectId! })
              .pipe(
                Effect.mapError((error) => invalid(error.message)),
                Effect.map((secret) => ({
                  value: (oauthSecret.prefix ?? "") + secret,
                  sensitive: true,
                })),
              );
  const oauth =
    server.oauth === undefined
      ? {}
      : {
          oauth: {
            clientId: server.oauth.clientId,
            ...(clientSecret === undefined ? {} : { clientSecret }),
          },
        };
  return {
    enabled: server.enabled ?? true,
    transport:
      server.command === undefined
        ? { type: "http" as const, url: server.url!, headers: variables, ...oauth }
        : {
            type: "stdio" as const,
            command: server.command,
            args: server.args ?? [],
            env: variables,
          },
  } satisfies McpServerConfig;
});

/** A project's entry: its own server, or with only `enabled`, a switch on the environment's. */
const projectServerEntry = Effect.fn("EnvironmentToolkit.projectServerEntry")(function* (
  server: McpServerInput,
  existing: McpServerProjectOverride | undefined,
  inherited: McpServerConfig | undefined,
  projectId: ProjectId | undefined,
) {
  if (server.command !== undefined || server.url !== undefined) {
    return yield* mcpServerConfig(server, existing, projectId);
  }
  if (server.args !== undefined || server.env !== undefined || server.headers !== undefined) {
    return yield* invalid(
      "Give `command` or `url`, or only `enabled` to switch the environment's.",
    );
  }
  if (inherited === undefined) {
    return yield* invalid("The environment has no server by that name to switch.");
  }
  return { enabled: server.enabled ?? true } satisfies McpServerProjectOverride;
});

const requireProject = Effect.fn("EnvironmentToolkit.requireProject")(function* (
  projectId: ProjectId,
) {
  const projects = yield* Project.ProjectService;
  const project = yield* projects.getById(projectId).pipe(Effect.mapError(unavailable));
  if (Option.isNone(project)) return yield* invalid("The project was not found.");
});

const GB = 1e9;
const gigabytes = (bytes: number) => Math.round((bytes / GB) * 10) / 10;

const machine = Effect.gen(function* () {
  const hostResources = yield* HostResources.HostResources;
  const [snapshot, pressure] = yield* Effect.all([hostResources.read, hostResources.readPressure], {
    concurrency: "unbounded",
  });
  return {
    pressure: {
      memory: pressure.memory,
      cpu: pressure.cpu,
      io: pressure.io,
      disk: pressure.disk,
    },
    cpuCount: snapshot.cpuCount,
    cpuUsedPercent:
      snapshot.cpuUtilization === null ? null : Math.round(snapshot.cpuUtilization * 100),
    memoryAvailableGb: gigabytes(snapshot.availableMemoryBytes),
    memoryTotalGb: gigabytes(snapshot.totalMemoryBytes),
    diskFreeGb:
      snapshot.diskFreeBytes === undefined || snapshot.diskFreeBytes === null
        ? null
        : gigabytes(snapshot.diskFreeBytes),
  };
});

const access = Effect.gen(function* () {
  const context = yield* readCaller();
  const environment = yield* Environment.ServerEnvironment;
  const descriptor = yield* environment.getDescriptor;
  if (descriptor.environmentId !== context.scope.environmentId)
    return yield* new OrchestratorMcpFailure({
      code: "capability_denied",
      message: "This credential belongs to another environment.",
    });
  return { ...context, descriptor, settings: yield* Settings.ServerSettingsService };
});
export const layer = McpToolAccess.toLayer(EnvironmentToolkit, {
  t3_environment_read: McpToolAccess.reads(() =>
    Effect.gen(function* () {
      const { descriptor, settings } = yield* access;
      const current = yield* settings.getSettings.pipe(Effect.mapError(unavailable));
      return {
        environmentId: descriptor.environmentId,
        label: descriptor.label,
        serverVersion: descriptor.serverVersion,
        platform: descriptor.platform,
        preferences: preferences(current),
        machine: yield* machine,
      };
    }),
  ),
  t3_environment_preferences_update: McpToolAccess.writesEnvironment((patch, check) =>
    Effect.gen(function* () {
      const scope = yield* McpInvocationContext.McpInvocationContext;
      const executor = yield* ThreadCommandExecutor.ThreadCommandExecutor;
      const update = Effect.gen(function* () {
        // The turn may have ended, or the thread's modes changed, while this waited for the lock.
        yield* check;
        const { settings } = yield* access;
        return preferences(
          yield* settings.updateSettings(patch).pipe(Effect.mapError(unavailable)),
        );
      });
      return yield* scope.thread === undefined
        ? update
        : executor.withLock(scope.thread.threadId, update);
    }),
  ),
  t3_mcp_servers_read: McpToolAccess.reads(({ projectId }) =>
    Effect.gen(function* () {
      const { settings } = yield* access;
      const current = yield* settings.getSettings.pipe(Effect.mapError(unavailable));
      if (projectId === undefined) return mcpServersView(current.mcpServers);
      yield* requireProject(projectId);
      return mcpServersView(current.projectSettingsOverrides[projectId]?.mcpServers ?? {});
    }),
  ),
  t3_mcp_server_update: McpToolAccess.writesEnvironment(({ projectId, name, server }, check) =>
    Effect.gen(function* () {
      const write = server === null ? null : { projectId, name, server };
      const { settings } = yield* access;
      const before = yield* settings.getSettings.pipe(Effect.mapError(unavailable));
      const approved =
        write === null
          ? undefined
          : yield* approveEnvironmentReferences(write, savedEntry(before, projectId, name));
      const scope = yield* McpInvocationContext.McpInvocationContext;
      const executor = yield* ThreadCommandExecutor.ThreadCommandExecutor;
      const update = Effect.gen(function* () {
        const { caller } = yield* check;
        const requireApproved = (current: ServerSettings) =>
          write === null
            ? Effect.void
            : requireApprovedReferences(write, savedEntry(current, projectId, name), approved);
        if (projectId !== undefined) {
          yield* requireProject(projectId);
          const saved = yield* settings
            .updateProjectMcpServer(projectId, name, (current) =>
              Effect.gen(function* () {
                yield* requireApproved(current);
                if (server === null) return null;
                return yield* projectServerEntry(
                  server,
                  current.projectSettingsOverrides[projectId]?.mcpServers?.[name],
                  current.mcpServers[name],
                  caller?.projectId,
                );
              }),
            )
            .pipe(Effect.catchTags({ ServerSettingsError: () => Effect.fail(unavailable()) }));
          return mcpServersView(saved.projectSettingsOverrides[projectId]?.mcpServers ?? {});
        }
        const saved = yield* settings
          .updateMcpServer(name, (current) =>
            Effect.gen(function* () {
              yield* requireApproved(current);
              if (server === null) return null;
              return yield* mcpServerConfig(server, current.mcpServers[name], caller?.projectId);
            }),
          )
          .pipe(Effect.catchTags({ ServerSettingsError: () => Effect.fail(unavailable()) }));
        return mcpServersView(saved.mcpServers);
      });
      return yield* scope.thread === undefined
        ? update
        : executor.withLock(scope.thread.threadId, update);
    }),
  ),
});

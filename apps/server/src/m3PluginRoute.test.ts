// @effect-diagnostics nodeBuiltinImport:off -- plugin fixtures are real directories the plugin host reads.
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import {
  AuthEnvironmentMaintainScope,
  AuthOrchestrationOperateScope,
  AuthSessionId,
  type AuthEnvironmentScope,
} from "@t3tools/contracts";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { HttpRouter } from "effect/http";
import { afterEach, beforeEach, describe, expect, it } from "vite-plus/test";

import * as AssetSigner from "./assets/AssetSigner.ts";
import * as EnvironmentAuth from "./auth/EnvironmentAuth.ts";
import * as ServerSecretStore from "./auth/ServerSecretStore.ts";
import * as ServerConfig from "./config.ts";
import * as M3PluginRoute from "./m3PluginRoute.ts";

const HOUR_MS = 60 * 60 * 1000;
const PLUGIN_ORIGIN = "http://t3.test";

const disposers: Array<() => Promise<void>> = [];
let baseDir: string;
let nowMs: number;

beforeEach(async () => {
  baseDir = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "m3-plugin-route-"));
  nowMs = Date.UTC(2026, 0, 1);
  await writeStaticPlugin("alpha");
  await writeStaticPlugin("beta");
});

afterEach(async () => {
  for (const dispose of disposers.splice(0)) await dispose();
  await NodeFSP.rm(baseDir, { recursive: true, force: true });
});

async function writePlugin(id: string, runtime: object, files: Record<string, string>) {
  const dir = NodePath.join(baseDir, "plugins", id);
  await NodeFSP.mkdir(dir, { recursive: true });
  await NodeFSP.writeFile(
    NodePath.join(dir, "plugin.json"),
    JSON.stringify({ id, name: id, version: "1.0.0", runtime, slots: ["right-panel"] }),
  );
  for (const [name, contents] of Object.entries(files)) {
    await NodeFSP.writeFile(NodePath.join(dir, name), contents);
  }
}

const writeStaticPlugin = (id: string) =>
  writePlugin(
    id,
    { type: "static", entry: "index.html" },
    { "index.html": `<h1>${id}</h1>`, "app.js": "console.log(1);" },
  );

const realClock = Clock.Clock.defaultValue();
const testClock: Clock.Clock = {
  currentTimeMillisUnsafe: () => nowMs,
  currentTimeMillis: Effect.sync(() => nowMs),
  currentTimeNanosUnsafe: () => realClock.currentTimeNanosUnsafe(),
  currentTimeNanos: realClock.currentTimeNanos,
  monotonicTimeNanosUnsafe: () => realClock.monotonicTimeNanosUnsafe(),
  monotonicTimeNanos: realClock.monotonicTimeNanos,
  sleep: (duration) => realClock.sleep(duration),
};

const fixture = (scopes: ReadonlyArray<AuthEnvironmentScope> | null) => {
  const layerConfig = ServerConfig.layerTest(process.cwd(), baseDir);
  const { handler, dispose } = HttpRouter.toWebHandler(
    M3PluginRoute.routeLayer.pipe(
      Layer.provideMerge(
        Layer.mock(EnvironmentAuth.EnvironmentAuth)({
          authenticateWebSocketUpgrade: () =>
            scopes === null
              ? Effect.fail(new EnvironmentAuth.ServerAuthMissingCredentialError({}))
              : Effect.succeed({
                  sessionId: AuthSessionId.make("test"),
                  subject: "test",
                  method: "bearer-access-token",
                  scopes,
                }),
        }),
      ),
      Layer.provideMerge(
        AssetSigner.layer.pipe(
          Layer.provideMerge(ServerSecretStore.layer.pipe(Layer.provide(layerConfig))),
        ),
      ),
      Layer.provideMerge(layerConfig),
      Layer.provideMerge(Layer.succeed(Clock.Clock, testClock)),
      Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
    ),
  );
  disposers.push(dispose);
  return handler;
};

type Handler = ReturnType<typeof fixture>;

const get = (handler: Handler, path: string, init?: RequestInit) =>
  handler(new Request(`${PLUGIN_ORIGIN}${path}`, init));

async function listEntryUrls(handler: Handler): Promise<Record<string, string>> {
  const response = await get(handler, "/api/m3-plugins");
  expect(response.status).toBe(200);
  const listing = (await response.json()) as {
    plugins: ReadonlyArray<{ manifest: { id: string }; entryUrl: string | null }>;
  };
  return Object.fromEntries(
    listing.plugins.flatMap((plugin) =>
      plugin.entryUrl === null ? [] : [[plugin.manifest.id, plugin.entryUrl]],
    ),
  );
}

async function capabilityFor(pluginId: string): Promise<string> {
  const entryUrl = (await listEntryUrls(fixture([AuthEnvironmentMaintainScope])))[pluginId];
  const match = entryUrl?.match(/^\/api\/m3-plugins\/(?:static|sidecar)\/[^/]+\/([^/]+)\//);
  if (!match?.[1]) throw new Error(`No capability in entry URL ${entryUrl}`);
  return match[1];
}

describe("management routes", () => {
  const install = () =>
    new Request(`${PLUGIN_ORIGIN}/api/m3-plugins/install`, {
      method: "POST",
      headers: { "content-type": "text/plain" },
      body: JSON.stringify({ source: "https://example.test/plugin.git" }),
    });

  it.each([
    ["without credentials", null, 401],
    ["without the maintain scope", [AuthOrchestrationOperateScope], 403],
  ] as const)("refuses plugin installs %s", async (_label, scopes, status) => {
    expect((await fixture(scopes)(install())).status).toBe(status);
  });

  it("refuses the plugin list without credentials", async () => {
    expect((await get(fixture(null), "/api/m3-plugins")).status).toBe(401);
  });

  it("lists entry URLs carrying a per-plugin capability", async () => {
    const entryUrls = await listEntryUrls(fixture([AuthEnvironmentMaintainScope]));
    expect(entryUrls.alpha).toMatch(
      /^\/api\/m3-plugins\/static\/alpha\/[^/]+\/index\.html\?m3_plugin_id=alpha$/,
    );
  });

  it("keeps a plugin's entry URL stable when listed again shortly after", async () => {
    const first = await capabilityFor("alpha");
    nowMs += HOUR_MS;
    expect(await capabilityFor("alpha")).toBe(first);
  });

  it("tells the client when listing again yields a renewed capability", async () => {
    nowMs += HOUR_MS;
    const response = await get(fixture([AuthEnvironmentMaintainScope]), "/api/m3-plugins");
    const { capabilityRefreshAfterMs } = (await response.json()) as {
      capabilityRefreshAfterMs: number;
    };
    expect(capabilityRefreshAfterMs).toBe(11 * HOUR_MS);

    const beforeRenewal = await capabilityFor("alpha");
    nowMs += capabilityRefreshAfterMs - 1;
    expect(await capabilityFor("alpha")).toBe(beforeRenewal);
    nowMs += 1;
    const renewed = await capabilityFor("alpha");
    expect(renewed).not.toBe(beforeRenewal);

    nowMs += 23 * HOUR_MS;
    const renewedContent = await get(
      fixture(null),
      `/api/m3-plugins/static/alpha/${renewed}/index.html`,
    );
    expect(renewedContent.status).toBe(200);
  });

  it("does not let a path traversal through plugin content skip authentication", async () => {
    expect((await get(fixture(null), "/api/m3-plugins/static/../install")).status).toBe(401);
  });
});

describe("plugin content", () => {
  it("serves the SDK without credentials", async () => {
    const response = await get(fixture(null), "/api/m3-plugins/sdk.js");
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toContain("javascript");
    expect(response.headers.get("access-control-allow-origin")).toBe("*");
  });

  it("serves a plugin page and its relative assets to a capability without credentials", async () => {
    const capability = await capabilityFor("alpha");
    const handler = fixture(null);
    for (const asset of ["index.html", "app.js"]) {
      const response = await get(handler, `/api/m3-plugins/static/alpha/${capability}/${asset}`, {
        headers: { origin: "null" },
      });
      expect(response.status, asset).toBe(200);
      expect(response.headers.get("access-control-allow-origin")).toBe("*");
      expect(response.headers.get("access-control-allow-credentials")).toBeNull();
      expect(response.headers.get("content-security-policy")).toBe(
        "sandbox allow-scripts allow-forms",
      );
      expect(response.headers.get("x-content-type-options")).toBe("nosniff");
      expect(response.headers.get("cache-control")).toBe("no-store");
      expect(response.headers.get("referrer-policy")).toBe("no-referrer");
    }
  });

  it.each([
    ["no capability", "/api/m3-plugins/static/alpha/index.html"],
    ["a tampered capability", "/api/m3-plugins/static/alpha/e30.AAAA/index.html"],
    ["no sidecar capability", "/api/m3-plugins/sidecar/alpha/tasks"],
  ])("refuses plugin content with %s", async (_label, path) => {
    expect((await get(fixture(null), path)).status).toBe(401);
  });

  it("refuses a capability with extra segments", async () => {
    const capability = await capabilityFor("alpha");
    const response = await get(
      fixture(null),
      `/api/m3-plugins/static/alpha/${capability}.extra/index.html`,
    );
    expect(response.status).toBe(401);
  });

  it.each([
    ["static", "/api/m3-plugins/static/%E0%A4%A/cap/index.html"],
    ["sidecar", "/api/m3-plugins/sidecar/%/cap/tasks"],
  ])("answers a malformed %s plugin id without a server error", async (_label, path) => {
    expect((await get(fixture(null), path)).status).toBeLessThan(500);
  });

  it("refuses an expired capability", async () => {
    const capability = await capabilityFor("alpha");
    nowMs += 48 * HOUR_MS;
    const response = await get(
      fixture(null),
      `/api/m3-plugins/static/alpha/${capability}/index.html`,
    );
    expect(response.status).toBe(401);
  });

  it.each([
    ["static", "GET", (capability: string) => `/api/m3-plugins/static/beta/${capability}/app.js`],
    ["sidecar", "POST", (capability: string) => `/api/m3-plugins/sidecar/beta/${capability}/tasks`],
  ] as const)(
    "refuses another plugin's capability for %s content",
    async (_label, method, path) => {
      const capability = await capabilityFor("alpha");
      expect((await get(fixture(null), path(capability), { method })).status).toBe(403);
    },
  );

  it("answers a sidecar CORS preflight for a valid capability only", async () => {
    const capability = await capabilityFor("alpha");
    const handler = fixture(null);
    const preflight = (path: string) =>
      get(handler, path, {
        method: "OPTIONS",
        headers: {
          origin: "null",
          "access-control-request-method": "POST",
          "access-control-request-headers": "content-type",
        },
      });

    const allowed = await preflight(`/api/m3-plugins/sidecar/alpha/${capability}/tasks`);
    expect(allowed.status).toBe(204);
    expect(allowed.headers.get("access-control-allow-origin")).toBe("*");
    expect(allowed.headers.get("access-control-allow-methods")).toContain("POST");
    expect(allowed.headers.get("access-control-allow-headers")).toContain("content-type");
    expect(allowed.headers.get("access-control-allow-credentials")).toBeNull();

    expect((await preflight("/api/m3-plugins/sidecar/alpha/forged/tasks")).status).toBe(401);
  });

  it("proxies sidecar responses with the sidecar's content type", async () => {
    await writePlugin(
      "gamma",
      { type: "sidecar", command: process.execPath, args: ["server.mjs"], healthPath: "/health" },
      {
        "server.mjs": `import http from "node:http";
http.createServer((req, res) => {
  res.writeHead(200, { "content-type": "text/javascript; charset=utf-8" });
  res.end("export const path = " + JSON.stringify(req.url) + ";");
}).listen(Number(process.env.M3_PLUGIN_PORT), "127.0.0.1");
`,
      },
    );
    const capability = await capabilityFor("gamma");
    const response = await get(fixture(null), `/api/m3-plugins/sidecar/gamma/${capability}/app.js`);
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("text/javascript; charset=utf-8");
    expect(response.headers.get("access-control-allow-origin")).toBe("*");
    expect(await response.text()).toBe('export const path = "/app.js";');
  });
});

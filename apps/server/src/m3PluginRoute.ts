import { AuthEnvironmentMaintainScope } from "@t3tools/contracts";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http";

import {
  handleM3PluginHttpRequest,
  requiresMaintainerSession,
  type M3PluginCapabilityVerdict,
  type M3PluginContentAccess,
} from "../../../m3/plugin-host/server/httpHandler.ts";
import { PluginHostManager } from "../../../m3/plugin-host/server/PluginHostManager.ts";
import * as AssetSigner from "./assets/AssetSigner.ts";
import { authenticateMediaRequest } from "./auth/http.ts";
import { base64UrlDecodeUtf8, base64UrlEncode } from "./auth/utils.ts";
import * as ServerConfig from "./config.ts";

// Capabilities expire on bucket boundaries, so re-listing plugins within a bucket returns the same
// iframe URL and open plugin frames do not reload. Each one lives between one and two buckets.
const M3_PLUGIN_CAPABILITY_BUCKET_MS = 12 * 60 * 60 * 1000;

const PluginContentClaims = Schema.fromJsonString(
  Schema.Struct({
    version: Schema.Literal(1),
    kind: Schema.Literal("m3-plugin-content"),
    pluginId: Schema.String,
    expiresAt: Schema.Number,
  }),
);
const encodePluginContentClaims = Schema.encodeSync(PluginContentClaims);
const decodePluginContentClaims = Schema.decodeUnknownOption(PluginContentClaims);

const decodeClaims = (encodedPayload: string) => {
  try {
    return Option.getOrNull(decodePluginContentClaims(base64UrlDecodeUtf8(encodedPayload)));
  } catch {
    return null;
  }
};

const capabilityBucketStart = (now: number, bucketsAhead: number) =>
  (Math.floor(now / M3_PLUGIN_CAPABILITY_BUCKET_MS) + bucketsAhead) *
  M3_PLUGIN_CAPABILITY_BUCKET_MS;

const msUntilCapabilityRenewal = Effect.fn("M3PluginRoute.msUntilCapabilityRenewal")(function* () {
  const now = yield* Clock.currentTimeMillis;
  return capabilityBucketStart(now, 1) - now;
});

const issueCapability = Effect.fn("M3PluginRoute.issueCapability")(function* (pluginId: string) {
  const now = yield* Clock.currentTimeMillis;
  const expiresAt = capabilityBucketStart(now, 2);
  const encodedPayload = base64UrlEncode(
    encodePluginContentClaims({ version: 1, kind: "m3-plugin-content", pluginId, expiresAt }),
  );
  const signer = yield* AssetSigner.AssetSigner;
  const signature = yield* signer.sign(encodedPayload).pipe(Effect.orDie);
  return `${encodedPayload}.${signature}`;
});

const verifyCapability = Effect.fn("M3PluginRoute.verifyCapability")(function* (
  pluginId: string,
  capability: string,
) {
  const [encodedPayload, signature, ...extraSegments] = capability.split(".");
  if (!encodedPayload || !signature || extraSegments.length > 0) {
    return "invalid" satisfies M3PluginCapabilityVerdict;
  }
  const signer = yield* AssetSigner.AssetSigner;
  const isSigned = yield* signer.verify(encodedPayload, signature).pipe(
    Effect.tapError((cause) =>
      Effect.logError("Failed to load the plugin capability signing key.", { cause }),
    ),
    Effect.orElseSucceed(() => false),
  );
  const claims = isSigned ? decodeClaims(encodedPayload) : null;
  if (!claims || claims.expiresAt <= (yield* Clock.currentTimeMillis)) {
    return "invalid" satisfies M3PluginCapabilityVerdict;
  }
  return claims.pluginId === pluginId
    ? ("valid" satisfies M3PluginCapabilityVerdict)
    : ("other-plugin" satisfies M3PluginCapabilityVerdict);
});

/**
 * Thin Effect HttpRouter bridge to the standalone `m3/plugin-host` server.
 * Kept in its own file so upstream `apps/server/src/server.ts` only needs one line.
 */
export const routeLayer = Layer.unwrap(
  Effect.gen(function* () {
    const config = yield* ServerConfig.ServerConfig;
    const manager = new PluginHostManager({ m3HomeDir: config.baseDir });

    const handler = Effect.fn("M3PluginRoute.handle")(function* () {
      const request = yield* HttpServerRequest.HttpServerRequest;
      if (requiresMaintainerSession(new URL(request.url, "http://localhost").pathname)) {
        // Plugins install from git and run sidecar processes on the host, so they need admin rights.
        yield* authenticateMediaRequest(AuthEnvironmentMaintainScope);
      }
      const runPromise = Effect.runPromiseWith(yield* Effect.context<AssetSigner.AssetSigner>());
      const access: M3PluginContentAccess = {
        issue: (pluginId) => runPromise(issueCapability(pluginId)),
        verify: (pluginId, capability) => runPromise(verifyCapability(pluginId, capability)),
        msUntilRenewal: () => runPromise(msUntilCapabilityRenewal()),
      };
      const hasBody = request.method !== "GET" && request.method !== "HEAD";
      const rawBytes = hasBody
        ? new Uint8Array(
            yield* request.arrayBuffer.pipe(Effect.orElseSucceed(() => new ArrayBuffer(0))),
          )
        : new Uint8Array(0);
      const response = yield* Effect.promise(() =>
        handleM3PluginHttpRequest(manager, access, {
          method: request.method,
          url: request.url,
          headers: request.headers,
          readText: async () => new TextDecoder().decode(rawBytes),
          readBytes: async () => rawBytes,
        }),
      );
      return typeof response.body === "string"
        ? HttpServerResponse.text(response.body, {
            status: response.status,
            headers: response.headers,
          })
        : HttpServerResponse.uint8Array(response.body, {
            status: response.status,
            headers: response.headers,
          });
    });

    const shutdownLayer = Layer.effectDiscard(
      Effect.addFinalizer(() => Effect.promise(() => manager.shutdown())),
    );

    return Layer.mergeAll(
      HttpRouter.add("GET", "/api/m3-plugins", handler()),
      HttpRouter.add("*", "/api/m3-plugins/*", handler()),
      shutdownLayer,
    );
  }),
);

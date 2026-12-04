import { describe, expect, it } from "@effect/vitest";
import * as ConfigProvider from "effect/ConfigProvider";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import { FetchHttpClient, HttpClient, HttpClientResponse } from "effect/http";
import type { IssueTrackerCredential } from "@t3tools/source-control-core/server/IssueTracker";
import * as IssueTrackerHost from "@t3tools/source-control-core/server/IssueTrackerHost";
import {
  HostAddressResolver,
  type ResolveHostAddresses,
} from "@t3tools/source-control-core/server/outboundAddress";

import * as VikunjaApi from "./VikunjaApi.ts";

function vikunjaApi(input: {
  readonly stored: IssueTrackerCredential | null;
  readonly env?: Record<string, string>;
  readonly http?: HttpClient.HttpClient;
  readonly resolveHostAddresses?: ResolveHostAddresses;
}) {
  return VikunjaApi.layer.pipe(
    Layer.provide(
      Layer.mergeAll(
        Layer.succeed(
          HttpClient.HttpClient,
          input.http ??
            HttpClient.make((request) => Effect.die(`unexpected request to ${request.url}`)),
        ),
        Layer.succeed(
          HostAddressResolver,
          input.resolveHostAddresses ?? (() => Promise.resolve(["93.184.216.34"])),
        ),
        Layer.succeed(
          IssueTrackerHost.IssueTrackerHost,
          IssueTrackerHost.IssueTrackerHost.of({
            credentials: { get: () => Effect.succeed(Option.fromNullishOr(input.stored)) },
          }),
        ),
        ConfigProvider.layer(ConfigProvider.fromEnv({ env: input.env ?? {} })),
      ),
    ),
  );
}

describe("VikunjaApi server URL", () => {
  it.effect("uses the URL saved with the credential over the server's default", () =>
    Effect.gen(function* () {
      const api = yield* VikunjaApi.VikunjaApi;
      expect(yield* api.resolveBaseUrl()).toBe("https://work.vikunja.example");
    }).pipe(
      Effect.provide(
        vikunjaApi({
          stored: { token: "tok", fields: { url: "https://work.vikunja.example/api/v1/" } },
          env: { T3CODE_VIKUNJA_URL: "https://default.vikunja.example" },
        }),
      ),
    ),
  );

  it.effect("falls back to T3CODE_VIKUNJA_URL for a credential saved without a URL", () =>
    Effect.gen(function* () {
      const api = yield* VikunjaApi.VikunjaApi;
      expect(yield* api.resolveBaseUrl()).toBe("https://default.vikunja.example");
      expect(api.baseUrlOf({ token: "new", fields: {} })).toBe("https://default.vikunja.example");
    }).pipe(
      Effect.provide(
        vikunjaApi({
          stored: { token: "tok", fields: {} },
          env: { T3CODE_VIKUNJA_URL: "https://default.vikunja.example/" },
        }),
      ),
    ),
  );

  it.effect("has no server URL when neither is a public https URL", () =>
    Effect.gen(function* () {
      const api = yield* VikunjaApi.VikunjaApi;
      expect(yield* api.resolveBaseUrl()).toBeNull();
      expect(
        api.baseUrlOf({ token: "tok", fields: { url: "https://192.168.1.20:3456" } }),
      ).toBeNull();
    }).pipe(
      Effect.provide(
        vikunjaApi({ stored: null, env: { T3CODE_VIKUNJA_URL: "http://localhost:3456" } }),
      ),
    ),
  );
});

/** Answers every request as the signed-in user, noting the redirect mode each was sent with. */
function recordingVikunja() {
  const redirects: Array<RequestRedirect | undefined> = [];
  const http = HttpClient.make((request, _url, _signal, fiber) =>
    Effect.sync(() => {
      redirects.push(Context.getOrUndefined(fiber.context, FetchHttpClient.RequestInit)?.redirect);
      return HttpClientResponse.fromWeb(request, Response.json({ id: 1, username: "julius" }));
    }),
  );
  return { http, redirects };
}

const STORED: IssueTrackerCredential = {
  token: "tok",
  fields: { url: "https://work.vikunja.example" },
};
const PROBED = { token: "new", baseUrl: "https://work.vikunja.example" };

describe("VikunjaApi outbound policy", () => {
  it.effect("refuses redirects on a probe and on requests with the saved credential", () => {
    const { http, redirects } = recordingVikunja();
    return Effect.gen(function* () {
      const api = yield* VikunjaApi.VikunjaApi;
      yield* api.viewer(PROBED);
      yield* api.viewer();
      expect(redirects).toEqual(["error", "error"]);
    }).pipe(Effect.provide(vikunjaApi({ stored: STORED, http })));
  });

  it.effect("sends nothing to a server whose name resolves to a private address", () => {
    const { http, redirects } = recordingVikunja();
    return Effect.gen(function* () {
      const api = yield* VikunjaApi.VikunjaApi;
      const probed = yield* Effect.flip(api.viewer(PROBED));
      expect(probed.detail).toBe(VikunjaApi.PRIVATE_SERVER_REFUSAL);
      const saved = yield* Effect.flip(api.viewer());
      expect(saved.detail).toBe(VikunjaApi.PRIVATE_SERVER_REFUSAL);
      expect(redirects).toEqual([]);
    }).pipe(
      Effect.provide(
        vikunjaApi({
          stored: STORED,
          http,
          resolveHostAddresses: () => Promise.resolve(["fd12::7"]),
        }),
      ),
    );
  });
});

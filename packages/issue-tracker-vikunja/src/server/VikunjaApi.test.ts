import { describe, expect, it } from "@effect/vitest";
import * as ConfigProvider from "effect/ConfigProvider";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import { HttpClient } from "effect/http";
import type { IssueTrackerCredential } from "@t3tools/source-control-core/server/IssueTracker";
import * as IssueTrackerHost from "@t3tools/source-control-core/server/IssueTrackerHost";

import * as VikunjaApi from "./VikunjaApi.ts";

function vikunjaApi(input: {
  readonly stored: IssueTrackerCredential | null;
  readonly env?: Record<string, string>;
}) {
  return VikunjaApi.layer.pipe(
    Layer.provide(
      Layer.mergeAll(
        Layer.succeed(
          HttpClient.HttpClient,
          HttpClient.make((request) => Effect.die(`unexpected request to ${request.url}`)),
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

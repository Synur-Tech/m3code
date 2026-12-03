import { ServerSettingsError } from "@t3tools/contracts";
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import * as ServerSettings from "../serverSettings.ts";
import { makeAllowsOutOfWorkspaceFileReads } from "./outOfWorkspaceFileReads.ts";

const readSetting = Effect.gen(function* () {
  const allowsOutOfWorkspaceFileReads = yield* makeAllowsOutOfWorkspaceFileReads;
  return yield* allowsOutOfWorkspaceFileReads();
});

describe("makeAllowsOutOfWorkspaceFileReads", () => {
  it.effect("follows the setting when server settings load", () =>
    Effect.gen(function* () {
      expect(
        yield* readSetting.pipe(Effect.provide(ServerSettings.ServerSettingsService.layerTest())),
      ).toBe(false);
      expect(
        yield* readSetting.pipe(
          Effect.provide(
            ServerSettings.ServerSettingsService.layerTest({ allowOutOfWorkspaceFileReads: true }),
          ),
        ),
      ).toBe(true);
    }),
  );

  it.effect("refuses out-of-workspace reads without settings or when they fail to load", () =>
    Effect.gen(function* () {
      expect(yield* readSetting).toBe(false);
      const failingSettings = Layer.mock(ServerSettings.ServerSettingsService)({
        getSettings: Effect.fail(
          new ServerSettingsError({ settingsPath: "settings.json", operation: "read-file" }),
        ),
      });
      expect(yield* readSetting.pipe(Effect.provide(failingSettings))).toBe(false);
    }),
  );
});

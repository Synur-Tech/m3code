import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

import * as ServerSettings from "../serverSettings.ts";

/** Builds a read of `allowOutOfWorkspaceFileReads` that fails closed without loadable settings. */
export const makeAllowsOutOfWorkspaceFileReads = Effect.gen(function* () {
  const serverSettings = yield* Effect.serviceOption(ServerSettings.ServerSettingsService);
  return Effect.fn("ServerSettings.allowsOutOfWorkspaceFileReads")(function* () {
    if (Option.isNone(serverSettings)) return false;
    return yield* serverSettings.value.getSettings.pipe(
      Effect.map((settings) => settings.allowOutOfWorkspaceFileReads),
      Effect.orElseSucceed(() => false),
    );
  });
});

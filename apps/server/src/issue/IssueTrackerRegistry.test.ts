import { describe, expect, it } from "@effect/vitest";
import * as VikunjaDriver from "@t3tools/issue-tracker-vikunja/server/driver";
import { VIKUNJA_KIND } from "@t3tools/issue-tracker-vikunja/shared/issueUrl";
import * as FeatureFlags from "@t3tools/shared/FeatureFlags";
import * as Effect from "effect/Effect";

import * as IssueTrackerRegistry from "./IssueTrackerRegistry.ts";

describe("IssueTrackerRegistry opt-in trackers", () => {
  it.effect("leaves Vikunja out, naming its flag, until the server turns it on", () =>
    Effect.gen(function* () {
      const defaults = yield* FeatureFlags.resolve(undefined);
      const off = IssueTrackerRegistry.optInTrackersFor(defaults);
      expect(off.switchedOn).toEqual([]);
      expect(off.switchedOff).toEqual(
        new Map([[VIKUNJA_KIND, { flag: "vikunja", descriptor: VikunjaDriver.descriptor }]]),
      );

      const on = IssueTrackerRegistry.optInTrackersFor(yield* FeatureFlags.resolve("vikunja"));
      expect(on.switchedOn.map((tracker) => tracker.make)).toEqual([VikunjaDriver.make]);
      expect(on.switchedOff.size).toBe(0);

      const registry = IssueTrackerRegistry.fromTrackers([], off.switchedOff);
      expect(registry.get(VIKUNJA_KIND)).toBeNull();
      expect(registry.switchedOff(VIKUNJA_KIND)?.flag).toBe("vikunja");
    }),
  );
});

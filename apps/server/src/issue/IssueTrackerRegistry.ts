import * as NodeHttpClient from "@effect/platform-node/NodeHttpClient";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import type { IssueTrackerKind, StandaloneIssueTrackerDescriptor } from "@t3tools/contracts";
import * as JiraDriver from "@t3tools/issue-tracker-jira/server/driver";
import * as LinearDriver from "@t3tools/issue-tracker-linear/server/driver";
import * as VikunjaDriver from "@t3tools/issue-tracker-vikunja/server/driver";
import { VIKUNJA_KIND } from "@t3tools/issue-tracker-vikunja/shared/issueUrl";
import * as FeatureFlags from "@t3tools/shared/FeatureFlags";
import {
  isStandaloneIssueTracker,
  type IssueTrackerApi,
  type StandaloneIssueTrackerApi,
} from "@t3tools/source-control-core/server/IssueTracker";
import { internalAddressRefusingLookup } from "@t3tools/source-control-core/server/outboundAddress";

import * as BuiltInDrivers from "../sourceControl/builtInDrivers.ts";
import * as IssueTrackerHostLive from "./IssueTrackerHostLive.ts";

export class IssueTrackerRegistry extends Context.Service<
  IssueTrackerRegistry,
  {
    /** Null for a kind with no implementation, which the service reports as unsupported. */
    readonly get: (kind: IssueTrackerKind) => IssueTrackerApi | null;
    readonly kinds: ReadonlyArray<IssueTrackerKind>;
    /** The trackers a user connects with a credential of their own, in registration order. */
    readonly standalone: ReadonlyArray<StandaloneIssueTrackerApi>;
    /**
     * A tracker left off by its `T3CODE_FEATURE_FLAGS` name, or null when it is on or no flag
     * would turn it on. Its saved credentials can still be removed.
     */
    readonly switchedOff: (kind: IssueTrackerKind) => SwitchedOffTracker | null;
  }
>()("t3/issue/IssueTrackerRegistry") {}

/** A tracker this server leaves off until its operator sets `flag`. */
type SwitchedOffTracker = {
  readonly flag: string;
  readonly descriptor: StandaloneIssueTrackerDescriptor;
};

/** Exported for tests, which stand a registry up from trackers they supply themselves. */
export function fromTrackers(
  trackers: ReadonlyArray<IssueTrackerApi>,
  switchedOff: ReadonlyMap<IssueTrackerKind, SwitchedOffTracker> = new Map(),
): IssueTrackerRegistry["Service"] {
  const byKind = new Map(trackers.map((tracker) => [tracker.kind, tracker]));
  return {
    get: (kind) => byKind.get(kind) ?? null,
    kinds: trackers.map((tracker) => tracker.kind),
    standalone: trackers.filter(isStandaloneIssueTracker),
    switchedOff: (kind) => switchedOff.get(kind) ?? null,
  };
}

/** Trackers that are not a git host's own. Each signs requests with a credential from Settings. */
const STANDALONE_TRACKERS = [LinearDriver.make, JiraDriver.make];

type OptInTracker = {
  readonly kind: IssueTrackerKind;
  readonly flag: string;
  readonly descriptor: StandaloneIssueTrackerDescriptor;
  readonly isOn: (flags: FeatureFlags.FeatureFlagValues) => boolean;
  readonly make: typeof VikunjaDriver.make;
};

/**
 * Standalone trackers a server offers only once its operator turns their feature flag on. While
 * off, a tracker's saved credentials and bindings stay in storage untouched, just unused.
 */
const OPT_IN_TRACKERS: ReadonlyArray<OptInTracker> = [
  {
    kind: VIKUNJA_KIND,
    flag: "vikunja",
    descriptor: VikunjaDriver.descriptor,
    isOn: (flags) => flags.vikunja,
    make: VikunjaDriver.make,
  },
];

export function optInTrackersFor(flags: FeatureFlags.FeatureFlagValues) {
  const switchedOff = OPT_IN_TRACKERS.filter((tracker) => !tracker.isOn(flags));
  return {
    switchedOn: OPT_IN_TRACKERS.filter((tracker) => tracker.isOn(flags)),
    switchedOff: new Map(
      switchedOff.map(({ kind, flag, descriptor }) => [kind, { flag, descriptor }] as const),
    ),
  };
}

const make = Effect.gen(function* () {
  const drivers = yield* BuiltInDrivers.SourceControlDrivers;
  const optIn = optInTrackersFor(yield* FeatureFlags.FeatureFlags);
  const standalone = yield* Effect.all([
    ...STANDALONE_TRACKERS,
    ...optIn.switchedOn.map((tracker) => tracker.make),
  ]);
  return fromTrackers(
    [...drivers.flatMap(({ instance }) => instance.issues ?? []), ...standalone],
    optIn.switchedOff,
  );
});

/**
 * Standalone trackers send a saved credential to a host the user typed, so their connections
 * resolve through a lookup that refuses internal addresses. Built-in drivers keep their own client.
 */
const standaloneTrackerHttpClient = NodeHttpClient.layerNodeHttpOptions({
  lookup: internalAddressRefusingLookup,
});

export const layer = Layer.effect(IssueTrackerRegistry, make).pipe(
  Layer.provide(standaloneTrackerHttpClient),
  Layer.provide(Layer.merge(BuiltInDrivers.layer, IssueTrackerHostLive.layer)),
);

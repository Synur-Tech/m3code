import * as NodeDnsPromises from "node:dns/promises";
import * as NodeNet from "node:net";

import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { normalizeHostname } from "@t3tools/shared/hostClassification";

import { isInternalNetworkHost } from "../shared/outboundHost.ts";

export class HostLookupError extends Schema.TaggedError<HostLookupError>()("HostLookupError", {
  hostname: Schema.String,
  cause: Schema.Defect(),
}) {}

/** Every address a hostname resolves to right now. */
export type ResolveHostAddresses = (hostname: string) => Promise<ReadonlyArray<string>>;

const resolveWithSystemLookup: ResolveHostAddresses = (hostname) =>
  NodeDnsPromises.lookup(hostname, { all: true }).then((found) =>
    found.map((entry) => entry.address),
  );

/** How tracker clients resolve a hostname before sending a credential; tests swap it out. */
export const HostAddressResolver = Context.Reference<ResolveHostAddresses>(
  "@t3tools/source-control-core/server/outboundAddress/HostAddressResolver",
  { defaultValue: () => resolveWithSystemLookup },
);

/**
 * Whether a request to `hostname` would reach this machine, a private network, or a cloud
 * metadata service, judged on its literal form and on every address it resolves to. The
 * connection does its own lookup afterwards, so a name re-pointed in between (DNS rebinding)
 * can still slip through; this narrows the window, it does not close it.
 */
export const reachesInternalNetwork = (
  hostname: string,
  resolve: ResolveHostAddresses,
): Effect.Effect<boolean, HostLookupError> => {
  if (isInternalNetworkHost(hostname)) return Effect.succeed(true);
  if (NodeNet.isIP(normalizeHostname(hostname)) !== 0) return Effect.succeed(false);
  return Effect.tryPromise({
    try: () => resolve(hostname),
    catch: (cause) => new HostLookupError({ hostname, cause }),
  }).pipe(
    Effect.map((addresses) => addresses.length === 0 || addresses.some(isInternalNetworkHost)),
  );
};

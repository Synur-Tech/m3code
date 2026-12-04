import * as NodeDns from "node:dns";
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
 * metadata service, judged on its literal form and on every address it resolves to. A pre-flight
 * for a clear refusal message: the connection resolves again, and `internalAddressRefusingLookup`
 * is what stops a name re-pointed in between (DNS rebinding).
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

/** Node's `dns.lookup` asked for every address; tests swap in a fixed answer. */
export type LookupAllAddresses = (
  hostname: string,
  options: NodeDns.LookupAllOptions,
  callback: (
    error: NodeJS.ErrnoException | null,
    addresses: ReadonlyArray<NodeDns.LookupAddress>,
  ) => void,
) => void;

const refusedConnection = (hostname: string): NodeJS.ErrnoException =>
  Object.assign(new Error(`${hostname} resolves to an internal network address`), {
    code: "ECONNREFUSED",
  });

/**
 * A connection `lookup` that refuses a name when any address it resolves to is internal, so the
 * address checked is the address connected to. TLS still verifies the hostname.
 */
export const makeInternalAddressRefusingLookup =
  (lookupAll: LookupAllAddresses): NodeNet.LookupFunction =>
  (hostname, options, callback) =>
    lookupAll(hostname, { ...options, all: true }, (error, addresses) => {
      if (error !== null) return callback(error, "");
      const [first] = addresses;
      if (first === undefined || addresses.some(({ address }) => isInternalNetworkHost(address))) {
        return callback(refusedConnection(hostname), "");
      }
      if (options.all === true) return callback(null, [...addresses]);
      return callback(null, first.address, first.family);
    });

/** The lookup for HTTP clients that carry a tracker credential to a user-configured host. */
export const internalAddressRefusingLookup = makeInternalAddressRefusingLookup(NodeDns.lookup);

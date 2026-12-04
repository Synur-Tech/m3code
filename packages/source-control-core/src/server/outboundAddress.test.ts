import type * as NodeDns from "node:dns";

import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";

import {
  makeInternalAddressRefusingLookup,
  reachesInternalNetwork,
  type LookupAllAddresses,
  type ResolveHostAddresses,
} from "./outboundAddress.ts";

const resolvingTo =
  (addresses: ReadonlyArray<string>): ResolveHostAddresses =>
  () =>
    Promise.resolve(addresses);

const unresolvable: ResolveHostAddresses = () => {
  throw new Error("literal hosts are never looked up");
};

describe("reachesInternalNetwork", () => {
  it.effect("refuses a public name that resolves to a private address", () =>
    Effect.gen(function* () {
      expect(
        yield* reachesInternalNetwork(
          "jira.example.com",
          resolvingTo(["93.184.216.34", "10.0.0.7"]),
        ),
      ).toBe(true);
      expect(
        yield* reachesInternalNetwork("jira.example.com", resolvingTo(["::ffff:127.0.0.1"])),
      ).toBe(true);
      expect(yield* reachesInternalNetwork("jira.example.com", resolvingTo([]))).toBe(true);
    }),
  );

  it.effect("allows a name whose every address is public", () =>
    Effect.gen(function* () {
      expect(
        yield* reachesInternalNetwork(
          "jira.example.com",
          resolvingTo(["93.184.216.34", "2606:4700::1111"]),
        ),
      ).toBe(false);
    }),
  );

  it.effect("judges literal addresses without a lookup", () =>
    Effect.gen(function* () {
      expect(yield* reachesInternalNetwork("192.168.1.2", unresolvable)).toBe(true);
      expect(yield* reachesInternalNetwork("[::7f00:1]", unresolvable)).toBe(true);
      expect(yield* reachesInternalNetwork("8.8.8.8", unresolvable)).toBe(false);
      expect(yield* reachesInternalNetwork("[2606:4700::1111]", unresolvable)).toBe(false);
    }),
  );

  it.effect("fails when the name does not resolve", () =>
    Effect.gen(function* () {
      const failure = yield* Effect.flip(
        reachesInternalNetwork("missing.example.com", () => Promise.reject(new Error("ENOTFOUND"))),
      );
      expect(failure).toMatchObject({ _tag: "HostLookupError", hostname: "missing.example.com" });
    }),
  );
});

const systemLookupFinding =
  (addresses: ReadonlyArray<NodeDns.LookupAddress>): LookupAllAddresses =>
  (_hostname, _options, callback) =>
    callback(null, addresses);

const lookUp = (addresses: ReadonlyArray<NodeDns.LookupAddress>, options: NodeDns.LookupOptions) =>
  new Promise<{
    readonly error: NodeJS.ErrnoException | null;
    readonly address: string | ReadonlyArray<NodeDns.LookupAddress>;
    readonly family: number | undefined;
  }>((resolve) =>
    makeInternalAddressRefusingLookup(systemLookupFinding(addresses))(
      "tracker.example.com",
      options,
      (error, address, family) => resolve({ error, address, family }),
    ),
  );

const PUBLIC_ADDRESSES: ReadonlyArray<NodeDns.LookupAddress> = [
  { address: "93.184.216.34", family: 4 },
  { address: "2606:4700::1111", family: 6 },
];

const REBOUND_ADDRESSES: ReadonlyArray<NodeDns.LookupAddress> = [
  { address: "93.184.216.34", family: 4 },
  { address: "169.254.169.254", family: 4 },
];

describe("makeInternalAddressRefusingLookup", () => {
  it.each([{ all: true }, {}])(
    "refuses a name resolving to an internal address (%o)",
    async (options) => {
      const { error } = await lookUp(REBOUND_ADDRESSES, options);
      expect(error).toMatchObject({ code: "ECONNREFUSED" });
    },
  );

  it.each([{ all: true }, {}])("refuses a name with no addresses (%o)", async (options) => {
    const { error } = await lookUp([], options);
    expect(error).toMatchObject({ code: "ECONNREFUSED" });
  });

  it("passes every public address through when asked for all", async () => {
    expect(await lookUp(PUBLIC_ADDRESSES, { all: true })).toEqual({
      error: null,
      address: PUBLIC_ADDRESSES,
      family: undefined,
    });
  });

  it("passes the first public address through when asked for one", async () => {
    expect(await lookUp(PUBLIC_ADDRESSES, {})).toEqual({
      error: null,
      address: "93.184.216.34",
      family: 4,
    });
  });

  it("passes a resolver failure through unchanged", async () => {
    const notFound = Object.assign(new Error("not found"), { code: "ENOTFOUND" });
    const failing: LookupAllAddresses = (_hostname, _options, callback) => callback(notFound, []);
    const error = await new Promise((resolve) =>
      makeInternalAddressRefusingLookup(failing)("missing.example.com", {}, resolve),
    );
    expect(error).toBe(notFound);
  });
});

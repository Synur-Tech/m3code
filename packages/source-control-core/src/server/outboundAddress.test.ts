import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";

import { reachesInternalNetwork, type ResolveHostAddresses } from "./outboundAddress.ts";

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

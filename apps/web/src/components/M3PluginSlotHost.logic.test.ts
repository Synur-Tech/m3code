import { describe, expect, it } from "vite-plus/test";

import {
  LISTING_RETRY_INITIAL_MS,
  LISTING_RETRY_MAX_MS,
  MAX_TIMER_DELAY_MS,
  MIN_CAPABILITY_REFRESH_MS,
  clampCapabilityRefreshDelay,
  nextListingRetryDelay,
} from "./M3PluginSlotHost.logic";

describe("listing retry backoff", () => {
  it("starts at the initial delay and doubles up to the cap", () => {
    const delays: number[] = [];
    let delay: number | undefined;
    for (let attempt = 0; attempt < 6; attempt++) {
      delay = nextListingRetryDelay(delay);
      delays.push(delay);
    }
    expect(delays).toEqual([
      LISTING_RETRY_INITIAL_MS,
      LISTING_RETRY_INITIAL_MS * 2,
      LISTING_RETRY_INITIAL_MS * 4,
      LISTING_RETRY_INITIAL_MS * 8,
      LISTING_RETRY_MAX_MS,
      LISTING_RETRY_MAX_MS,
    ]);
  });
});

describe("capability refresh delay", () => {
  it("keeps a delay inside the timer's range", () => {
    expect(clampCapabilityRefreshDelay(60_000)).toBe(60_000);
  });

  it("raises zero and negative delays so renewal cannot spin", () => {
    expect(clampCapabilityRefreshDelay(0)).toBe(MIN_CAPABILITY_REFRESH_MS);
    expect(clampCapabilityRefreshDelay(-5)).toBe(MIN_CAPABILITY_REFRESH_MS);
  });

  it("lowers delays a browser timer would overflow", () => {
    expect(clampCapabilityRefreshDelay(2 ** 40)).toBe(MAX_TIMER_DELAY_MS);
    expect(clampCapabilityRefreshDelay(Number.POSITIVE_INFINITY)).toBe(MAX_TIMER_DELAY_MS);
  });

  it("schedules no renewal when the server sends no usable delay", () => {
    expect(clampCapabilityRefreshDelay(undefined)).toBeUndefined();
    expect(clampCapabilityRefreshDelay(Number.NaN)).toBeUndefined();
  });
});

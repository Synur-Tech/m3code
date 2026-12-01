export const LISTING_RETRY_INITIAL_MS = 30_000;
export const LISTING_RETRY_MAX_MS = 5 * 60_000;
export const MIN_CAPABILITY_REFRESH_MS = 1_000;
// Browsers fire setTimeout immediately for delays above a signed 32-bit int.
export const MAX_TIMER_DELAY_MS = 2 ** 31 - 1;

export function nextListingRetryDelay(previousDelayMs: number | undefined): number {
  return previousDelayMs === undefined
    ? LISTING_RETRY_INITIAL_MS
    : Math.min(previousDelayMs * 2, LISTING_RETRY_MAX_MS);
}

export function clampCapabilityRefreshDelay(delayMs: number | undefined): number | undefined {
  if (delayMs === undefined || Number.isNaN(delayMs)) return undefined;
  return Math.min(Math.max(delayMs, MIN_CAPABILITY_REFRESH_MS), MAX_TIMER_DELAY_MS);
}

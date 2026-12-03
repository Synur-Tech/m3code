/**
 * This fork's on-disk and OS identity. It differs from upstream T3 Code's (`~/.t3`,
 * `com.t3tools.t3code`) so both apps install side by side without sharing data.
 */
export const DEFAULT_HOME_DIRNAME = ".m3";
/** Upstream T3 Code's live home; dev tooling must never write to it. */
export const UPSTREAM_HOME_DIRNAME = ".t3";
export const DESKTOP_APP_ID = "com.m3code.m3code";

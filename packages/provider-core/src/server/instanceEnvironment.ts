import type { ProviderInstanceEnvironment } from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

import { ProviderHost } from "./ProviderHost.ts";
import { expandHomeVariable } from "./pathExpansion.ts";

const AMBIENT_SECRET_EXACT_NAMES = new Set([
  "AWS_ACCESS_KEY_ID",
  "AWS_SECRET_ACCESS_KEY",
  "AWS_SESSION_TOKEN",
  "AWS_SECURITY_TOKEN",
  "GITHUB_TOKEN",
  "GH_TOKEN",
  "GH_ENTERPRISE_TOKEN",
  "GITLAB_TOKEN",
  "NPM_TOKEN",
  "NODE_AUTH_TOKEN",
  "PYPI_API_TOKEN",
  "EXPO_TOKEN",
  "EXPO_PREVIEW_TOKEN",
  "CLOUDFLARE_API_TOKEN",
  "VERCEL_TOKEN",
  "STRIPE_SECRET_KEY",
  "STRIPE_API_KEY",
  "SENTRY_AUTH_TOKEN",
  "DOCKER_PASSWORD",
  "T3CODE_DEV_AUTH_TOKEN",
  "T3CODE_AUTH_TOKEN",
]);

const AMBIENT_SECRET_PATTERNS = [
  /_SECRET_ACCESS_KEY$/i,
  /_PRIVATE_KEY$/i,
  /_PASSWORD$/i,
  /_SESSION_TOKEN$/i,
  /^T3CODE_.*(?:TOKEN|SECRET)$/i,
] as const;

export function isAmbientHostSecretName(name: string): boolean {
  const upper = name.toUpperCase();
  if (AMBIENT_SECRET_EXACT_NAMES.has(upper)) return true;
  return AMBIENT_SECRET_PATTERNS.some((pattern) => pattern.test(upper));
}

export function sanitizeHostEnvironment(baseEnv: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const sanitized: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(baseEnv)) {
    if (isAmbientHostSecretName(key)) continue;
    sanitized[key] = value;
  }
  return sanitized;
}

export const mergeProviderInstanceEnvironment = Effect.fn(function* (
  environment: ProviderInstanceEnvironment | undefined,
  baseEnv: NodeJS.ProcessEnv = process.env,
  options?: { readonly sanitize?: boolean },
) {
  const host = yield* Effect.serviceOption(ProviderHost);
  const sanitize =
    options?.sanitize ??
    (Option.isSome(host)
      ? yield* host.value.settings.get.pipe(
          Effect.map((settings) => settings.sanitizeProviderEnvironment),
          Effect.orElseSucceed(() => true),
        )
      : true);

  const initialEnv = sanitize ? sanitizeHostEnvironment(baseEnv) : baseEnv;
  if (!environment || environment.length === 0) {
    return initialEnv;
  }

  const home = yield* HostProcess.HomeDirectory;
  const windows = (yield* HostProcess.Platform) === "win32";
  const next: NodeJS.ProcessEnv = { ...initialEnv };
  for (const variable of environment) {
    // An unresolved secret reference carries no value; the registry resolves it for the provider.
    if (typeof variable.value !== "string") continue;
    // Windows reads names without regard to case, and a child gets the first spelling in sort
    // order. Upper case sorts first, so the configured value wins even where a spawn merges the
    // parent environment back in.
    const name = windows ? variable.name.toUpperCase() : variable.name;
    if (windows) {
      for (const inherited of Object.keys(next)) {
        if (inherited.toUpperCase() === name) delete next[inherited];
      }
    }
    next[name] = expandHomeVariable(name, variable.value, home);
  }
  return next;
});

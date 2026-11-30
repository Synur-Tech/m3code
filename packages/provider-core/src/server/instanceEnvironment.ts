import type { ProviderInstanceEnvironment } from "@t3tools/contracts";
import { stripAppImageRuntimeEnv } from "@t3tools/shared/appImageRuntimeEnv";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

import { ProviderHost } from "./ProviderHost.ts";
import { expandHomeVariable } from "./pathExpansion.ts";

const AMBIENT_SECRET_EXEMPT_NAMES = new Set([
  // OpenCode 1.x uses this env var for local server Basic Auth.
  "OPENCODE_SERVER_PASSWORD",
]);

const AMBIENT_SECRET_EXACT_NAMES = new Set([
  "AWS_ACCESS_KEY_ID",
  "AWS_SECRET_ACCESS_KEY",
  "AWS_SECRET_KEY",
  "AWS_SESSION_TOKEN",
  "AWS_SECURITY_TOKEN",
  "AWS_BEARER_TOKEN_BEDROCK",
  "AWS_WEB_IDENTITY_TOKEN_FILE",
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
  /^AWS_CONTAINER_CREDENTIALS_/i,
  /^AWS_CONTAINER_AUTHORIZATION_TOKEN/i,
  /_SECRET_ACCESS_KEY$/i,
  /_PRIVATE_KEY$/i,
  /_PASSWORD$/i,
  /_SESSION_TOKEN$/i,
  /^T3CODE_.*(?:TOKEN|SECRET)$/i,
] as const;

function isTruthyEnvFlag(value: string | undefined): boolean {
  if (value === undefined) return false;
  const normalized = value.trim().toLowerCase();
  return normalized === "1" || normalized === "true";
}

function findEnvFlag(
  env: NodeJS.ProcessEnv | null | undefined,
  targetUpper: string,
): string | undefined {
  if (!env) return undefined;
  let found: string | undefined;
  for (const [key, value] of Object.entries(env)) {
    if (key.toUpperCase() === targetUpper && value !== undefined) {
      found = value;
    }
  }
  return found;
}

export function usesClaudeBedrock(
  baseEnv: NodeJS.ProcessEnv,
  environment?: ProviderInstanceEnvironment,
  overrideEnv?: NodeJS.ProcessEnv | null,
): boolean {
  if (environment) {
    for (let i = environment.length - 1; i >= 0; i--) {
      const variable = environment[i];
      if (variable && variable.name.toUpperCase() === "CLAUDE_CODE_USE_BEDROCK") {
        if (typeof variable.value === "string") {
          return isTruthyEnvFlag(variable.value);
        }
      }
    }
  }
  const overrideFlag = findEnvFlag(overrideEnv, "CLAUDE_CODE_USE_BEDROCK");
  if (overrideFlag !== undefined) {
    return isTruthyEnvFlag(overrideFlag);
  }
  return isTruthyEnvFlag(findEnvFlag(baseEnv, "CLAUDE_CODE_USE_BEDROCK"));
}

export function isAmbientHostSecretName(name: string): boolean {
  const upper = name.toUpperCase();
  if (AMBIENT_SECRET_EXEMPT_NAMES.has(upper)) return false;
  if (AMBIENT_SECRET_EXACT_NAMES.has(upper)) return true;
  return AMBIENT_SECRET_PATTERNS.some((pattern) => pattern.test(upper));
}

export function sanitizeHostEnvironment(
  baseEnv: NodeJS.ProcessEnv,
  options?: {
    readonly preserveAws?: boolean;
  },
): NodeJS.ProcessEnv {
  const preserveAws = options?.preserveAws ?? false;
  const sanitized: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(baseEnv)) {
    if (preserveAws && key.toUpperCase().startsWith("AWS_")) {
      sanitized[key] = value;
      continue;
    }
    if (isAmbientHostSecretName(key)) continue;
    sanitized[key] = value;
  }
  return sanitized;
}

export const mergeProviderInstanceEnvironment = Effect.fn(function* (
  environment: ProviderInstanceEnvironment | undefined,
  baseEnv: NodeJS.ProcessEnv = process.env,
  options?: { readonly sanitize?: boolean; readonly preserveAws?: boolean },
) {
  // Commands the agent runs inherit this env; the AppImage mount's libraries would shadow the system's.
  const hostEnv = stripAppImageRuntimeEnv(baseEnv);
  const host = yield* Effect.serviceOption(ProviderHost);
  const sanitize =
    options?.sanitize ??
    (Option.isSome(host)
      ? yield* host.value.settings.get.pipe(
          Effect.map((settings) => settings.sanitizeProviderEnvironment),
          Effect.orElseSucceed(() => true),
        )
      : true);

  const initialEnv = sanitize
    ? sanitizeHostEnvironment(hostEnv, {
        preserveAws: options?.preserveAws ?? false,
      })
    : hostEnv;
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

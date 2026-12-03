#!/usr/bin/env bash
# Checks that what this fork added is still there and what it removed has not come back.
# Run after merging upstream. Edit the lists below when the fork changes.
set -u
cd "$(git rev-parse --show-toplevel)"
bad=0

# Fork-only paths that must keep existing.
required=(
  MIA_CHANGELOG.md
  packages/provider-omp
  packages/provider-noname
  apps/server/src/inference
  apps/server/src/inference/InferenceGateway.ts
)
for p in "${required[@]}"; do
  if [ -z "$(git ls-files -- "$p")" ]; then echo "Missing fork path: $p"; bad=1; fi
done

# Telemetry removed by this fork must not return.
pkgs='@clerk/|@sentry/|posthog|@opentelemetry/|@effect/opentelemetry'
hits=$(git ls-files -- 'package.json' '**/package.json' 'pnpm-workspace.yaml' ':!:.repos/**' | xargs grep -nE "\"?($pkgs)" 2>/dev/null)
if [ -n "$hits" ]; then echo "Telemetry dependencies present:"; echo "$hits"; bad=1; fi
files=$(git ls-files -- 'packages/shared/src/observability.ts' 'packages/shared/src/otelEnvironment.ts' 'packages/shared/src/telemetryId.ts')
if [ -n "$files" ]; then echo "Telemetry modules present:"; echo "$files"; bad=1; fi

# Runtime downloads must not come from upstream's releases: they share version numbers with this
# fork, so `t3 service install` / `t3 update` would silently install upstream T3 Code.
if ! grep -qE '^export const CLI_RELEASE_REPOSITORY = "Synur-Tech/m3code";' packages/shared/src/cliRelease.ts; then
  echo "packages/shared/src/cliRelease.ts: CLI_RELEASE_REPOSITORY must be Synur-Tech/m3code"; bad=1
fi

# Upstream merges reintroduce `.t3` / `com.t3tools.t3code`; M3 would then open upstream T3 Code's database.
if ! grep -qE '^export const DEFAULT_HOME_DIRNAME = "\.m3";' packages/shared/src/m3Identity.ts ||
  ! grep -qE '^export const DESKTOP_APP_ID = "com\.m3code\.m3code";' packages/shared/src/m3Identity.ts; then
  echo "packages/shared/src/m3Identity.ts: default home must be .m3 and app id com.m3code.m3code"; bad=1
fi
hits=$(git grep -nE '"com\.t3tools\.t3code(\.dev)?"|HomeDirectory, "\.t3"|homedir\(\), "\.t3"|T3CODE_HOME:-\$HOME/\.t3|else \{ Join-Path \$HOME "\.t3" \}' -- apps/desktop/src apps/desktop/scripts apps/server/src scripts ':!*.test.*' ':!apps/server/src/policy/**' 2>/dev/null)
if [ -n "$hits" ]; then echo "Upstream T3 Code identity in M3 code:"; echo "$hits"; bad=1; fi

exit $bad

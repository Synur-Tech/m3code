#!/usr/bin/env bash
# Synur-Tech's security invariants for the fork's patch queue. Upstream sync runs this from a
# trusted checkout of main against the merged tree, so an upstream merge cannot rewrite the check
# that guards it. Usage: check-synur-invariants.sh [tree]  (default: the current repository)
set -u
tree="$(git -C "${1:-.}" rev-parse --show-toplevel)" || exit 2
cd "$tree" || exit 2
bad=0
shipped_paths=(apps packages m3)
scanned_paths=("${shipped_paths[@]}" scripts infra)

fail() {
  echo "Synur invariant violated: $1"
  bad=1
}

# Tracked, non-test source lines under the given paths matching an extended regex, with
# comment-only lines dropped. Usage: source_matches <regex> <path>...
source_matches() {
  local regex="$1"
  shift
  git grep -nE "$regex" -- "$@" ':!*.test.*' ':!*.testkit.*' ':!.repos/**' \
    | grep -E '^[^:]+\.(ts|tsx|mts|cts|js|jsx|mjs|cjs):' \
    | grep -vE '^[^:]+:[0-9]+:[[:space:]]*(//|/\*|\*)'
}

# Whitespace-insensitive so formatter reflows do not trip the check.
settings_squashed="$(tr -d '[:space:]' < packages/contracts/src/settings.ts 2>/dev/null)"
expect_setting_default() {
  local key="$1" value="$2"
  case "$settings_squashed" in
    *"$key:Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed($value))"*) ;;
    *) fail "packages/contracts/src/settings.ts: $key must default to $value" ;;
  esac
}

if ! grep -qE '^export const DEFAULT_RUNTIME_MODE(: RuntimeMode)? = "approval-required";' \
  packages/contracts/src/providerPolicy.ts 2>/dev/null; then
  fail 'packages/contracts/src/providerPolicy.ts: DEFAULT_RUNTIME_MODE must be "approval-required"'
fi

expect_setting_default sanitizeProviderEnvironment true
expect_setting_default allowAgentAutoEnableScheduledTasks false

sweep="$(git ls-files -- '.github/workflows/pr-sweep.yml' '.github/workflows/pr-sweep.yaml')"
if [ -n "$sweep" ]; then
  fail "the unattended PR sweep workflow must stay removed: $sweep"
fi

credential_reads="$(source_matches '\.credentials\.json|claudeAiOauth' "${scanned_paths[@]}")"
if [ -n "$credential_reads" ]; then
  fail "source reads Claude OAuth credentials (.credentials.json / claudeAiOauth):"
  echo "$credential_reads"
fi

# cliproxyApi.ts asks a user-run CLIProxyAPI to call the endpoint with the proxy's own stored
# token (the `$TOKEN$` placeholder); M3 Code never holds the Claude credential itself.
oauth_usage_calls="$(source_matches 'api\.anthropic\.com/api/oauth/usage' "${scanned_paths[@]}" \
  | grep -vE '^apps/server/src/usage/cliproxyApi\.ts:')"
if [ -n "$oauth_usage_calls" ]; then
  fail "api.anthropic.com/api/oauth/usage is called outside apps/server/src/usage/cliproxyApi.ts:"
  echo "$oauth_usage_calls"
fi

# Reviewed files that pass the full host environment to a child, with the most spreads each may
# hold. A provider CLI must get the sanitized environment instead; a new or extra spread fails
# until someone reviews it and updates this list.
reviewed_env_spreads() {
  cat <<'EOF'
apps/desktop/scripts/dev-electron.mjs 1
apps/desktop/scripts/start-electron.mjs 1
apps/server/scripts/cli.ts 1
packages/ssh/src/launcherTestHarness.ts 1
apps/desktop/src/backend/DesktopBackendRecoveryProcess.ts 1
apps/desktop/src/snapShot/GlobalShiftShortcutProcess.ts 1
apps/desktop/src/snapShot/RegionSnapShot.ts 1
apps/desktop/src/snapShot/SnapShotAccessibilityProcess.ts 1
apps/server/src/process/ProcessLauncher.ts 1
apps/server/src/speech/native.ts 2
apps/server/src/device/AgentDeviceShim.ts 1
apps/server/src/device/DeviceService.ts 1
apps/server/src/device/sshDeviceScript.ts 2
apps/desktop/src/app/DesktopUninstall.ts 1
apps/server/src/cli/uninstall.ts 1
apps/server/src/serviceLauncher.ts 2
apps/server/src/vcs/VcsProcess.ts 1
apps/server/src/inference/LocalEngineManager.ts 2
apps/server/src/process/SpawnWorker.ts 1
packages/provider-acp/src/server/AcpSessionRuntime.ts 1
EOF
}
# Why each entry is safe:
# - dev-electron, start-electron, server/scripts/cli.ts: developer and build tooling, never shipped.
# - launcherTestHarness.ts: test harness for the SSH launcher.
# - DesktopBackendRecoveryProcess, snapShot/*, ProcessLauncher, speech/native, AgentDeviceShim,
#   DeviceService: re-run M3 Code's own bundled code as Node (ELECTRON_RUN_AS_NODE).
# - sshDeviceScript.ts: a script string that runs on the remote host, spreading that host's env.
# - DesktopUninstall, cli/uninstall, serviceLauncher: uninstall cleanup and the OS service
#   manager launching M3 Code itself.
# - VcsProcess.ts: the spread only feeds serverGitConfigEnv's lookups for git.
# - LocalEngineManager.ts: local model servers need host GPU and driver variables.
# - SpawnWorker.ts: fallback only when a caller passes no env; provider launches pass one.
# - AcpSessionRuntime.ts: used only when the adapter opts into extendEnv or passes no env.
unreviewed_env_spreads="$(source_matches '\.\.\.process\.env' "${shipped_paths[@]}" \
  | cut -d: -f1 | sort | uniq -c \
  | awk 'NR == FNR { allowed[$1] = $2; next }
         !($2 in allowed) { print $2 ": " $1 " spread(s), not in the reviewed list"; next }
         $1 > allowed[$2] { print $2 ": " $1 " spread(s), reviewed for " allowed[$2] }' \
    <(reviewed_env_spreads) -)"
if [ -n "$unreviewed_env_spreads" ]; then
  fail "child processes get the full host environment (...process.env) in unreviewed code:"
  echo "$unreviewed_env_spreads"
fi

exit $bad

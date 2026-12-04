#!/usr/bin/env bash
# Synur-Tech's security invariants for the fork's patch queue. Upstream sync runs this from a
# trusted checkout of main against the merged tree, so an upstream merge cannot rewrite the check
# that guards it. Usage: check-synur-invariants.sh [tree]  (default: the current repository)
set -u
tree="$(git -C "${1:-.}" rev-parse --show-toplevel)" || exit 2
cd "$tree" || exit 2
grep_errors="$(mktemp)" || exit 2
trap 'rm -f "$grep_errors"' EXIT
bad=0
shipped_paths=(apps packages m3)
scanned_paths=("${shipped_paths[@]}" scripts infra)

fail() {
  echo "Synur invariant violated: $1"
  bad=1
}

code_file='\.(ts|tsx|mts|cts|js|jsx|mjs|cjs)$'
# A line that is only a comment: `//`, or `/*`/`*` text whose first `*/`, if any, ends the line.
comment_only_line='^[[:space:]]*(//|(/\*|\*+($|[^*/]))([^*]|\*+[^*/])*(\*+/?)?[[:space:]]*$)'

# Every check reads committed (index) content: a tree's .gitattributes can re-encode the checkout
# (working-tree-encoding), so its files may not hold the text that ships.
committed_file() {
  git cat-file blob ":$1" 2>/dev/null
}

# Committed, non-test source lines under the given paths matching an extended regex, as
# "<shell-quoted path><TAB><line>:<text>", with comment-only lines dropped. `-a` and `-z` keep
# the tree's .gitattributes (binary, -diff) and unusual file names from hiding a match. Returns 2
# when git grep fails or reports an error: it skips a blob it cannot read and still exits 0 or 1.
# Usage: source_matches <regex> <path>...
source_matches() {
  local regex="$1" file line_number text grep_status
  shift
  git grep --cached -anzE "$regex" -- "$@" ':!*.test.*' ':!*.testkit.*' ':!.repos/**' \
    2>"$grep_errors" | while IFS= read -r -d '' file && IFS= read -r -d '' line_number && IFS= read -r text; do
      [[ "$file" =~ $code_file ]] || continue
      [[ "$text" =~ $comment_only_line ]] && continue
      printf '%q\t%s:%s\n' "$file" "$line_number" "$text"
    done
  grep_status="${PIPESTATUS[0]}"
  if [ "$grep_status" -gt 1 ] || [ -s "$grep_errors" ]; then
    echo "git grep failed with status $grep_status while scanning for: $regex" >&2
    cat "$grep_errors" >&2
    return 2
  fi
}

# Whitespace-insensitive so formatter reflows do not trip the check. Every definition of the key
# (other than the optional patch field) must be the expected default, so a decoy elsewhere in the
# file cannot stand in for the real one.
settings_squashed="$(committed_file packages/contracts/src/settings.ts | tr -d '[:space:]')"
key_start='(^|[^A-Za-z0-9_$])'
count_settings_matches() {
  printf '%s' "$settings_squashed" | grep -oE "$key_start$1" | wc -l
}
expect_setting_default() {
  local key="$1" value="$2" definitions patch_fields expected
  definitions="$(count_settings_matches "[\"']?$key[\"']?:")"
  patch_fields="$(count_settings_matches "$key:Schema\.optionalKey\(Schema\.Boolean\)")"
  expected="$(count_settings_matches \
    "$key:Schema\.Boolean\.pipe\(Schema\.withDecodingDefault\(Effect\.succeed\($value\)\),?\)")"
  if [ "$expected" -eq 0 ] || [ $((definitions - patch_fields)) -ne "$expected" ]; then
    fail "packages/contracts/src/settings.ts: $key must default to $value"
  fi
}

if ! committed_file packages/contracts/src/providerPolicy.ts \
  | grep -qE '^export const DEFAULT_RUNTIME_MODE(: RuntimeMode)? = "approval-required";'; then
  fail 'packages/contracts/src/providerPolicy.ts: DEFAULT_RUNTIME_MODE must be "approval-required"'
fi

expect_setting_default sanitizeProviderEnvironment true
expect_setting_default allowAgentAutoEnableScheduledTasks false
expect_setting_default allowOutOfWorkspaceFileReads false

sweep="$(git ls-files -- '.github/workflows/pr-sweep.yml' '.github/workflows/pr-sweep.yaml')"
if [ -n "$sweep" ]; then
  fail "the unattended PR sweep workflow must stay removed: $sweep"
fi

credential_reads="$(source_matches '\.credentials\.json|claudeAiOauth' "${scanned_paths[@]}")" || exit 2
if [ -n "$credential_reads" ]; then
  fail "source reads Claude OAuth credentials (.credentials.json / claudeAiOauth):"
  echo "$credential_reads"
fi

cursor_runner=packages/provider-cursor/src/server/CursorAgentSdkProcessRunner.ts
cursor_sanitizes="$(source_matches 'sanitizeHostEnvironment\(' "$cursor_runner")" || exit 2
if [ -z "$cursor_sanitizes" ]; then
  fail "$cursor_runner must pass the Cursor SDK worker a sanitizeHostEnvironment result"
fi

# cliproxyApi.ts asks a user-run CLIProxyAPI to call the endpoint with the proxy's own stored
# token (the `$TOKEN$` placeholder); M3 Code never holds the Claude credential itself.
oauth_usage_matches="$(source_matches 'api\.anthropic\.com/api/oauth/usage' "${scanned_paths[@]}")" \
  || exit 2
oauth_usage_calls="$(printf '%s\n' "$oauth_usage_matches" \
  | grep -v -e '^$' -e "^apps/server/src/usage/cliproxyApi\.ts$(printf '\t')")"
if [ -n "$oauth_usage_calls" ]; then
  fail "api.anthropic.com/api/oauth/usage is called outside apps/server/src/usage/cliproxyApi.ts:"
  echo "$oauth_usage_calls"
fi

release_source="$(committed_file packages/shared/src/cliRelease.ts)"
if ! printf '%s\n' "$release_source" \
  | grep -qE '^export const CLI_RELEASE_REPOSITORY = "Synur-Tech/m3code";$'; then
  fail "packages/shared/src/cliRelease.ts: CLI_RELEASE_REPOSITORY must be Synur-Tech/m3code"
fi

# MCP `${NAME}` references must resolve against what a provider is launched with (sanitized), so
# the expansion module may not read the raw host or login-shell environment itself.
mcp_references=apps/server/src/mcp/mcpEnvironmentReferences.ts
raw_env_reader='HostProcess\.Environment|process\.env|readLoginShell|LoginShellEnvironment|refreshPathFromLoginShell|os-jank'
if [ -z "$(committed_file "$mcp_references")" ]; then
  fail "$mcp_references is missing; the MCP reference check has nothing to inspect"
fi
mcp_raw_env_reads="$(source_matches "$raw_env_reader" "$mcp_references")" || exit 2
if [ -n "$mcp_raw_env_reads" ]; then
  fail "$mcp_references must expand references from the sanitized provider environment:"
  echo "$mcp_raw_env_reads"
fi

shipped_sources=('apps/*/src/*' 'packages/*/src/*')
host_end='([^A-Za-z0-9_$-]|$)'
# OTLP: exporter packages, Effect's Otlp modules, the exporter env vars and collector paths. The
# `otlp*Enabled: false` diagnostics flags in the server contract name OTLP without exporting.
telemetry_reference='[Pp]ost[Hh]og|@opentelemetry/exporter-|@effect/opentelemetry|observability/Otlp'
telemetry_reference+='|Otlp(Tracer|Logger|Metrics|Exporter)|OTEL_EXPORTER_OTLP|/v1/(traces|metrics|logs)'"$host_end"
telemetry_reference+='|@clerk/|clerk\.(com|dev|accounts\.dev|t3\.codes)'"$host_end"
telemetry_reference+='|@sentry/|sentry\.io'"$host_end"
telemetry_reference+='|@amplitude/|amplitude-js|amplitude\.com'"$host_end"
telemetry_reference+='|@segment/|analytics-node|(^|[^A-Za-z0-9_$])segment\.(io|com)'"$host_end"
telemetry_reference+='|@datadog/|dd-trace|datadoghq\.(com|eu)'
telemetry_matches="$(source_matches "$telemetry_reference" "${shipped_sources[@]}")" || exit 2
# botBadgeImages.ts lists Segment's tracking pixel so PR descriptions hide it, never loading it.
telemetry_sources="$(printf '%s\n' "$telemetry_matches" \
  | grep -v -e '^$' -e "^apps/mobile/src/features/pull-requests/botBadgeImages\.ts$(printf '\t')")"
if [ -n "$telemetry_sources" ]; then
  fail "shipped source references a telemetry, analytics or Clerk SDK or endpoint:"
  echo "$telemetry_sources"
fi
telemetry_package='"(@?posthog[^"]*|@opentelemetry/exporter-[^"]*|@clerk/[^"]*|@sentry/[^"]*'
telemetry_package+='|@amplitude/[^"]*|amplitude-js|@segment/[^"]*|analytics-node|dd-trace|@datadog/[^"]*)"[[:space:]]*:'
telemetry_dependencies="$(git grep --cached -nE "$telemetry_package" \
  -- package.json 'apps/*/package.json' 'packages/*/package.json' 2>"$grep_errors")"
if [ $? -gt 1 ] || [ -s "$grep_errors" ]; then
  echo "git grep failed while scanning package.json dependencies" >&2
  cat "$grep_errors" >&2
  exit 2
fi
if [ -n "$telemetry_dependencies" ]; then
  fail "a shipped package depends on a telemetry, analytics or Clerk SDK:"
  echo "$telemetry_dependencies"
fi

# Reviewed files that hand over the full host environment (`...process.env`, `env: process.env`,
# `Object.assign(x, process.env)`, the inline `...(yield* HostProcess.Environment)` spread,
# `env: yield* HostProcess.Environment`, or a `?? process.env` / `?? hostEnvironment` fallback), with
# the most such lines each may hold. A provider CLI must get the sanitized environment instead; a new
# or extra site fails until someone reviews it here. Only those literal forms are caught: binding
# HostProcess.Environment to a variable and spreading that variable passes unnoticed.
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
apps/server/src/serviceLauncher.ts 3
apps/server/src/vcs/VcsProcess.ts 1
apps/server/src/inference/LocalEngineManager.ts 2
apps/server/src/process/SpawnWorker.ts 1
packages/provider-acp/src/server/AcpSessionRuntime.ts 1
apps/desktop/src/app/DesktopPreReadyPlatform.ts 3
apps/server/src/cli/consoleStdin.ts 1
apps/server/src/workspace/hostDrivePath.ts 1
apps/server/src/preview/ServerBrowserContexts.ts 1
apps/server/src/terminal/Manager.ts 1
apps/server/src/process/agentScope.ts 1
packages/shared/src/shell.ts 1
packages/provider-core/src/server/maintenanceResolver.ts 4
apps/server/src/provider/Drivers/ClaudeSkills.ts 1
apps/server/src/provider/ClaudeProvider.ts 1
apps/server/src/provider/Drivers/ClaudeHome.ts 1
apps/server/src/provider/antigravityAuthSupport.ts 4
apps/server/src/textGeneration/CodexTextGeneration.ts 1
packages/provider-cursor/src/server/textGeneration.ts 1
packages/provider-opencode/src/server/OpenCodeServerOwner.ts 1
packages/provider-acp-registry/src/server/AcpRegistrySupport.ts 5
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
# - DesktopPreReadyPlatform.ts, consoleStdin.ts: read host variables to decide startup flags; no
#   child process receives them.
# - hostDrivePath.ts: runs the OS's own wslpath to translate a drive path; no agent receives it.
# - ServerBrowserContexts.ts: the preview browser M3 Code drives itself, not an agent CLI.
# - terminal/Manager.ts: the user's own terminal; createTerminalSpawnEnv and the sanitize setting
#   filter it before launch.
# - agentScope.ts, shared/shell.ts: only resolve a command path against PATH; no child gets the env.
# - maintenanceResolver.ts: npm/pnpm/bun update lookups need the host's registry, proxy and auth
#   configuration, exactly as the provider updater runs them.
# - ClaudeSkills.ts: reads CLAUDE_CONFIG_DIR to find skill files; no child process is spawned.
# - ClaudeProvider, ClaudeHome, antigravityAuthSupport, CodexTextGeneration, cursor textGeneration,
#   OpenCodeServerOwner, AcpRegistrySupport: fallbacks for callers that pass no env; every driver
#   passes mergeProviderInstanceEnvironment's sanitized result.
whole_name='([^.A-Za-z0-9_$[]|$)'
host_env_handover='\.\.\.process\.env|[Ee]nv:[[:space:]]*process\.env'"$whole_name"
host_env_handover+='|Object\.assign\(.*,[[:space:]]*process\.env'"$whole_name"
host_env_handover+='|\.\.\.\(yield\*[[:space:]]*HostProcess\.Environment\)'
host_env_handover+='|[Ee]nv:[[:space:]]*yield\*[[:space:]]*HostProcess\.Environment'
host_env_handover+='|\?\?[[:space:]]*(process\.env|hostEnvironment)'"$whole_name"
env_handover_matches="$(source_matches "$host_env_handover" "${shipped_paths[@]}")" || exit 2
unreviewed_env_spreads="$(printf '%s\n' "$env_handover_matches" \
  | grep -v '^$' \
  | cut -f1 \
  | awk 'NR == FNR { allowed[$1] = $2; next }
         { sites[$0]++ }
         END {
           for (file in sites) {
             if (!(file in allowed)) print file ": " sites[file] " site(s), not in the reviewed list"
             else if (sites[file] > allowed[file]) print file ": " sites[file] " site(s), reviewed for " allowed[file]
           }
         }' \
    <(reviewed_env_spreads) - | sort)"
if [ -n "$unreviewed_env_spreads" ]; then
  fail "child processes get the full host environment (process.env or an inline HostProcess.Environment spread) in unreviewed code:"
  echo "$unreviewed_env_spreads"
fi

exit $bad

#!/usr/bin/env bash
set -euo pipefail

REPO="${M3_UPDATE_REPO:-Synur-Tech/m3code}"
TAG="${M3_UPDATE_TAG:-main-latest}"
APP_NAME="M3 Code (Beta).app"
APP_DIR="/Applications"
APP_DEST="${APP_DIR}/${APP_NAME}"
STATE_FILE="${HOME}/.m3-local-installed-sha"
LOCK_FILE="${HOME}/.m3-local-update.lockfile"
EX_TEMPFAIL=75
FORCE=0
RELAUNCH=0
SKIP_IF_RUNNING=0

for arg in "$@"; do
  case "$arg" in
    --force) FORCE=1 ;;
    --relaunch) RELAUNCH=1 ;;
    --skip-if-running) SKIP_IF_RUNNING=1 ;;
    -h|--help)
      echo "Usage: $(basename "$0") [--force] [--relaunch] [--skip-if-running]"
      exit 0
      ;;
    *)
      echo "Unknown option: $arg" >&2
      exit 1
      ;;
  esac
done

is_app_running() {
  # Escape regex metacharacters in the literal bundle path so "(Beta)" and ".app" match literally.
  pgrep -f '^/Applications/M3 Code \(Beta\)\.app/Contents/MacOS/' >/dev/null 2>&1
}

# Hold a flock(2) lock on fd 9 for the whole run; the kernel releases it when the process exits.
acquire_lock() {
  local lockf_status=0
  exec 9>"$LOCK_FILE"
  lockf -s -t 0 9 || lockf_status=$?
  if [ "$lockf_status" -eq "$EX_TEMPFAIL" ]; then
    echo "Another m3-update process is already running; exiting." >&2
    exit 0
  elif [ "$lockf_status" -ne 0 ]; then
    echo "Could not lock ${LOCK_FILE} (lockf exit ${lockf_status})." >&2
    exit 1
  fi
}

TMP_DIR="$(mktemp -d)"
STAGED_APP="${APP_DIR}/.${APP_NAME}.new.$$"
# Fixed path so a run killed mid-swap leaves a backup the next run can find and restore.
BACKUP_APP="${APP_DIR}/.${APP_NAME}.m3-update-backup"
SWAP_IN_PROGRESS=0

restore_backup_if_needed() {
  if [ "$SWAP_IN_PROGRESS" -eq 1 ] && [ ! -d "$APP_DEST" ] && [ -d "$BACKUP_APP" ]; then
    if mv "$BACKUP_APP" "$APP_DEST"; then
      echo "Restored previous installation from ${BACKUP_APP}." >&2
    else
      echo "ERROR: Failed to restore ${APP_DEST}; previous installation preserved at ${BACKUP_APP}." >&2
    fi
  fi
}

recover_interrupted_swap() {
  [ -d "$BACKUP_APP" ] || return 0
  if [ -d "$APP_DEST" ]; then
    rm -rf "$BACKUP_APP"
  elif mv "$BACKUP_APP" "$APP_DEST"; then
    echo "Restored ${APP_DEST} from a previously interrupted update." >&2
  else
    echo "ERROR: Failed to restore ${APP_DEST} from ${BACKUP_APP}." >&2
    exit 1
  fi
}

cleanup() {
  restore_backup_if_needed
  rm -rf "$TMP_DIR" "$STAGED_APP"
}
trap cleanup EXIT
# Signals exit so the EXIT trap runs rollback and cleanup exactly once.
trap 'exit 129' HUP
trap 'exit 130' INT
trap 'exit 143' TERM

acquire_lock
recover_interrupted_swap

if ! gh release download "$TAG" -R "$REPO" -p latest-main.json -D "$TMP_DIR" >/dev/null 2>&1; then
  # Missing during a --clobber re-upload or before the first publish; the next scheduled run retries.
  echo "Could not fetch latest-main.json from '$TAG' on $REPO; leaving the current install untouched." >&2
  exit 1
fi

REMOTE_SHA="$(jq -r '.sha' "$TMP_DIR/latest-main.json")"
REMOTE_VER="$(jq -r '.version' "$TMP_DIR/latest-main.json")"
ASSET="$(jq -r '.asset' "$TMP_DIR/latest-main.json")"
LOCAL_SHA=""
[ -f "$STATE_FILE" ] && LOCAL_SHA="$(cat "$STATE_FILE")"

# A missing bundle overrides the recorded SHA so an interrupted or deleted install is reinstalled.
if [ "$FORCE" -eq 0 ] && [ "$REMOTE_SHA" = "$LOCAL_SHA" ] && [ -d "$APP_DEST" ]; then
  echo "M3 Code is already up to date (${REMOTE_SHA:0:10})."
  exit 0
fi

if [ "$SKIP_IF_RUNNING" -eq 1 ] && is_app_running; then
  echo "M3 Code ${REMOTE_VER} (${REMOTE_SHA:0:10}) is available, but the app is currently running — skipping background swap."
  exit 0
fi

echo "Updating M3 Code to ${REMOTE_VER} (${REMOTE_SHA:0:10})..."
gh release download "$TAG" -R "$REPO" -p "$ASSET" -D "$TMP_DIR"

EXTRACT_DIR="$TMP_DIR/extract"
mkdir -p "$EXTRACT_DIR"
ditto -x -k "$TMP_DIR/$ASSET" "$EXTRACT_DIR"

NEW_APP="$EXTRACT_DIR/$APP_NAME"
if [ ! -d "$NEW_APP" ]; then
  echo "Expected '$APP_NAME' inside $ASSET, not found." >&2
  exit 1
fi

# Stage the complete replacement on the destination volume before touching the installed bundle.
ditto "$NEW_APP" "$STAGED_APP"
xattr -dr com.apple.quarantine "$STAGED_APP" 2>/dev/null || true

WAS_RUNNING=0
if is_app_running; then
  WAS_RUNNING=1
  if [ "$SKIP_IF_RUNNING" -eq 1 ]; then
    echo "M3 Code started while downloading — skipping background swap."
    exit 0
  fi
  if [ "$RELAUNCH" -eq 1 ]; then
    osascript -e 'tell application "M3 Code (Beta)" to quit' >/dev/null 2>&1 || true
    waited=0
    while is_app_running && [ "$waited" -lt 15 ]; do
      sleep 1
      waited=$((waited + 1))
    done
    if is_app_running; then
      echo "M3 Code did not exit within 15s — aborting swap to keep current install intact." >&2
      exit 1
    fi
  fi
fi

# Swap into place while preserving the previous bundle until the move succeeds.
SWAP_IN_PROGRESS=1
if [ -d "$APP_DEST" ]; then
  mv "$APP_DEST" "$BACKUP_APP"
fi

if ! mv "$STAGED_APP" "$APP_DEST"; then
  restore_backup_if_needed
  SWAP_IN_PROGRESS=0
  exit 1
fi

SWAP_IN_PROGRESS=0
rm -rf "$BACKUP_APP"
printf '%s\n' "$REMOTE_SHA" > "$STATE_FILE"

echo "Installed ${APP_DEST} (${REMOTE_SHA:0:10})."
if [ "$WAS_RUNNING" -eq 1 ]; then
  if [ "$RELAUNCH" -eq 1 ]; then
    open -a "$APP_DEST"
  else
    echo "M3 Code was running — quit and reopen it to use the new build (or pass --relaunch)."
  fi
fi

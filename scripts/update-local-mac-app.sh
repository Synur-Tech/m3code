#!/usr/bin/env bash
set -euo pipefail

REPO="${M3_UPDATE_REPO:-Synur-Tech/m3code}"
TAG="${M3_UPDATE_TAG:-main-latest}"
APP_NAME="M3 Code (Beta).app"
APP_DIR="/Applications"
APP_DEST="${APP_DIR}/${APP_NAME}"
STATE_FILE="${HOME}/.m3-local-installed-sha"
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

TMP_DIR="$(mktemp -d)"
STAGED_APP="${APP_DIR}/.${APP_NAME}.new.$$"
BACKUP_APP="${APP_DIR}/.${APP_NAME}.prev.$$"
cleanup() {
  rm -rf "$TMP_DIR" "$STAGED_APP"
}
trap cleanup EXIT

if ! gh release download "$TAG" -R "$REPO" -p latest-main.json -D "$TMP_DIR" >/dev/null 2>&1; then
  echo "No '$TAG' release found yet on $REPO." >&2
  exit 1
fi

REMOTE_SHA="$(jq -r '.sha' "$TMP_DIR/latest-main.json")"
REMOTE_VER="$(jq -r '.version' "$TMP_DIR/latest-main.json")"
ASSET="$(jq -r '.asset' "$TMP_DIR/latest-main.json")"
LOCAL_SHA=""
[ -f "$STATE_FILE" ] && LOCAL_SHA="$(cat "$STATE_FILE")"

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

# Swap into place and preserve the previous bundle until the move succeeds.
HAD_EXISTING=0
if [ -d "$APP_DEST" ]; then
  HAD_EXISTING=1
  mv "$APP_DEST" "$BACKUP_APP"
fi

if ! mv "$STAGED_APP" "$APP_DEST"; then
  if [ "$HAD_EXISTING" -eq 1 ] && [ -d "$BACKUP_APP" ]; then
    mv "$BACKUP_APP" "$APP_DEST" || true
  fi
  echo "Failed to swap staged bundle into ${APP_DEST}; previous installation restored." >&2
  exit 1
fi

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

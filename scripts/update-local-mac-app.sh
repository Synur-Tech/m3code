#!/usr/bin/env bash
set -euo pipefail

REPO="${M3_UPDATE_REPO:-Synur-Tech/m3code}"
TAG="${M3_UPDATE_TAG:-main-latest}"
APP_NAME="M3 Code (Beta).app"
APP_DEST="/Applications/${APP_NAME}"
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

TMP_DIR="$(mktemp -d)"
trap 'rm -rf "$TMP_DIR"' EXIT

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

WAS_RUNNING=0
if pgrep -x "M3 Code (Beta)" >/dev/null 2>&1; then
  WAS_RUNNING=1
  if [ "$SKIP_IF_RUNNING" -eq 1 ]; then
    echo "M3 Code ${REMOTE_VER} (${REMOTE_SHA:0:10}) is available, but the app is currently running — skipping background swap."
    exit 0
  fi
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

if [ "$WAS_RUNNING" -eq 1 ] && [ "$RELAUNCH" -eq 1 ]; then
  osascript -e 'tell application "M3 Code (Beta)" to quit' >/dev/null 2>&1 || true
  sleep 2
fi

rm -rf "$APP_DEST"
ditto "$NEW_APP" "$APP_DEST"
xattr -dr com.apple.quarantine "$APP_DEST" 2>/dev/null || true
printf '%s\n' "$REMOTE_SHA" > "$STATE_FILE"

echo "Installed ${APP_DEST} (${REMOTE_SHA:0:10})."
if [ "$WAS_RUNNING" -eq 1 ]; then
  if [ "$RELAUNCH" -eq 1 ]; then
    open -a "$APP_DEST"
  else
    echo "M3 Code was running — quit and reopen it to use the new build (or pass --relaunch)."
  fi
fi

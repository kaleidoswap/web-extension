#!/usr/bin/env bash

set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
DIST_DIR="${DIST_DIR:-$ROOT_DIR/dist}"
OUTPUT_DIR="${OUTPUT_DIR:-$ROOT_DIR/release}"
PACKAGE_NAME="${PACKAGE_NAME:-kaleidoswap-extension}"
SKIP_GPG_SIGN="${SKIP_GPG_SIGN:-0}"

require_command() {
  if ! command -v "$1" >/dev/null 2>&1; then
    echo "Error: required command '$1' is not installed." >&2
    exit 1
  fi
}

checksum_file() {
  local target_file="$1"

  if command -v sha256sum >/dev/null 2>&1; then
    sha256sum "$target_file"
    return
  fi

  if command -v shasum >/dev/null 2>&1; then
    shasum -a 256 "$target_file"
    return
  fi

  echo "Error: neither sha256sum nor shasum is installed." >&2
  exit 1
}

require_command node
require_command zip

if [ -z "${CI_COMMIT_SHORT_SHA:-}" ] || [ -z "${CI_COMMIT_REF_SLUG:-}" ]; then
  require_command git
fi

if [ ! -d "$DIST_DIR" ]; then
  echo "Error: build output directory '$DIST_DIR' does not exist. Run the build first." >&2
  exit 1
fi

if [ ! -f "$ROOT_DIR/manifest.json" ]; then
  echo "Error: manifest.json not found in '$ROOT_DIR'." >&2
  exit 1
fi

VERSION="${VERSION:-$(node -e "console.log(JSON.parse(require('fs').readFileSync('manifest.json', 'utf8')).version)" 2>/dev/null)}"
SHORT_SHA="${CI_COMMIT_SHORT_SHA:-$(git -C "$ROOT_DIR" rev-parse --short HEAD)}"
REF_SLUG="${CI_COMMIT_REF_SLUG:-$(git -C "$ROOT_DIR" rev-parse --abbrev-ref HEAD | tr '/ ' '--')}"
ARCHIVE_BASENAME="${PACKAGE_NAME}-${VERSION}-${REF_SLUG}-${SHORT_SHA}"
ZIP_PATH="$OUTPUT_DIR/${ARCHIVE_BASENAME}.zip"
CHECKSUM_PATH="$OUTPUT_DIR/${ARCHIVE_BASENAME}.sha256"
SIGNATURE_PATH="${ZIP_PATH}.asc"

mkdir -p "$OUTPUT_DIR"

echo "Packaging extension from '$DIST_DIR'..."
# Zip the built extension only. Strip:
#   - .map files (we run vite with sourcemap: 'hidden' so they're generated
#     for debugging but should never ship in a closed-beta zip)
#   - .DS_Store + Thumbs.db noise that macOS / Windows leave behind
#   - any nested __MACOSX directories
# Docs (CHANGELOG, install guide, quick start) live on the release page,
# not inside the zip — keep the archive to just-the-extension.
(cd "$DIST_DIR" && zip -rq "$ZIP_PATH" . \
  -x '*.map' \
  -x '*/.DS_Store' '.DS_Store' \
  -x '*/Thumbs.db' 'Thumbs.db' \
  -x '__MACOSX/*')

echo "Writing SHA-256 checksum..."
(cd "$OUTPUT_DIR" && checksum_file "$(basename "$ZIP_PATH")" > "$(basename "$CHECKSUM_PATH")")

if [ "$SKIP_GPG_SIGN" = "1" ]; then
  echo "Skipping GPG signing because SKIP_GPG_SIGN=1."
  echo "Created:"
  echo "  - $ZIP_PATH"
  echo "  - $CHECKSUM_PATH"
  exit 0
fi

require_command gpg

if [ -z "${GPG_PRIVATE_KEY:-}" ] && [ -z "${GPG_PRIVATE_KEY_BASE64:-}" ]; then
  echo "Error: set GPG_PRIVATE_KEY or GPG_PRIVATE_KEY_BASE64 to create a signed archive." >&2
  exit 1
fi

GNUPG_HOME="$(mktemp -d)"
KEY_FILE="$(mktemp)"

cleanup() {
  rm -f "$KEY_FILE"
  rm -rf "$GNUPG_HOME"
}
trap cleanup EXIT

chmod 700 "$GNUPG_HOME"
export GNUPGHOME="$GNUPG_HOME"

if [ -n "${GPG_PRIVATE_KEY_BASE64:-}" ]; then
  if base64 --help 2>&1 | grep -q -- '-d'; then
    printf '%s' "$GPG_PRIVATE_KEY_BASE64" | base64 -d > "$KEY_FILE"
  else
    printf '%s' "$GPG_PRIVATE_KEY_BASE64" | base64 -D > "$KEY_FILE"
  fi
else
  printf '%s' "$GPG_PRIVATE_KEY" > "$KEY_FILE"
fi

# The passphrase goes in on fd 3, never in argv where `ps` can read it.
gpg_with_passphrase() {
  if [ -n "${GPG_PASSPHRASE:-}" ]; then
    gpg --pinentry-mode loopback --passphrase-fd 3 "$@" 3<<<"$GPG_PASSPHRASE"
  else
    gpg "$@"
  fi
}

gpg_with_passphrase --batch --yes --import "$KEY_FILE" >/dev/null 2>&1

SIGN_ARGS=(--batch --yes --armor --pinentry-mode loopback --detach-sign --output "$SIGNATURE_PATH")
if [ -n "${GPG_KEY_ID:-}" ]; then
  SIGN_ARGS+=(--local-user "$GPG_KEY_ID")
fi

echo "Signing archive..."
gpg_with_passphrase "${SIGN_ARGS[@]}" "$ZIP_PATH"

echo "Created:"
echo "  - $ZIP_PATH"
echo "  - $SIGNATURE_PATH"
echo "  - $CHECKSUM_PATH"

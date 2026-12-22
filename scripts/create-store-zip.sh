#!/usr/bin/env bash
# Zip dist/ for the Chrome Web Store: manifest.json at the root, no source maps
# or OS clutter (same rules as the signed beta zip). Prints the zip path.
set -euo pipefail
DIST_DIR="${DIST_DIR:-dist}"
OUT_DIR="${OUT_DIR:-store}"
[ -f "$DIST_DIR/manifest.json" ] || { echo "No $DIST_DIR/manifest.json — build first." >&2; exit 1; }
VERSION_NAME="$(node -p "require('./$DIST_DIR/manifest.json').version_name")"
mkdir -p "$OUT_DIR"
ZIP_PATH="$(cd "$OUT_DIR" && pwd)/kaleidoswap-extension-$VERSION_NAME-store.zip"
rm -f "$ZIP_PATH"
(cd "$DIST_DIR" && zip -rq -X "$ZIP_PATH" . \
  -x '*.map' \
  -x '*/.DS_Store' '.DS_Store' \
  -x '*/Thumbs.db' 'Thumbs.db' \
  -x '__MACOSX/*')
unzip -p "$ZIP_PATH" manifest.json > /dev/null
echo "$ZIP_PATH"

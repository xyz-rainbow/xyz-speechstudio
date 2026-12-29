#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"
echo "Starting Speech Studio (tauri dev)..."
exec npm run tauri dev

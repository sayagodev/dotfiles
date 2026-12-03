#!/usr/bin/env bash
# Prueba E2E del CLI y del servidor MCP contra el Hyprland real.
# Requiere: jq, kitty, grim y una sesión Hyprland activa.
set -euo pipefail

ROOT="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

if [[ ! -f dist/cli.js || ! -f dist/mcp.js ]]; then
  echo "Falta compilar. Ejecuta: ./node_modules/.bin/tsc -p tsconfig.json" >&2
  exit 1
fi

command -v jq >/dev/null || { echo "Falta jq" >&2; exit 1; }
command -v kitty >/dev/null || { echo "Falta kitty" >&2; exit 1; }
command -v grim >/dev/null || { echo "Falta grim" >&2; exit 1; }

TMP="${TMPDIR:-/tmp}"
SHOT="$TMP/opencode-remote-e2e.png"
TITLE="oc-e2e-$$"

kitty --title "$TITLE" >/dev/null 2>&1 &
KPID=$!

cleanup() {
  kill "$KPID" 2>/dev/null || true
  node dist/cli.js close "title:$TITLE" >/dev/null 2>&1 || true
}
trap cleanup EXIT

echo "== doctor =="
node dist/cli.js doctor --json | jq -e '.ok == true' >/dev/null

echo "== windows =="
node dist/cli.js windows --json | jq -e 'type == "array"' >/dev/null

echo "== esperar ventana de prueba =="
for _ in $(seq 1 30); do
  if node dist/cli.js windows --json |
    jq -e --arg t "$TITLE" 'any(.[]; .title == $t)' >/dev/null; then
    break
  fi
  sleep 0.2
done
node dist/cli.js windows --json |
  jq -e --arg t "$TITLE" 'any(.[]; .title == $t)' >/dev/null

echo "== focus =="
node dist/cli.js focus "title:$TITLE" >/dev/null
node dist/cli.js active --json |
  jq -e --arg t "$TITLE" '.title == $t' >/dev/null

echo "== close =="
node dist/cli.js close "title:$TITLE" >/dev/null
sleep 0.5
node dist/cli.js windows --json |
  jq -e --arg t "$TITLE" 'any(.[]; .title == $t) | not' >/dev/null

echo "== workspace actual =="
CURRENT_WS="$(hyprctl activeworkspace -j | jq -r '.id')"
node dist/cli.js workspace "$CURRENT_WS" >/dev/null

echo "== screenshot =="
node dist/cli.js screenshot "$SHOT" >/dev/null
file "$SHOT" | grep -q "PNG image data"

echo "== MCP smoke =="
node test/mcp-smoke.mjs

echo "== Wayland MCP smoke =="
node test/wayland-smoke.mjs

echo "E2E OK"

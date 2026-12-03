#!/usr/bin/env bash
# Prueba E2E del camino web por accesibilidad con Playwright CLI.
# No usa capturas para localizar elementos: lee el snapshot y busca texto.
set -euo pipefail

command -v playwright-cli >/dev/null || {
    echo "Falta playwright-cli" >&2
    exit 1
}

cleanup() {
    playwright-cli close >/dev/null 2>&1 || true
}
trap cleanup EXIT

playwright-cli open https://www.youtube.com >/dev/null 2>&1
found="$(playwright-cli find "Search" 2>&1)"
grep -q "Search" <<<"$found"
echo "Web smoke OK: YouTube accessibility tree sin capturas"

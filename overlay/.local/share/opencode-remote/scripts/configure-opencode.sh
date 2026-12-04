#!/usr/bin/env bash
# Configura los servidores MCP de opencode-remote en la configuración global
# de OpenCode. Hace backup y es idempotente.
set -euo pipefail

ROOT="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)"
CONFIG_DIR="${XDG_CONFIG_HOME:-$HOME/.config}/opencode"
CONFIG="$CONFIG_DIR/opencode.json"

command -v jq >/dev/null || { echo "Falta jq" >&2; exit 1; }
mkdir -p "$CONFIG_DIR"

if command -v hypr-agent-mcp >/dev/null 2>&1; then
  HYPR_CMD='["hypr-agent-mcp"]'
elif [[ -f "$ROOT/dist/mcp.js" ]]; then
  HYPR_CMD="$(jq -n --arg path "$ROOT/dist/mcp.js" '["node", $path]')"
else
  echo "Falta hypr-agent-mcp en PATH o $ROOT/dist/mcp.js" >&2
  exit 1
fi

if command -v ling-ui-mcp >/dev/null 2>&1; then
  UI_CMD='["ling-ui-mcp"]'
elif [[ -f "$ROOT/dist/ui-mcp.js" ]]; then
  UI_CMD="$(jq -n --arg path "$ROOT/dist/ui-mcp.js" '["node", $path]')"
else
  echo "Falta ling-ui-mcp en PATH o $ROOT/dist/ui-mcp.js" >&2
  exit 1
fi

if ! command -v playwright-mcp >/dev/null 2>&1; then
  echo "Falta playwright-mcp. Instala @playwright/mcp." >&2
  exit 1
fi

if ! command -v wayland-mcp >/dev/null 2>&1; then
  echo "Falta wayland-mcp. Instálalo en ~/.local/bin." >&2
  exit 1
fi

if ! command -v playwright-mcp-profile >/dev/null 2>&1; then
  echo "Falta playwright-mcp-profile. Instálalo en ~/.local/bin." >&2
  exit 1
fi

if [[ -f "$CONFIG" ]]; then
  cp "$CONFIG" "$CONFIG.bak-$(date +%Y%m%d-%H%M%S)"
else
  printf '%s\n' '{"$schema":"https://opencode.ai/config.json"}' > "$CONFIG"
fi

TMP="$(mktemp)"
trap 'rm -f "$TMP"' EXIT

jq --argjson hypr "$HYPR_CMD" --argjson ui "$UI_CMD" '
  .mcp = (.mcp // {}) |
  .mcp.servers = (.mcp.servers // {}) |
  (if .mcp.paper then
     .mcp.servers.paper = (.mcp.paper | del(.enabled)) |
     del(.mcp.paper)
   else . end) |
  .mcp.servers.hypr = {
    type: "local",
    command: $hypr,
    protocol: "legacy",
    codemode: false
  } |
  .mcp.servers.ui = {
    type: "local",
    command: $ui,
    protocol: "legacy",
    codemode: false,
    environment: { LING_UI_BATCH_ONLY: "1" }
  } |
  .mcp.servers.playwright = {
    type: "local",
    command: ["playwright-mcp-profile"],
    protocol: "legacy",
    codemode: false
  } |
  .mcp.servers.wayland = {
    type: "local",
    command: ["wayland-mcp", "--tools", "doctor,screenshot,get_app_state,move,click,mouse_button,key,type_text,release_all,batch,a11y_enable,a11y_tree,a11y_find,a11y_act"],
    protocol: "legacy",
    codemode: false
  } |
  .permissions = (((.permissions // []) | map(select(.action as $a | [
    "playwright_browser_select_option",
    "playwright_browser_fill_form",
    "playwright_browser_hover",
    "playwright_browser_wait_for",
    "playwright_browser_press_key",
    "playwright_browser_navigate_back",
    "playwright_browser_find"
  ] | index($a) | not))) + [
    { action: "ui_inspect_ui", resource: "*", effect: "allow" },
    { action: "ui_find_ui_element", resource: "*", effect: "allow" },
    { action: "ui_get_element_state", resource: "*", effect: "allow" },
    { action: "ui_get_active_window", resource: "*", effect: "allow" },
    { action: "ui_get_ui_changes", resource: "*", effect: "allow" },
    { action: "ui_open_app", resource: "*", effect: "allow" },
    { action: "ui_get_url", resource: "*", effect: "allow" },
    { action: "ui_click_ui_element", resource: "*", effect: "allow" },
    { action: "ui_type_into_element", resource: "*", effect: "allow" },
    { action: "ui_select_ui_element", resource: "*", effect: "allow" },
    { action: "ui_scroll_ui_element", resource: "*", effect: "allow" },
    { action: "ui_execute_ui_actions", resource: "*", effect: "allow" },
    { action: "ui_navigate_web", resource: "*", effect: "allow" },
    { action: "ui_capture_screenshot", resource: "*", effect: "allow" },
    { action: "ui_inspect_visual_region", resource: "*", effect: "allow" },
    { action: "ui_ui_doctor", resource: "*", effect: "allow" },
    { action: "playwright_browser_run_code_unsafe", resource: "*", effect: "deny" },
    { action: "playwright_browser_evaluate", resource: "*", effect: "deny" },
    { action: "playwright_browser_file_upload", resource: "*", effect: "deny" },
    { action: "playwright_browser_drop", resource: "*", effect: "deny" },
    { action: "playwright_browser_drag", resource: "*", effect: "deny" },
    { action: "playwright_browser_handle_dialog", resource: "*", effect: "deny" },
    { action: "playwright_browser_resize", resource: "*", effect: "deny" },
    { action: "playwright_browser_emulate_media", resource: "*", effect: "deny" },
    { action: "playwright_browser_network_request", resource: "*", effect: "deny" },
    { action: "playwright_browser_network_requests", resource: "*", effect: "deny" }
  ] | unique_by([.action, .resource, .effect]))
' "$CONFIG" > "$TMP"

jq empty "$TMP"
mv "$TMP" "$CONFIG"
trap - EXIT

echo "Configuración actualizada: $CONFIG"
echo "Servidores MCP: $(jq -r '.mcp.servers | keys | join(", ")' "$CONFIG")"

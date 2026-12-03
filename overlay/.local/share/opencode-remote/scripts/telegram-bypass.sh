#!/usr/bin/env bash
# Alterna las aprobaciones de Hyprland en la configuración global de OpenCode.
# ON  -> allow: abrir, mover y cerrar ventanas sin preguntar.
# OFF -> ask: vuelve a pedir aprobación en Telegram.
set -euo pipefail

CONFIG="${XDG_CONFIG_HOME:-$HOME/.config}/opencode/opencode.json"
STATE="${XDG_CONFIG_HOME:-$HOME/.config}/opencode-telegram-bot/bypass-state"

if [[ ! -f $CONFIG ]]; then
    echo "No encuentro $CONFIG"
    exit 1
fi
command -v jq >/dev/null || { echo "Falta jq"; exit 1; }

apply_only=0
[[ "${1:-}" == "--apply" ]] && apply_only=1

current="off"
[[ -f $STATE ]] && current="$(cat "$STATE")"

if ((apply_only)); then
    new="$current"
    [[ -z $new ]] && new="on"
    if [[ "$new" == "on" ]]; then
        effect="allow"
    else
        effect="ask"
    fi
elif [[ "$current" == "on" ]]; then
    new="off"
    effect="ask"
else
    new="on"
    effect="allow"
fi

cp "$CONFIG" "$CONFIG.bak-$(date +%Y%m%d-%H%M%S)"
tmp="$(mktemp)"
trap 'rm -f "$tmp"' EXIT

jq --arg effect "$effect" '
  .permissions = (
    ((.permissions // []) | map(select(.action as $a |
      ["hypr_open_app", "hypr_close_window", "hypr_move_window"] | index($a) | not
    ))) + [
      {"action": "hypr_open_app", "resource": "*", "effect": $effect},
      {"action": "hypr_close_window", "resource": "*", "effect": $effect},
      {"action": "hypr_move_window", "resource": "*", "effect": $effect}
    ]
  )
' "$CONFIG" > "$tmp"

jq empty "$tmp"
mv "$tmp" "$CONFIG"
trap - EXIT

printf '%s\n' "$new" > "$STATE"
chmod 600 "$STATE" 2>/dev/null || true

if [[ "$new" == "on" ]]; then
    echo "Bypass de Hyprland: ON. Abrir, mover y cerrar ventanas no pedirá aprobación."
else
    echo "Bypass de Hyprland: OFF. Volverán a pedir aprobación."
fi
echo "Envía /reload en Telegram para aplicar el cambio. Si sigue pidiendo, usa /new."

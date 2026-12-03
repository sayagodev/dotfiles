#!/usr/bin/env bash
# Añade /bypass al menú de comandos del chat permitido.
# Lo ejecuta systemd después de arrancar el bot y también puede ejecutarse a mano.
set -euo pipefail

ENV_FILE="${XDG_CONFIG_HOME:-$HOME/.config}/opencode-telegram-bot/.env"
[[ -f $ENV_FILE ]] || exit 0

set -a
# shellcheck disable=SC1090
source "$ENV_FILE"
set +a

[[ -n ${TELEGRAM_BOT_TOKEN:-} && -n ${TELEGRAM_ALLOWED_USER_ID:-} ]] || exit 0
command -v curl >/dev/null 2>&1 || exit 0
command -v jq >/dev/null 2>&1 || exit 0

chat="$TELEGRAM_ALLOWED_USER_ID"
current="$(curl -fsSL -X POST \
    "https://api.telegram.org/bot${TELEGRAM_BOT_TOKEN}/getMyCommands" \
    -H 'Content-Type: application/json' \
    -d "{\"scope\":{\"type\":\"chat\",\"chat_id\":${chat}}}" |
    jq -c '.result // []')"

new="$(jq -c \
    '. + [{"command":"bypass","description":"Activar o desactivar aprobaciones de Hyprland"}] | unique_by(.command)' \
    <<<"$current")"

curl -fsSL -X POST \
    "https://api.telegram.org/bot${TELEGRAM_BOT_TOKEN}/setMyCommands" \
    -H 'Content-Type: application/json' \
    -d "{\"commands\":${new},\"scope\":{\"type\":\"chat\",\"chat_id\":${chat}}}" >/dev/null

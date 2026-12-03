#!/usr/bin/env bash
# Configura el bot de Telegram contra el servicio OpenCode V2.
# El token se escribe con permisos 0600 y nunca se imprime.
set -euo pipefail

CONFIG_DIR="${XDG_CONFIG_HOME:-$HOME/.config}/opencode-telegram-bot"
ENV_FILE="$CONFIG_DIR/.env"

command -v opencode >/dev/null || { echo "Falta opencode en PATH" >&2; exit 1; }
command -v opencode-telegram >/dev/null || { echo "Falta opencode-telegram. Instala @grinev/opencode-telegram-bot." >&2; exit 1; }
command -v jq >/dev/null || { echo "Falta jq" >&2; exit 1; }

mkdir -p "$CONFIG_DIR"
chmod 700 "$CONFIG_DIR"

TOKEN="${TELEGRAM_BOT_TOKEN:-}"
USER_ID="${TELEGRAM_ALLOWED_USER_ID:-}"

if [[ -z $TOKEN ]]; then
    printf 'Token del bot (BotFather): '
    read -r -s TOKEN
    printf '\n'
fi
if [[ -z $USER_ID ]]; then
    printf 'Tu user ID numérico (userinfobot): '
    read -r USER_ID
    printf '\n'
fi

if [[ ! "$TOKEN" =~ ^[0-9]+:[A-Za-z0-9_-]+$ ]]; then
  echo "El token no tiene el formato esperado (123456:ABC...)." >&2
  exit 1
fi
if [[ ! "$USER_ID" =~ ^[1-9][0-9]*$ ]]; then
  echo "El user ID debe ser un número positivo." >&2
  exit 1
fi

API_URL="$(opencode service status 2>/dev/null | head -n1 | tr -d '[:space:]')"
if [[ ! "$API_URL" =~ ^http://127\.0\.0\.1:[0-9]+$ ]]; then
  echo "No se pudo leer la URL del servicio de OpenCode. Arráncalo con: opencode service start" >&2
  exit 1
fi

PASSWORD="$(opencode service get password 2>/dev/null || true)"
if [[ -z "$PASSWORD" ]]; then
  echo "No se pudo leer la contraseña del servicio de OpenCode." >&2
  exit 1
fi

umask 077
cat > "$ENV_FILE" <<EOF
# Un bot/token por máquina. Telegram solo permite un consumidor por token.
BOT_LOCALE=es
TELEGRAM_BOT_TOKEN=$TOKEN
TELEGRAM_ALLOWED_USER_ID=$USER_ID
OPENCODE_SERVER_VERSION=v2
OPENCODE_SERVER_MODE=service
OPENCODE_API_URL=$API_URL
OPENCODE_SERVER_USERNAME=opencode
OPENCODE_SERVER_PASSWORD=$PASSWORD
OPENCODE_MODEL_PROVIDER=${OPENCODE_MODEL_PROVIDER:-opencode-go}
OPENCODE_MODEL_ID=${OPENCODE_MODEL_ID:-deepseek-v4.1-flash}
EOF
chmod 600 "$ENV_FILE"

echo "Configuración escrita en $ENV_FILE (0600)"
echo "Servicio OpenCode: $API_URL"
echo "Aviso: usa un bot/token distinto por máquina. Telegram solo permite un consumidor por token; el segundo recibe 409 y entra en bucle."
echo "Siguiente paso: opencode-telegram start --daemon"

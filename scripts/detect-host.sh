#!/usr/bin/env bash
# =============================================================
#  Detecta el perfil de hardware recomendado para esta máquina.
#
#  Uso:
#    scripts/detect-host.sh             # imprime laptop|dev
#    scripts/detect-host.sh --kind      # imprime laptop|desktop
#    scripts/detect-host.sh --monitors  # salidas DRM conectadas
#
#  La detección se basa en hardware, no en el hostname: dos
#  equipos pueden llamarse "dev" y uno ser laptop y el otro
#  escritorio.
# =============================================================
set -uo pipefail

ROOT="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)"

machine_kind() {
    local chassis=""

    if [[ -r /sys/class/dmi/id/chassis_type ]]; then
        read -r chassis </sys/class/dmi/id/chassis_type
    fi
    # SMBIOS: 8 portable, 9 laptop, 10 notebook, 14 subnotebook,
    # 30 tablet, 31 convertible, 32 detachable.
    case "$chassis" in
        8|9|10|14|30|31|32) printf 'laptop\n'; return 0 ;;
    esac

    local f
    for f in /sys/class/power_supply/BAT*; do
        [[ -e $f ]] && { printf 'laptop\n'; return 0; }
    done

    if [[ -e /proc/acpi/button/lid/LID0/state ||
          -e /proc/acpi/button/lid/LID/state ]]; then
        printf 'laptop\n'
        return 0
    fi

    printf 'desktop\n'
}

connected_monitors() {
    local f out
    for f in /sys/class/drm/card*-*/status; do
        [[ -r $f ]] || continue
        [[ "$(cat "$f" 2>/dev/null)" == connected ]] || continue
        out="${f#*/card*-}"
        out="${out%/status}"
        printf '%s\n' "$out"
    done
}

case "${1:-}" in
    --kind)
        machine_kind
        exit 0
        ;;
    --monitors)
        connected_monitors | sort
        exit 0
        ;;
esac

case "$(machine_kind)" in
    laptop) preferred=laptop ;;
    *) preferred=dev ;;
esac

# Solo devolvemos un perfil que exista en hosts/.
if [[ -d $ROOT/hosts/$preferred ]]; then
    printf '%s\n' "$preferred"
    exit 0
fi

# Fallback: perfil guardado, luego hostname.
config_home="${XDG_CONFIG_HOME:-$HOME/.config}"
if [[ -s $config_home/dotfiles/host ]]; then
    head -n1 "$config_home/dotfiles/host" | tr -d '[:space:]'
    exit 0
fi
cat /etc/hostname 2>/dev/null || uname -n

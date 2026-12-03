# =============================================================
#  Fuente única de verdad de las rutas que gestiona el repo.
#  Lo leen install.sh y scripts/status.sh.
# =============================================================

# Identidad de la máquina para elegir hosts/<id>/.
# Prioridad: $DOTFILES_HOST > perfil guardado válido > detección por
# hardware (laptop/desktop) > hostname.
# Sirve para dos equipos con el mismo hostname (p. ej. ambos "dev"):
# si el perfil guardado es de la otra clase de máquina, se ignora.
resolve_host() {
    if [[ -n ${DOTFILES_HOST:-} ]]; then
        printf '%s\n' "$DOTFILES_HOST"
        return
    fi

    local file="${XDG_CONFIG_HOME:-$HOME/.config}/dotfiles/host"
    local saved="" detected="" root
    if [[ -s $file ]]; then
        saved="$(head -n1 "$file" | tr -d '[:space:]')"
    fi

    root="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)"
    detected="$(bash "$root/scripts/detect-host.sh" 2>/dev/null || true)"

    # Un "dev" guardado en una laptop (o un "laptop" en un escritorio)
    # es un perfil obsoleto: manda el hardware, no el fichero.
    if [[ -n $saved && -n $detected ]]; then
        case "$saved:$detected" in
            dev:laptop|laptop:dev)
                printf '%s\n' "$detected"
                return
                ;;
            *)
                printf '%s\n' "$saved"
                return
                ;;
        esac
    fi

    if [[ -n $detected ]]; then
        printf '%s\n' "$detected"
        return
    fi
    if [[ -n $saved ]]; then
        printf '%s\n' "$saved"
        return
    fi
    cat /etc/hostname 2>/dev/null || uname -n
}

# Symlinks desde $HOME al repo.
LINKED=(
    ".bash_profile"
    ".bashrc_custom"
    ".blerc"
    ".config/bashrc-custom"
    ".config/bashrc/custom/00-init"
    ".config/hypr/custom.lua"
    ".config/hypr/scripts/skills-menu.sh"
    ".config/ml4w/scripts/ml4w-toggle-no-suspend"
    ".config/ml4w/wallpapers/shobun.jpg"
    ".config/tmux"
    ".config/lf"
    ".config/fcitx5"
    ".config/kanata"
    ".config/environment.d/10-fcitx.conf"
    ".config/autostart/gpu-screen-recorder-ui.desktop"
    ".config/systemd/user/wayscriber.service"
    ".config/chromium-flags.conf"
    ".config/edge-flags.conf"
    ".config/code-flags.conf"
    ".config/electron-flags.conf"
)

# Symlinks que viven DENTRO del árbol de ML4W: van a su blacklist.
TREE_LINKS=(
    ".config/bashrc/custom/00-init"
    ".config/hypr/custom.lua"
    ".config/hypr/scripts/skills-menu.sh"
    ".config/ml4w/scripts/ml4w-toggle-no-suspend"
    ".config/ml4w/wallpapers/shobun.jpg"
    ".config/chromium-flags.conf"
    ".config/edge-flags.conf"
)

# Overrides que sustituyen ficheros del árbol de ML4W.
TREE_OVERRIDES=(
    "hypr/hypridle.conf"
    "hypr/conf/keybindings/default.lua"
    "hypr/conf/decorations/default.lua"
    "hypr/conf/window.lua"
    "ohmyposh/zen.toml"
    "kitty/kitty.conf"
    "quickshell/SidebarApp/SidebarWindow.qml"
    "quickshell/StatusbarApp/PowerProfileModule.qml"
    "ml4w/settings/launcher"
    "ml4w/settings/statusbar"
    "ml4w/settings/wallpaper-app"
    "ml4w/settings/browser.sh"
    "ml4w/settings/filemanager"
    "ml4w/settings/terminal.sh"
    "ml4w/settings/editor.sh"
    "ml4w/settings/dock-disabled"
    "ml4w/settings/waybar-disabled"
)

# Ficheros propios fuera del árbol de ML4W.
OVERRIDES=(
    "${TREE_OVERRIDES[@]}"
    "mimeapps.list"
)

# Ficheros por host (se aplican desde hosts/<hostname>/).
HOST_FILES=(
    "hypr/monitors.lua"
)

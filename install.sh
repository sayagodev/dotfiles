#!/usr/bin/env bash
# =============================================================
#  dotfiles installer — overlay sobre ML4W
#
#  No toca el árbol de ML4W más que en los ficheros declarados
#  como override (con backup + blacklist del instalador).
#  Es idempotente: puedes ejecutarlo las veces que quieras.
#
#  Uso:
#    ./install.sh                 # enlaces + overrides + hosts
#    ./install.sh --dry-run       # muestra lo que haría, sin escribir
#    ./install.sh --packages      # además instala pacman/AUR/flatpak
#    ./install.sh --tools         # además oh-my-posh / nvm
#    ./install.sh --system        # habilita servicios y grupos
#    ./install.sh --nvim          # clona tu repo de Neovim
#    ./install.sh --voxtype       # dictado opcional: paquete, modelo y servicio
#    ./install.sh --agent         # OpenCode remoto: Telegram + MCP de Hyprland
#    ./install.sh --all           # todo lo anterior
#    ./install.sh --only links,overrides
#                                 # solo esas categorías (lo usa la TUI)
#    ./install.sh --only aur --aur-pkgs "blesh-git"
#                                 # instala solo esos paquetes, no la lista
#                                 # completa (también --native-pkgs y
#                                 # --flatpak-apps)
#
#  Salida: azul = información, verde = ok, amarillo = aviso,
#  rojo = fallo (con pista de cómo arreglarlo). Al final hay un
#  resumen y el exit code es 1 si algo falló.
# =============================================================
set -uo pipefail

DOTFILES_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
REAL_HOME="${HOME:?HOME no está definido}"

# -------------------------------------------------------------
# Flags
# -------------------------------------------------------------
DRY_RUN=0
DO_PACKAGES=0
DO_TOOLS=0
DO_SYSTEM=0
DO_NVIM=0
DO_VOXTYPE=0
DO_AGENT=0
ONLY=""
NATIVE_PKGS_SET=0
AUR_PKGS_SET=0
FLATPAK_PKGS_SET=0
NATIVE_PKGS=""
AUR_PKGS=""
FLATPAK_PKGS=""

usage() {
    awk 'NR > 1 && /^#/ { sub(/^# ?/, ""); print; next } NR > 1 { exit }' "${BASH_SOURCE[0]}"
}

while (($#)); do
    case "$1" in
        --dry-run) DRY_RUN=1 ;;
        --packages) DO_PACKAGES=1 ;;
        --tools) DO_TOOLS=1 ;;
        --system) DO_SYSTEM=1 ;;
        --nvim) DO_NVIM=1 ;;
        --voxtype) DO_VOXTYPE=1 ;;
        --agent) DO_AGENT=1 ;;
        --all) DO_PACKAGES=1; DO_TOOLS=1; DO_SYSTEM=1; DO_NVIM=1; DO_VOXTYPE=1; DO_AGENT=1 ;;
        --only)
            [[ -n ${2:-} ]] || { echo "--only necesita una lista (ej: links,overrides)" >&2; exit 2; }
            ONLY="$2"; shift ;;
        --only=*) ONLY="${1#*=}" ;;
        --native-pkgs) NATIVE_PKGS="${2-}"; NATIVE_PKGS_SET=1; shift ;;
        --aur-pkgs) AUR_PKGS="${2-}"; AUR_PKGS_SET=1; shift ;;
        --flatpak-apps) FLATPAK_PKGS="${2-}"; FLATPAK_PKGS_SET=1; shift ;;
        -h|--help) usage; exit 0 ;;
        *)
            echo "Opción desconocida: $1 (usa --help)" >&2
            exit 2
            ;;
    esac
    shift
done

# -------------------------------------------------------------
# Colores (se desactivan si no hay TTY o si NO_COLOR está definido)
# -------------------------------------------------------------
if [[ -t 1 && -z ${NO_COLOR:-} ]]; then
    C_RESET=$'\033[0m'
    C_BLUE=$'\033[1;34m'
    C_GREEN=$'\033[1;32m'
    C_YELLOW=$'\033[1;33m'
    C_RED=$'\033[1;31m'
    C_DIM=$'\033[2m'
    C_BOLD=$'\033[1m'
else
    C_RESET=""; C_BLUE=""; C_GREEN=""; C_YELLOW=""; C_RED=""; C_DIM=""; C_BOLD=""
fi

# -------------------------------------------------------------
# Estado y log
# -------------------------------------------------------------
STATE_DIR="${XDG_STATE_HOME:-$REAL_HOME/.local/state}/dotfiles"
if ((DRY_RUN)); then
    LOG_FILE="${TMPDIR:-/tmp}/dotfiles-dry-run.log"
else
    mkdir -p "$STATE_DIR" 2>/dev/null || true
    LOG_FILE="$STATE_DIR/install.log"
fi
BACKUP_DIR="$REAL_HOME/.dotfiles-backup/$(date +%Y%m%d-%H%M%S)-$$"

OK_COUNT=0
WARN_COUNT=0
BLACKLIST_WARNED=0
FAILED=()   # entradas "descripción|pista"

_log() { printf '%s %s\n' "$(date '+%H:%M:%S')" "$*" >>"$LOG_FILE" 2>/dev/null || true; }

step() {
    printf '\n%s━━ %s %s%s\n' "$C_BOLD" "$*" "$C_RESET" ""
    _log "== $*"
}

info() {
    printf '  %s::%s %s\n' "$C_BLUE" "$C_RESET" "$*"
    _log "INFO $*"
}

ok() {
    OK_COUNT=$((OK_COUNT + 1))
    printf '  %s✔%s %s\n' "$C_GREEN" "$C_RESET" "$*"
    _log "OK   $*"
}

warn() {
    WARN_COUNT=$((WARN_COUNT + 1))
    printf '  %s!%s %s\n' "$C_YELLOW" "$C_RESET" "$*"
    _log "WARN $*"
}

fail() {
    local desc="$1" hint="${2:-}"
    FAILED+=("$desc|$hint")
    printf '  %s✘ %s%s\n' "$C_RED" "$desc" "$C_RESET"
    if [[ -n $hint ]]; then
        printf '    %s↳ %s%s\n' "$C_DIM" "$hint" "$C_RESET"
    fi
    _log "FAIL $desc | $hint"
}

have() { command -v "$1" >/dev/null 2>&1; }

# version_ge <actual> <mínima>: compara versiones con sort -V.
version_ge() {
    [[ "$(printf '%s\n%s\n' "$2" "$1" | sort -V | head -n1)" == "$2" ]]
}

# -------------------------------------------------------------
# sudo y salida en vivo
# -------------------------------------------------------------
SUDO_KEEPALIVE_PID=""
cleanup() {
    [[ -n $SUDO_KEEPALIVE_PID ]] || return 0
    kill "$SUDO_KEEPALIVE_PID" 2>/dev/null
    SUDO_KEEPALIVE_PID=""
}
trap cleanup EXIT

# ¿La GPU ya está activa en voxtype? Si no, habrá que validar sudo
# para ejecutar `voxtype setup gpu --enable`.
voxtype_gpu_active() {
    have voxtype && voxtype info accel 2>/dev/null | grep -q 'State:[[:space:]]*gpu'
}

# ¿Esta pasada va a necesitar sudo?
needs_sudo() {
    local list=",${ONLY// /},"
    list="${list//packages/,native,aur,flatpak,}"
    if [[ -n $ONLY ]]; then
        [[ $list == *,native,* || $list == *,aur,* ||
           $list == *,flatpak,* || $list == *,system,* ]] && return 0
        [[ $list == *,voxtype,* ]] || return 1
    else
        ((DO_PACKAGES || DO_SYSTEM)) && return 0
        ((DO_VOXTYPE)) || return 1
    fi
    # voxtype pide sudo si falta el paquete, una dependencia o la GPU.
    ! have voxtype || ! have wtype || ! have wl-copy || ! have playerctl ||
        ! voxtype_gpu_active
}

# Pide la contraseña al principio y mantiene vivo el timestamp para que
# las compilaciones AUR largas no la vuelvan a pedir a mitad.
start_sudo() {
    ((DRY_RUN)) && return 0
    needs_sudo || return 0
    info "validando sudo ahora (la contraseña se pide una sola vez)…"
    if ! sudo -v; then
        warn "sudo no validado; las acciones que lo necesiten fallarán con su pista"
        return 0
    fi
    ok "sudo validado"
    ( while sleep 50; do sudo -n -v 2>/dev/null || exit 0; done ) &
    SUDO_KEEPALIVE_PID=$!
}

# Ejecuta un comando mostrando su salida y guardándola en el log.
run_logged() {
    local desc="$1"
    shift
    info "$desc…"
    "$@" 2>&1 | tee -a "$LOG_FILE"
}

# -------------------------------------------------------------
# Acciones
# -------------------------------------------------------------
# run_action <desc> <pista> <cmd...>
run_action() {
    local desc="$1" hint="$2"
    shift 2
    if ((DRY_RUN)); then
        info "[dry-run] $desc"
        return 0
    fi
    if "$@" >>"$LOG_FILE" 2>&1; then
        ok "$desc"
        return 0
    fi
    fail "$desc" "$hint"
    return 1
}

backup_path() {
    local rel="$1" src="$REAL_HOME/$1" dst="$BACKUP_DIR/$1"
    if ((DRY_RUN)); then
        info "[dry-run] backup $src -> $dst"
        return 0
    fi
    mkdir -p "$(dirname "$dst")" || {
        fail "no se pudo crear el directorio de backup para $rel" \
            "Comprueba permisos de $BACKUP_DIR"
        return 1
    }
    if cp -a "$src" "$dst" >>"$LOG_FILE" 2>&1; then
        info "backup de $rel -> $dst"
        return 0
    fi
    fail "no se pudo respaldar $rel" \
        "Copia a mano: cp -a '$src' '$dst'"
    return 1
}

# link_path <ruta relativa a $HOME> [origen]
# Sin origen usa overlay/<ruta>; con origen permite enlazar ficheros
# específicos del host (p. ej. hosts/<id>/voxtype/config.toml).
link_path() {
    local rel="$1"
    local src="${2:-$DOTFILES_DIR/overlay/$rel}"
    local src_label="${src#"$DOTFILES_DIR/"}"
    local dst="$REAL_HOME/$rel"

    if [[ ! -e $src ]]; then
        fail "falta el origen del enlace: $src_label" \
            "El repo está incompleto: vuelve a clonarlo o revisa 'git status'"
        return
    fi

    if [[ -L $dst ]] && [[ "$(readlink -f -- "$dst")" == "$(readlink -f -- "$src")" ]]; then
        ok "$rel (ya enlazado)"
        return
    fi

    if [[ -e $dst && ! -L $dst ]]; then
        backup_path "$rel" || return
        if ((DRY_RUN)); then
            info "[dry-run] reemplazar $rel por un symlink al repo"
            return
        fi
        # `ln -f` no puede borrar directorios (tmux, fcitx5, kanata):
        # tras el backup, se retira el original para colocar el symlink.
        rm -rf -- "$dst" 2>>"$LOG_FILE" || {
            fail "no se pudo retirar $rel para colocar el symlink" \
                "Tienes el backup en $BACKUP_DIR/$rel; retíralo a mano y repite"
            return
        }
    fi

    if ((DRY_RUN)); then
        info "[dry-run] ln -sfnT $src $dst"
        return
    fi

    # -T: si el destino es un directorio (tmux, fcitx5…), lo reemplaza
    # por el symlink en vez de crear el enlace dentro.
    if mkdir -p "$(dirname "$dst")" 2>>"$LOG_FILE" && ln -sfnT "$src" "$dst" 2>>"$LOG_FILE"; then
        ok "$rel → repo"
    else
        fail "no se pudo enlazar $rel" \
            "Revisa permisos: ls -ld '$(dirname "$dst")' y que $src exista"
    fi
}

# override_copy <ruta relativa a ~/.config>
override_copy() {
    local rel="$1"
    local src="$DOTFILES_DIR/overrides/$rel"
    local dst="$REAL_HOME/.config/$rel"
    local mode=644
    [[ -x $src ]] && mode=755

    if [[ ! -e $src ]]; then
        fail "falta el override: overrides/$rel" \
            "El repo está incompleto: vuelve a clonarlo o revisa 'git status'"
        return
    fi

    if [[ -f $dst ]] && cmp -s "$src" "$dst"; then
        ok ".config/$rel (sin cambios)"
        return
    fi

    if [[ -e $dst ]]; then
        backup_path ".config/$rel" || return
    fi

    if ((DRY_RUN)); then
        info "[dry-run] install -Dm$mode $src $dst"
        return
    fi

    if install -Dm"$mode" "$src" "$dst" 2>>"$LOG_FILE"; then
        ok ".config/$rel (override)"
    else
        fail "no se pudo copiar el override .config/$rel" \
            "Comprueba que ML4W está instalado y que tienes permiso en $(dirname "$dst")"
    fi
}

# -------------------------------------------------------------
# Detección de ML4W
# -------------------------------------------------------------
detect_ml4w() {
    local active="$REAL_HOME/.config/ml4w-dotfiles-installer/active.json"
    ML4W_PROFILE=""
    ML4W_ROOT=""

    if [[ -f $active ]] && have jq; then
        ML4W_PROFILE="$(jq -r '.active // empty' "$active" 2>/dev/null)"
    fi

    if [[ -n $ML4W_PROFILE && -d "$REAL_HOME/.mydotfiles/$ML4W_PROFILE" ]]; then
        ML4W_ROOT="$REAL_HOME/.mydotfiles/$ML4W_PROFILE"
        return 0
    fi

    if [[ -L "$REAL_HOME/.config/hypr" ]]; then
        local target
        target="$(readlink -f -- "$REAL_HOME/.config/hypr")"
        ML4W_ROOT="$(dirname "$(dirname "$target")")"
        ML4W_PROFILE="$(basename "$ML4W_ROOT")"
        [[ -d $ML4W_ROOT ]] && return 0
    fi

    return 1
}

# -------------------------------------------------------------
# Blacklist del instalador de ML4W
# -------------------------------------------------------------
blacklist_file() {
    printf '%s/.config/ml4w-dotfiles-installer/%s/blacklist' "$REAL_HOME" "$ML4W_PROFILE"
}

blacklist_add() {
    local rel="$1" file
    file="$(blacklist_file)"

    if ((DRY_RUN)); then
        info "[dry-run] blacklist += $rel"
        return
    fi

    if [[ ! -d $(dirname "$file") ]]; then
        if ((BLACKLIST_WARNED == 0)); then
            warn "no existe el perfil del instalador ($ML4W_PROFILE); blacklist omitida"
            warn "los enlaces/overrides funcionan, pero un update de ML4W podría pisarlos"
            BLACKLIST_WARNED=1
        fi
        return
    fi

    touch "$file" 2>>"$LOG_FILE" || {
        fail "no se pudo crear la blacklist" \
            "Crea el fichero a mano: $file"
        return
    }

    if grep -qxF "$rel" "$file" 2>/dev/null; then
        ok "blacklist ya contenía $rel"
        return
    fi

    printf '%s\n' "$rel" >>"$file" 2>>"$LOG_FILE" \
        && ok "blacklist += $rel" \
        || fail "no se pudo escribir en la blacklist" \
                "Añade a mano esta línea: $rel  →  $file"
}

# -------------------------------------------------------------
# Listas declarativas (una sola fuente de verdad: lib/manifest.sh)
# -------------------------------------------------------------
MANIFEST="$DOTFILES_DIR/lib/manifest.sh"
if [[ ! -f $MANIFEST ]]; then
    printf '%s✘ falta lib/manifest.sh%s\n' "$C_RED" "$C_RESET" >&2
    exit 2
fi
# shellcheck source=lib/manifest.sh
source "$MANIFEST"

HOST="$(resolve_host)"

# -------------------------------------------------------------
# Sistema de ficheros: enlaces
# -------------------------------------------------------------
do_links() {
    step "Enlaces del overlay"
    local rel
    for rel in "${LINKED[@]}"; do
        link_path "$rel"
    done

    for rel in "${TREE_LINKS[@]}"; do
        blacklist_add "$rel"
    done

    # El unit de wayscriber se activa con un symlink, sin necesitar
    # una sesión de usuario activa.
    local wants="$REAL_HOME/.config/systemd/user/graphical-session.target.wants"
    if ((DRY_RUN)); then
        info "[dry-run] systemctl --user enable wayscriber.service"
    elif mkdir -p "$wants" 2>>"$LOG_FILE" &&
         ln -sfn ../wayscriber.service "$wants/wayscriber.service" 2>>"$LOG_FILE"; then
        ok "wayscriber.service habilitado en graphical-session.target"
    else
        fail "no se pudo habilitar wayscriber.service" \
            "Ejecuta: systemctl --user enable --now wayscriber.service"
    fi
}

# -------------------------------------------------------------
# Sistema de ficheros: overrides
# -------------------------------------------------------------
do_overrides() {
    step "Overrides (ficheros de ML4W sin hook)"

    local rel
    for rel in "${OVERRIDES[@]}"; do
        override_copy "$rel"
    done

    # Solo los que viven dentro del árbol necesitan blacklist.
    for rel in "${TREE_OVERRIDES[@]}"; do
        blacklist_add ".config/$rel"
    done
}

# Salidas DRM conectadas ahora mismo (eDP-1, HDMI-A-1, DP-1…).
connected_monitor_outputs() {
    local f out
    for f in /sys/class/drm/card*-*/status; do
        [[ -r $f ]] || continue
        [[ "$(cat "$f" 2>/dev/null)" == connected ]] || continue
        out="${f#*/card*-}"
        out="${out%/status}"
        printf '%s\n' "$out"
    done | sort -u
}

# Salidas que declara un monitors.lua (output = "…").
monitor_profile_outputs() {
    sed -n 's/.*output[[:space:]]*=[[:space:]]*"\([^"]*\)".*/\1/p' "$1" | sort -u
}

# -------------------------------------------------------------
# Host: monitores y paquetes de hardware
# -------------------------------------------------------------
do_host() {
    step "Perfil de hardware ($HOST)"
    local dir="$DOTFILES_DIR/hosts/$HOST"

    if [[ ! -d $dir ]]; then
        warn "no hay perfil para '$HOST' (crea hosts/$HOST/ si quieres monitores propios)"
        return
    fi

    local rel src dst profile_outputs connected_outputs out overlap missing
    for rel in "${HOST_FILES[@]}"; do
        if [[ ! -e "$dir/$rel" ]]; then
            warn "falta hosts/$HOST/$rel; se omite"
            continue
        fi
        src="$dir/$rel"
        dst="$REAL_HOME/.config/$rel"

        # Seguridad: no aplicar un monitors.lua cuyas salidas no existen.
        # Es lo que rompía la laptop al aplicar el perfil de escritorio.
        if [[ $rel == hypr/monitors.lua ]]; then
            profile_outputs="$(monitor_profile_outputs "$src")"
            connected_outputs="$(connected_monitor_outputs)"
            if [[ -n $profile_outputs ]]; then
                overlap=0
                missing=""
                while IFS= read -r out; do
                    [[ -z $out ]] && continue
                    if grep -qxF -- "$out" <<<"$connected_outputs"; then
                        overlap=1
                    else
                        missing+="${missing:+ }$out"
                    fi
                done <<<"$profile_outputs"
                if ((!overlap)) && [[ ${DOTFILES_FORCE_HOST:-0} != 1 ]]; then
                    warn "el perfil $HOST define monitores no conectados: $(echo $profile_outputs)"
                    warn "conectados: ${connected_outputs:-ninguno}; se omite .config/$rel para no romper la pantalla"
                    warn "fuerza con: DOTFILES_FORCE_HOST=1 ./install.sh --only host"
                    continue
                fi
                if [[ -n $missing ]]; then
                    warn "faltan monitores del perfil $HOST: $missing; se aplica igual"
                fi
            fi
        fi

        if [[ -f $dst ]] && cmp -s "$src" "$dst"; then
            ok ".config/$rel (sin cambios)"
            continue
        fi
        [[ -e $dst ]] && { backup_path ".config/$rel" || continue; }
        if ((DRY_RUN)); then
            info "[dry-run] install -Dm644 $src $dst"
        elif install -Dm644 "$src" "$dst" 2>>"$LOG_FILE"; then
            ok ".config/$rel (host $HOST)"
        else
            fail "no se pudo copiar .config/$rel" \
                "Comprueba permisos de $dst"
        fi
        blacklist_add ".config/$rel"
    done
}

# -------------------------------------------------------------
# Agentes: ~/.agents (reglas y skills, repo aparte)
# -------------------------------------------------------------
do_dotagents() {
    step "Reglas de agentes (~/.agents)"
    local dest="$REAL_HOME/.agents"
    local repo_ssh="git@github.com:sayagodev/.agents.git"
    local repo_https="https://github.com/sayagodev/.agents.git"

    if ! have git; then
        fail "falta git" "sudo pacman -S git"
        return
    fi

    if [[ -d $dest/.git ]]; then
        if [[ -n "$(git -C "$dest" status --porcelain 2>/dev/null)" ]]; then
            warn "~/.agents tiene cambios locales; no se actualiza" \
                "Haz commit o stash en ~/.agents y repite"
        elif ((DRY_RUN)); then
            info "[dry-run] git -C $dest pull --ff-only"
        elif git -C "$dest" pull --ff-only >>"$LOG_FILE" 2>&1; then
            ok "~/.agents actualizado"
        else
            warn "no se pudo actualizar ~/.agents" \
                "Revisa red o ejecuta: git -C ~/.agents pull --ff-only"
        fi
    elif [[ -e $dest ]]; then
        warn "$dest existe pero no es un repo git; se omite" \
            "Muévelo o clónalo a mano"
    elif ((DRY_RUN)); then
        info "[dry-run] git clone $repo_ssh $dest"
    elif git clone "$repo_ssh" "$dest" >>"$LOG_FILE" 2>&1; then
        ok "~/.agents clonado"
    elif have gh && gh auth status >/dev/null 2>&1 &&
        gh repo clone sayagodev/.agents "$dest" >>"$LOG_FILE" 2>&1; then
        ok "~/.agents clonado con gh"
    elif git clone "$repo_https" "$dest" >>"$LOG_FILE" 2>&1; then
        ok "~/.agents clonado (HTTPS)"
    else
        fail "no se pudo clonar ~/.agents" \
            "Repo privado: configura una clave SSH o ejecuta 'gh auth login' y repite"
        return
    fi

    if [[ -f $dest/AGENTS.md ]]; then
        link_path ".config/opencode/AGENTS.md" "$dest/AGENTS.md"
    else
        warn "$dest/AGENTS.md no existe; no se enlaza"
    fi
}

# -------------------------------------------------------------
# Paquetes
# -------------------------------------------------------------
do_native() {
    step "Paquetes oficiales"

    if ! have pacman; then
        fail "pacman no está disponible" "Este repo asume Arch Linux"
        return
    fi

    local pkgs count
    if ((NATIVE_PKGS_SET)); then
        pkgs="$(echo $NATIVE_PKGS)"
    elif [[ -s $DOTFILES_DIR/packages/native.txt ]]; then
        pkgs="$(tr '\n' ' ' <"$DOTFILES_DIR/packages/native.txt")"
    else
        warn "packages/native.txt vacío; ejecuta ./scripts/snapshot.sh"
        pkgs=""
    fi
    count=$(wc -w <<<"$pkgs")

    if ((count == 0)); then
        info "0 paquetes oficiales seleccionados"
    elif ((DRY_RUN)); then
        info "[dry-run] sudo pacman -S --needed $count paquetes oficiales"
    elif run_logged "instalando $count paquetes oficiales (puede tardar)" \
        sudo pacman -S --needed --noconfirm $pkgs; then
        ok "paquetes oficiales ($count)"
    else
        fail "algunos paquetes oficiales fallaron" \
            "Revisa el log y ejecuta: sudo pacman -S --needed $(printf '%s' "$pkgs" | cut -c1-60)…"
    fi

    # Los paquetes de hardware del host son pacman, van con los oficiales.
    # Con una selección manual no se añaden: se instala exactamente lo elegido.
    local host_pkgs="$DOTFILES_DIR/hosts/$HOST/packages.txt"
    if ((NATIVE_PKGS_SET == 0)) && [[ -s $host_pkgs ]]; then
        local hp
        hp="$(tr '\n' ' ' <"$host_pkgs")"
        if ((DRY_RUN)); then
            info "[dry-run] sudo pacman -S --needed $(wc -l <"$host_pkgs") paquetes de $HOST"
        elif run_logged "instalando paquetes de hardware ($HOST)" \
            sudo pacman -S --needed --noconfirm $hp; then
            ok "paquetes de hardware ($HOST)"
        else
            fail "paquetes de hardware ($HOST) fallaron" \
                "Revisa hosts/$HOST/packages.txt y el log: $LOG_FILE"
        fi
    fi
}

do_aur() {
    step "Paquetes AUR"

    local aur count helper=""
    if ((AUR_PKGS_SET)); then
        aur="$(echo $AUR_PKGS)"
    elif [[ -s $DOTFILES_DIR/packages/aur.txt ]]; then
        aur="$(tr '\n' ' ' <"$DOTFILES_DIR/packages/aur.txt")"
    else
        warn "packages/aur.txt vacío; ejecuta ./scripts/snapshot.sh"
        aur=""
    fi
    count=$(wc -w <<<"$aur")

    if ((count == 0)); then
        info "0 paquetes AUR seleccionados"
        return
    fi

    have yay && helper=yay
    [[ -z $helper ]] && have paru && helper=paru

    if [[ -z $helper ]]; then
        fail "no hay helper de AUR (yay/paru)" \
            "Instala uno: sudo pacman -S --needed base-devel git && git clone https://aur.archlinux.org/yay-bin.git && cd yay-bin && makepkg -si"
    elif ((DRY_RUN)); then
        info "[dry-run] $helper -S --needed $count paquetes AUR"
    elif run_logged "instalando $count paquetes AUR con $helper (compilaciones pueden tardar)" \
        "$helper" -S --needed --noconfirm $aur; then
        ok "paquetes AUR ($count)"
    else
        fail "algunos paquetes AUR fallaron" \
            "Revisa el log: $LOG_FILE  ·  reintenta: $helper -S --needed $(printf '%s' "$aur" | cut -c1-60)…"
    fi
}

do_flatpak() {
    step "Flatpak"

    if ! have flatpak; then
        warn "flatpak no está instalado; se omite"
        return
    fi

    local fps count
    if ((FLATPAK_PKGS_SET)); then
        fps="$(echo $FLATPAK_PKGS)"
    elif [[ -s $DOTFILES_DIR/packages/flatpak.txt ]]; then
        fps="$(tr '\n' ' ' <"$DOTFILES_DIR/packages/flatpak.txt")"
    else
        warn "packages/flatpak.txt vacío; ejecuta ./scripts/snapshot.sh"
        fps=""
    fi
    count=$(wc -w <<<"$fps")

    if ((count == 0)); then
        info "0 apps flatpak seleccionadas"
        return
    fi

    if ((DRY_RUN)); then
        info "[dry-run] flatpak install $count apps"
    elif run_logged "instalando $count apps flatpak" \
        flatpak install -y --noninteractive $fps; then
        ok "apps flatpak ($count)"
    else
        fail "algunas apps flatpak fallaron" \
            "Ejecuta: flatpak install $fps"
    fi
}

# -------------------------------------------------------------
# Voxtype (dictado por voz, opcional)
# -------------------------------------------------------------
voxtype_model_installed() {
    local model="$1"
    local dir="${XDG_DATA_HOME:-$REAL_HOME/.local/share}/voxtype/models"
    [[ -e "$dir/ggml-$model.bin" || -e "$dir/$model" || -d "$dir/$model" ]]
}

# Lee una clave de una sección TOML concreta (p. ej. [gguf] model).
voxtype_cfg_get() {
    local file="$1" section="$2" key="$3"
    awk -v section="$section" -v key="$key" '
        /^[[:space:]]*\[/ {
            name=$0
            gsub(/^[[:space:]]*\[/, "", name)
            gsub(/\][[:space:]]*$/, "", name)
            in_section=(name == section)
            next
        }
        in_section && $0 ~ ("^[[:space:]]*" key "[[:space:]]*=") {
            value=$0
            sub(/^[^=]*=[[:space:]]*/, "", value)
            sub(/[[:space:]]*#.*$/, "", value)
            gsub(/^"|"$/, "", value)
            print value
            exit
        }
    ' "$file"
}

# Lee una clave del nivel superior (antes de la primera sección),
# como engine = "gguf".
voxtype_cfg_top() {
    local file="$1" key="$2"
    awk -v key="$key" '
        /^[[:space:]]*\[/ { exit }
        $0 ~ ("^[[:space:]]*" key "[[:space:]]*=") {
            value=$0
            sub(/^[^=]*=[[:space:]]*/, "", value)
            sub(/[[:space:]]*#.*$/, "", value)
            gsub(/^"|"$/, "", value)
            print value
            exit
        }
    ' "$file"
}

do_voxtype() {
    step "Voxtype (dictado por voz, opcional)"

    # Config completa por máquina. El modelo vive en el propio TOML,
    # así `voxtype setup check` y el CLI ven lo mismo que el servicio.
    local src="$DOTFILES_DIR/hosts/$HOST/voxtype/config.toml"
    if [[ ! -f $src ]]; then
        warn "no hay hosts/$HOST/voxtype/config.toml; se omite voxtype"
        warn "copia hosts/dev/voxtype/config.toml a hosts/$HOST/voxtype/ y ajusta el modelo"
        return
    fi

    # Motor y modelo según el perfil: [gguf] Qwen en laptop o
    # [whisper] medium en dev, sin depender del orden del TOML.
    local engine model
    engine="$(voxtype_cfg_top "$src" engine)"
    engine="${engine:-whisper}"
    model="$(voxtype_cfg_get "$src" "$engine" model)"
    [[ -n $model ]] || model="$(voxtype_cfg_get "$src" whisper model)"
    [[ -n $model ]] || model="small"

    # 1. Config del host → ~/.config/voxtype/config.toml (symlink).
    link_path ".config/voxtype/config.toml" "$src"

    # 2. Paquete AUR (voxtype-bin: binarios precompilados).
    # El paquete `voxtype` compila desde fuente y su `cargo test` falla
    # porque este bashrc imprime el aviso de `bind` en comandos no
    # interactivos; además tarda 20+ minutos. `voxtype-bin` lo evita.
    if ! have voxtype; then
        local helper=""
        have yay && helper=yay
        [[ -z $helper ]] && have paru && helper=paru
        if [[ -z $helper ]]; then
            fail "voxtype no está instalado y no hay helper de AUR" \
                "Instala yay/paru y repite, o: yay -S voxtype-bin"
            return
        fi
        if ((DRY_RUN)); then
            info "[dry-run] $helper -S --needed voxtype-bin"
        elif run_logged "instalando voxtype-bin desde AUR" \
            "$helper" -S --needed --noconfirm voxtype-bin; then
            ok "voxtype instalado"
        else
            fail "no se pudo instalar voxtype" \
                "Revisa el log: $LOG_FILE  ·  o instálalo a mano: $helper -S voxtype-bin"
            return
        fi
    else
        ok "voxtype ya instalado"
    fi

    # 3. Dependencias de salida y de pausa de música
    local missing=()
    have wtype || missing+=(wtype)
    have wl-copy || missing+=(wl-clipboard)
    have playerctl || missing+=(playerctl)
    if ((${#missing[@]})); then
        if ((DRY_RUN)); then
            info "[dry-run] sudo pacman -S --needed ${missing[*]}"
        elif have pacman && run_logged "instalando dependencias de voxtype" \
            sudo pacman -S --needed --noconfirm "${missing[@]}"; then
            ok "dependencias de voxtype (${missing[*]})"
        else
            warn "faltan dependencias de voxtype: ${missing[*]} (sudo pacman -S ${missing[*]})"
        fi
    else
        ok "dependencias de salida (wtype, wl-clipboard, playerctl)"
    fi

    # 4. Modelo del motor activo (Qwen3-ASR en laptop, medium en dev)
    info "motor $engine · modelo $model"
    if ((DRY_RUN)); then
        info "[dry-run] voxtype setup --download --model $model"
    elif voxtype_model_installed "$model"; then
        ok "modelo $model ya descargado"
    elif run_logged "descargando modelo $model" \
        voxtype setup --download --model "$model" --no-post-install; then
        ok "modelo $model descargado"
    else
        fail "no se pudo descargar el modelo $model" \
            "Pruébalo a mano: voxtype setup --download --model $model"
    fi

    # 5. GPU: driver Vulkan y wrapper de voxtype
    local gpu_vendor="" driver="" v id
    for v in /sys/class/drm/card*/device/vendor; do
        [[ -r $v ]] || continue
        read -r id <"$v"
        case "$id" in
            0x8086) gpu_vendor=intel; break ;;
            0x1002) gpu_vendor=amd; break ;;
            0x10de) gpu_vendor=nvidia; break ;;
        esac
    done
    case "$gpu_vendor" in
        intel) driver="vulkan-intel" ;;
        amd) driver="vulkan-radeon" ;;
    esac
    if [[ -n $driver ]] && ! pacman -Qq "$driver" >/dev/null 2>&1; then
        if ((DRY_RUN)); then
            info "[dry-run] sudo pacman -S --needed $driver"
        elif run_logged "instalando driver Vulkan ($driver)" \
            sudo pacman -S --needed --noconfirm "$driver"; then
            ok "driver Vulkan instalado ($driver)"
        else
            warn "no se pudo instalar $driver; voxtype usará CPU"
        fi
    fi
    if voxtype_gpu_active; then
        ok "voxtype ya usa GPU (Vulkan)"
    elif ls /usr/share/vulkan/icd.d/*.json >/dev/null 2>&1; then
        if ((DRY_RUN)); then
            info "[dry-run] sudo voxtype setup gpu --enable"
        elif run_logged "activando GPU (Vulkan) para voxtype" \
            sudo voxtype setup gpu --enable; then
            ok "voxtype usando GPU (Vulkan)"
        else
            warn "no se pudo activar GPU; revisa: sudo voxtype setup gpu --enable"
        fi
    else
        warn "no hay driver Vulkan; voxtype usará CPU"
    fi

    # 6. Servicio de usuario
    if ! have systemctl; then
        warn "systemctl no está disponible; no se habilita voxtype.service"
        return
    fi
    if ((DRY_RUN)); then
        info "[dry-run] systemctl --user enable --now voxtype.service"
        return
    fi

    if ! systemctl --user enable voxtype.service >>"$LOG_FILE" 2>&1; then
        fail "no se pudo habilitar voxtype.service" \
            "Necesita una sesión de usuario activa: systemctl --user enable --now voxtype.service"
        return
    fi
    ok "voxtype.service habilitado"

    # Reinicia siempre: así se aplican cambios del TOML (modelo,
    # idioma, meeting…) aunque el symlink no haya cambiado.
    if systemctl --user restart voxtype.service >>"$LOG_FILE" 2>&1; then
        ok "voxtype.service reiniciado (motor $engine · modelo $model)"
    else
        warn "no se pudo reiniciar voxtype.service; hazlo a mano: systemctl --user restart voxtype"
    fi
}

# -------------------------------------------------------------
# OpenCode remoto (Telegram + MCP de Hyprland, opcional)
# -------------------------------------------------------------

# Dependencias que el router semántico necesita en tiempo de ejecución.
# --only agent no ejecuta do_native, así que las resolvemos aquí para que
# una instalación desde cero no dependa de recordar paquetes a mano.
agent_ensure_deps() {
    if ! have pacman; then
        fail "pacman no está disponible" "Este repo asume Arch Linux"
        return 1
    fi

    local -a missing=()
    local pkg
    for pkg in jq grim wtype tesseract tesseract-data-eng imagemagick \
        python python-gobject at-spi2-core curl tar git tmux kitty; do
        pacman -Qq "$pkg" >/dev/null 2>&1 || missing+=("$pkg")
    done
    have chromium || have google-chrome || have google-chrome-stable || missing+=(chromium)
    have node || missing+=(nodejs)
    have npm || missing+=(npm)

    if ((${#missing[@]})); then
        mapfile -t missing < <(printf '%s\n' "${missing[@]}" | sort -u)
        if ((DRY_RUN)); then
            info "[dry-run] sudo pacman -S --needed --noconfirm ${missing[*]}"
        elif run_logged "instalando dependencias del agente (${#missing[@]} paquetes)" \
            sudo pacman -S --needed --noconfirm "${missing[@]}"; then
            ok "dependencias del agente instaladas (${missing[*]})"
        else
            fail "no se pudieron instalar las dependencias del agente" \
                "Ejecuta: sudo pacman -S --needed ${missing[*]}"
            return 1
        fi
    else
        ok "dependencias del agente ya presentes"
    fi

    if ((DRY_RUN)); then
        return 0
    fi

    for cmd in jq grim wtype tesseract magick python3 kitty; do
        if ! have "$cmd"; then
            fail "falta $cmd después de instalar dependencias" \
                "Revisa el log: $LOG_FILE"
            return 1
        fi
    done
    if ! python3 -c 'import gi; gi.require_version("Atspi", "2.0")' >/dev/null 2>&1; then
        fail "Python no puede cargar el typelib Atspi" \
            "Instala python-gobject y at-spi2-core, y comprueba: python3 -c 'import gi; gi.require_version(\"Atspi\", \"2.0\")'"
        return 1
    fi
    have chromium || have google-chrome || have google-chrome-stable || {
        fail "falta Chromium/Chrome" "sudo pacman -S chromium"
        return 1
    }
    ok "Python + Atspi, Chromium y utilidades listos"
    return 0
}

do_agent() {
    step "OpenCode remoto (Telegram + MCP de Hyprland)"

    if ! have hyprctl; then
        warn "no hay Hyprland en esta sesión; se omite opencode-remote"
        warn "ejecuta esta categoría dentro de una sesión Hyprland"
        return
    fi
    agent_ensure_deps || return

    if ! have node; then
        fail "falta node" \
            "Instala nvm con ./install.sh --tools y abre un shell nuevo, o: sudo pacman -S nodejs npm"
        return
    fi
    local node_version
    node_version="$(node --version 2>/dev/null | sed 's/^v//')"
    if ! version_ge "$node_version" "22.14"; then
        fail "Node $node_version es demasiado antiguo" \
            "Necesitas Node 22.14 o superior; con nvm: nvm install 22 && nvm alias default 22"
        return
    fi
    if ! have jq; then
        fail "falta jq" "sudo pacman -S jq"
        return
    fi
    if ! have grim; then
        fail "falta grim" "sudo pacman -S grim"
        return
    fi
    if ! have tmux; then
        warn "falta tmux; el agente no podrá gestionar servidores persistentes" \
            "sudo pacman -S tmux"
    fi
    if ! have curl || ! have tar; then
        fail "faltan curl o tar para instalar wayland-mcp" \
            "sudo pacman -S curl tar"
        return
    fi
    if ! have chromium && ! have google-chrome && ! have google-chrome-stable; then
        fail "falta Chromium o Chrome para Playwright" \
            "sudo pacman -S chromium"
        return
    fi
    if ! have opencode; then
        if [[ -x $REAL_HOME/.opencode/bin/opencode ]]; then
            export PATH="$REAL_HOME/.opencode/bin:$PATH"
        elif ((DRY_RUN)); then
            info "[dry-run] instalar OpenCode con el instalador oficial"
        elif run_logged "instalando OpenCode" \
            bash -c 'curl -fsSL https://opencode.ai/install | bash'; then
            export PATH="$REAL_HOME/.opencode/bin:$PATH"
            ok "OpenCode instalado"
        else
            fail "no se pudo instalar OpenCode" \
                "Instálalo a mano: curl -fsSL https://opencode.ai/install | bash"
            return
        fi
    fi

    local src="$DOTFILES_DIR/overlay/.local/share/opencode-remote"
    local dst="${XDG_DATA_HOME:-$REAL_HOME/.local/share}/opencode-remote"
    if [[ ! -d $src ]]; then
        fail "falta el código de opencode-remote en el repo" \
            "Revisa overlay/.local/share/opencode-remote"
        return
    fi

    if ((DRY_RUN)); then
        info "[dry-run] copiar $src -> $dst"
    else
        mkdir -p "$dst" 2>>"$LOG_FILE" || {
            fail "no se pudo crear $dst" "Comprueba permisos de $(dirname "$dst")"
            return
        }
        if cp -a "$src/." "$dst/" 2>>"$LOG_FILE"; then
            ok "código copiado a $dst"
        else
            fail "no se pudo copiar el código a $dst" "Revisa $LOG_FILE"
            return
        fi
    fi

    local pkg=""
    have pnpm && pkg=pnpm
    [[ -z $pkg ]] && have npm && pkg=npm
    if [[ -z $pkg ]]; then
        fail "falta pnpm o npm" "Instala pnpm: sudo pacman -S pnpm"
        return
    fi

    if ((DRY_RUN)); then
        if [[ $pkg == pnpm ]]; then
            info "[dry-run] cd $dst && pnpm install --frozen-lockfile"
        else
            info "[dry-run] cd $dst && npm install --no-audit --no-fund"
        fi
        info "[dry-run] cd $dst && $pkg run build"
    else
        local install_ok=0
        if [[ $pkg == pnpm ]]; then
            (cd "$dst" && pnpm install --frozen-lockfile >>"$LOG_FILE" 2>&1) &&
                install_ok=1
        else
            (cd "$dst" && npm install --no-audit --no-fund >>"$LOG_FILE" 2>&1) &&
                install_ok=1
        fi
        if ((!install_ok)); then
            fail "no se pudieron instalar las dependencias de opencode-remote" \
                "Revisa $LOG_FILE y ejecuta: cd $dst && $pkg install"
            return
        fi
        if (cd "$dst" && "$pkg" run build >>"$LOG_FILE" 2>&1); then
            ok "Ling compilado"
        else
            fail "no se pudo compilar Ling" \
                "Revisa $LOG_FILE y ejecuta: cd $dst && $pkg run build"
            return
        fi
    fi

    local bin_dir="$REAL_HOME/.local/bin"
    if ((DRY_RUN)); then
        info "[dry-run] crear $bin_dir/hypr-agent, $bin_dir/hypr-agent-mcp y $bin_dir/ling-ui-mcp"
    else
        mkdir -p "$bin_dir" 2>>"$LOG_FILE" || {
            fail "no se pudo crear $bin_dir" "Comprueba permisos de $REAL_HOME/.local"
            return
        }
        cat > "$bin_dir/hypr-agent" <<EOF
#!/usr/bin/env bash
exec node "$dst/dist/cli.js" "\$@"
EOF
        cat > "$bin_dir/hypr-agent-mcp" <<EOF
#!/usr/bin/env bash
exec node "$dst/dist/mcp.js" "\$@"
EOF
        cat > "$bin_dir/ling-ui-mcp" <<EOF
#!/usr/bin/env bash
exec node "$dst/dist/ui-mcp.js" "\$@"
EOF
        chmod 755 "$bin_dir/hypr-agent" "$bin_dir/hypr-agent-mcp" "$bin_dir/ling-ui-mcp" 2>>"$LOG_FILE"
        if install -Dm755 "$dst/scripts/playwright-mcp-profile" \
            "$bin_dir/playwright-mcp-profile" 2>>"$LOG_FILE"; then
            ok "envoltorio playwright-mcp-profile"
        else
            fail "no se pudo instalar playwright-mcp-profile" \
                "Revisa $dst/scripts/playwright-mcp-profile"
        fi
        ok "envoltorios hypr-agent, hypr-agent-mcp y ling-ui-mcp"
    fi

    if ! have wayland-mcp; then
        if ((DRY_RUN)); then
            info "[dry-run] descargar wayland-mcp 0.5.2 en $bin_dir"
        else
            local wl_arch=""
            case "$(uname -m)" in
                x86_64|amd64) wl_arch=amd64 ;;
                aarch64|arm64) wl_arch=arm64 ;;
                *) warn "arquitectura no soportada por wayland-mcp: $(uname -m)" ;;
            esac
            if [[ -n $wl_arch ]]; then
                local wl_tmp
                wl_tmp="$(mktemp -d)"
                if curl -fsSL --retry 3 -o "$wl_tmp/wayland-mcp.tar.gz" \
                    "https://github.com/alex-oleshkevich/wayland-mcp/releases/download/v0.5.2/wayland-mcp-v0.5.2-linux-${wl_arch}.tar.gz" &&
                    tar xzf "$wl_tmp/wayland-mcp.tar.gz" -C "$wl_tmp" &&
                    install -Dm755 \
                        "$wl_tmp/wayland-mcp-v0.5.2-linux-${wl_arch}/wayland-mcp" \
                        "$bin_dir/wayland-mcp"; then
                    ok "wayland-mcp instalado"
                else
                    fail "no se pudo instalar wayland-mcp" \
                        "Descárgalo de https://github.com/alex-oleshkevich/wayland-mcp/releases"
                fi
                rm -rf "$wl_tmp"
            fi
        fi
    else
        ok "wayland-mcp ya instalado"
    fi

    if ! have playwright-mcp; then
        if ((DRY_RUN)); then
            info "[dry-run] npm install -g @playwright/mcp@0.0.86"
        elif run_logged "instalando Playwright MCP" \
            npm install -g @playwright/mcp@0.0.86; then
            ok "Playwright MCP instalado"
        else
            fail "no se pudo instalar Playwright MCP" \
                "npm install -g @playwright/mcp@0.0.86"
        fi
    else
        ok "Playwright MCP ya instalado"
    fi

    if ! have opencode-telegram; then
        if ((DRY_RUN)); then
            info "[dry-run] npm install -g @grinev/opencode-telegram-bot@0.30.2"
        elif run_logged "instalando bot de Telegram" \
            npm install -g @grinev/opencode-telegram-bot@0.30.2; then
            ok "bot de Telegram instalado"
        else
            fail "no se pudo instalar el bot de Telegram" \
                "npm install -g @grinev/opencode-telegram-bot@0.30.2"
        fi
    else
        ok "bot de Telegram ya instalado"
    fi

    local opencode_bin=""
    have opencode && opencode_bin="$(command -v opencode)"
    [[ -z $opencode_bin && -x $REAL_HOME/.opencode/bin/opencode ]] && \
        opencode_bin="$REAL_HOME/.opencode/bin/opencode"
    if [[ -z $opencode_bin ]]; then
        fail "falta el binario de OpenCode" \
            "Instálalo con: curl -fsSL https://opencode.ai/install | bash"
        return
    fi
    export PATH="$(dirname "$opencode_bin"):$PATH"
    if ((DRY_RUN)); then
        info "[dry-run] $opencode_bin service start"
    elif "$opencode_bin" service start >>"$LOG_FILE" 2>&1; then
        ok "servicio OpenCode iniciado"
    else
        fail "no se pudo iniciar el servicio de OpenCode" \
            "Ejecuta: $opencode_bin service start"
        return
    fi

    if ((DRY_RUN)); then
        info "[dry-run] bash $dst/scripts/configure-opencode.sh"
    elif run_logged "configurando MCPs en OpenCode" \
        bash "$dst/scripts/configure-opencode.sh"; then
        ok "MCPs hypr, ui, wayland y playwright configurados en OpenCode"
    else
        fail "no se pudieron configurar los MCPs" \
            "Ejecuta: bash $dst/scripts/configure-opencode.sh"
    fi

    local env_file="$REAL_HOME/.config/opencode-telegram-bot/.env"
    if [[ -n ${TELEGRAM_BOT_TOKEN:-} && -n ${TELEGRAM_ALLOWED_USER_ID:-} ]]; then
        if ((DRY_RUN)); then
            info "[dry-run] configurar el bot desde TELEGRAM_BOT_TOKEN y TELEGRAM_ALLOWED_USER_ID"
        elif run_logged "configurando el bot de Telegram" \
            bash "$dst/scripts/configure-telegram.sh"; then
            ok "bot de Telegram configurado"
        else
            fail "no se pudo configurar el bot de Telegram" \
                "Ejecuta: bash $dst/scripts/configure-telegram.sh"
        fi
    elif [[ -f $env_file ]]; then
        ok "bot ya configurado ($env_file)"
    elif [[ -t 0 && -t 1 ]]; then
        if ((DRY_RUN)); then
            info "[dry-run] pedir token del bot y configurarlo"
        elif run_logged "configurando el bot de Telegram" \
            bash "$dst/scripts/configure-telegram.sh"; then
            ok "bot de Telegram configurado"
        else
            fail "no se pudo configurar el bot de Telegram" \
                "Ejecuta: bash $dst/scripts/configure-telegram.sh"
        fi
    else
        warn "bot sin configurar; ejecuta: bash $dst/scripts/configure-telegram.sh"
    fi

    local settings_file="$REAL_HOME/.config/opencode-telegram-bot/settings.json"
    if ((DRY_RUN)); then
        info "[dry-run] configurar el bot en modo minimal"
    else
        mkdir -p "$(dirname "$settings_file")" 2>>"$LOG_FILE" || true
        if [[ -f $settings_file ]]; then
            if jq '.outputMode = "minimal" | .showThinkingContent = false | .showAssistantRunFooter = false' \
                "$settings_file" >"$settings_file.tmp" 2>>"$LOG_FILE"; then
                mv "$settings_file.tmp" "$settings_file"
                ok "bot en modo minimal"
            else
                rm -f "$settings_file.tmp"
                warn "no se pudo actualizar settings.json"
            fi
        else
            printf '%s\n' '{"outputMode":"minimal","showThinkingContent":false,"showAssistantRunFooter":false}' \
                >"$settings_file"
            chmod 600 "$settings_file" 2>/dev/null || true
            ok "bot en modo minimal"
        fi
    fi

    local apps_src="$DOTFILES_DIR/overlay/.config/opencode-remote/apps.json"
    local apps_dst="$REAL_HOME/.config/opencode-remote/apps.json"
    if [[ -f $apps_src ]]; then
        if ((DRY_RUN)); then
            info "[dry-run] instalar $apps_dst si falta"
        elif [[ ! -f $apps_dst ]]; then
            if install -Dm644 "$apps_src" "$apps_dst" 2>>"$LOG_FILE"; then
                ok "apps.json instalado"
            else
                warn "no se pudo instalar apps.json"
            fi
        else
            ok "apps.json ya existe"
        fi
    fi

    local commands_dir="$REAL_HOME/.config/opencode-telegram-bot/local-commands"
    if ((DRY_RUN)); then
        info "[dry-run] instalar /bypass y el registro de comandos del bot"
    else
        mkdir -p "$commands_dir" 2>>"$LOG_FILE" || true
        if install -Dm700 "$dst/scripts/telegram-bypass.sh" \
            "$commands_dir/bypass.sh" 2>>"$LOG_FILE"; then
            ok "comando /bypass instalado"
        else
            fail "no se pudo instalar /bypass" \
                "Revisa $dst/scripts/telegram-bypass.sh"
        fi
        cat >"$commands_dir/bypass.json" <<EOF
{
  "description": "Activar o desactivar aprobaciones de Hyprland",
  "exec": "$commands_dir/bypass.sh",
  "allowWhenBusy": true
}
EOF
        chmod 600 "$commands_dir/bypass.json" 2>>"$LOG_FILE" || true
        if install -Dm700 "$dst/scripts/register-telegram-commands.sh" \
            "$commands_dir/register-commands.sh" 2>>"$LOG_FILE"; then
            ok "registro de /bypass preparado"
        else
            fail "no se pudo preparar el registro de comandos" \
                "Revisa $dst/scripts/register-telegram-commands.sh"
        fi
        if bash "$commands_dir/bypass.sh" --apply >>"$LOG_FILE" 2>&1; then
            ok "bypass de Hyprland aplicado según su estado"
        else
            warn "no se pudo aplicar el estado del bypass"
        fi
    fi

    if ! have systemctl; then
        warn "systemctl no disponible; no se instala el servicio del bot"
        return
    fi

    local unit_src="$DOTFILES_DIR/system/opencode-telegram.service.in"
    local unit_dst="$REAL_HOME/.config/systemd/user/opencode-telegram.service"
    if [[ ! -f $unit_src ]]; then
        fail "falta system/opencode-telegram.service.in" "El repo está incompleto"
        return
    fi

    if ((DRY_RUN)); then
        info "[dry-run] generar $unit_dst"
        info "[dry-run] systemctl --user daemon-reload && systemctl --user enable opencode-telegram.service"
        return
    fi

    local node_bin bot_bin node_dir
    node_bin="$(command -v node)"
    bot_bin="$(command -v opencode-telegram || true)"
    if [[ -z $bot_bin ]]; then
        warn "no encuentro opencode-telegram; no se genera el servicio"
        return
    fi
    node_dir="$(dirname "$node_bin")"
    mkdir -p "$(dirname "$unit_dst")" 2>>"$LOG_FILE" || {
        fail "no se pudo crear $(dirname "$unit_dst")" "Comprueba permisos"
        return
    }
    sed -e "s|__NODE__|$node_bin|g" \
        -e "s|__BOT_BIN__|$bot_bin|g" \
        -e "s|__NODE_BIN_DIR__|$node_dir|g" \
        "$unit_src" >"$unit_dst" 2>>"$LOG_FILE" || {
        fail "no se pudo generar el servicio del bot" "Revisa $LOG_FILE"
        return
    }
    systemctl --user daemon-reload >>"$LOG_FILE" 2>&1 || true
    local bot_marker="$REAL_HOME/.config/opencode-telegram-bot/disabled"
    if [[ ${AGENT_DISABLE_TELEGRAM:-0} == 1 || -f $bot_marker ]]; then
        mkdir -p "$(dirname "$bot_marker")" >>"$LOG_FILE" 2>&1 || true
        : >"$bot_marker" 2>>"$LOG_FILE" || true
        chmod 600 "$bot_marker" 2>/dev/null || true
        systemctl --user disable opencode-telegram.service >>"$LOG_FILE" 2>&1 || true
        systemctl --user stop opencode-telegram.service >>"$LOG_FILE" 2>&1 || true
        ok "bot de Telegram desactivado y apagado (marcador $bot_marker)"
    else
        if systemctl --user enable opencode-telegram.service >>"$LOG_FILE" 2>&1; then
            ok "opencode-telegram.service habilitado"
        else
            warn "no se pudo habilitar el servicio" \
                "Ejecuta: systemctl --user enable opencode-telegram.service"
        fi

        if [[ ${AGENT_SKIP_TELEGRAM:-0} == 1 ]]; then
            warn "bot no iniciado (AGENT_SKIP_TELEGRAM=1)"
        elif [[ -f $env_file ]]; then
            if systemctl --user restart opencode-telegram.service >>"$LOG_FILE" 2>&1; then
                ok "bot de Telegram iniciado"
            else
                warn "no se pudo iniciar el bot" \
                    "Revisa: systemctl --user status opencode-telegram"
            fi
        else
            warn "el servicio queda habilitado pero no iniciado; configura el bot y ejecuta: systemctl --user start opencode-telegram"
        fi
    fi

    if ((DRY_RUN)); then
        info "[dry-run] cd $dst && node test/ui-e2e.mjs"
    elif [[ ${AGENT_SKIP_E2E:-0} == 1 ]]; then
        warn "prueba E2E omitida (AGENT_SKIP_E2E=1)"
    else
        mkdir -p "$dst/docs" >>"$LOG_FILE" 2>&1 || true
        if (cd "$dst" && node test/ui-e2e.mjs >>"$LOG_FILE" 2>&1); then
            ok "prueba E2E semántica (35 checks)"
        else
            fail "la prueba E2E semántica falló" \
                "Revisa $LOG_FILE y ejecuta: cd $dst && node test/ui-e2e.mjs"
        fi
    fi
}

# -------------------------------------------------------------
# Herramientas fuera de pacman
# -------------------------------------------------------------
do_tools() {
    step "Herramientas (oh-my-posh, nvm…)"
    if [[ ! -x $DOTFILES_DIR/bootstrap/tools.sh ]]; then
        fail "bootstrap/tools.sh no existe o no es ejecutable" \
            "Ejecuta: chmod +x '$DOTFILES_DIR/bootstrap/tools.sh'"
        return
    fi
    local args=()
    ((DRY_RUN)) && args+=(--dry-run)
    if "$DOTFILES_DIR/bootstrap/tools.sh" "${args[@]}"; then
        ok "herramientas"
    else
        fail "las herramientas no se instalaron completas" \
            "Revisa la salida de bootstrap/tools.sh; es idempotente, puedes repetirlo"
    fi
}

# -------------------------------------------------------------
# Servicios, grupos y unidades de usuario
# -------------------------------------------------------------
do_system() {
    step "Sistema (servicios y grupos)"

    local unit group
    local services="$DOTFILES_DIR/system/services.txt"

    if [[ -s $services ]]; then
        while IFS= read -r unit; do
            [[ -z $unit ]] && continue
            if systemctl is-enabled --quiet "$unit" 2>/dev/null; then
                ok "$unit ya habilitado"
                continue
            fi
            if ((DRY_RUN)); then
                info "[dry-run] sudo systemctl enable --now $unit"
                continue
            fi
            if sudo systemctl enable --now "$unit" >>"$LOG_FILE" 2>&1; then
                ok "$unit habilitado"
            else
                fail "no se pudo habilitar $unit" \
                    "Mira: systemctl status $unit  ·  o hazlo a mano: sudo systemctl enable --now $unit"
            fi
        done <"$services"
    fi

    local groups_file="$DOTFILES_DIR/system/groups.txt"
    if [[ -s $groups_file ]]; then
        while IFS= read -r group; do
            [[ -z $group ]] && continue
            if id -nG "$(id -un)" | grep -qw -- "$group"; then
                ok "grupo $group (ya perteneces)"
                continue
            fi
            if ((DRY_RUN)); then
                info "[dry-run] sudo usermod -aG $group $(id -un)"
            elif sudo usermod -aG "$group" "$(id -un)" >>"$LOG_FILE" 2>&1; then
                ok "grupo $group añadido (requiere volver a entrar)"
            else
                fail "no se pudo añadir el grupo $group" \
                    "Hazlo a mano: sudo usermod -aG $group $(id -un)"
            fi
        done <"$groups_file"
    fi

    local user_unit
    local user_units="$DOTFILES_DIR/system/user-units.txt"
    if [[ -s $user_units ]]; then
        while IFS= read -r user_unit; do
            [[ -z $user_unit ]] && continue
            if systemctl --user is-enabled --quiet "$user_unit" 2>/dev/null; then
                ok "$user_unit (usuario, ya habilitado)"
                continue
            fi
            if ((DRY_RUN)); then
                info "[dry-run] systemctl --user enable $user_unit"
                continue
            fi
            if systemctl --user enable "$user_unit" >>"$LOG_FILE" 2>&1; then
                ok "$user_unit habilitado (usuario)"
            else
                fail "no se pudo habilitar $user_unit (usuario)" \
                    "Necesita una sesión de usuario activa; ejecuta: systemctl --user enable $user_unit"
            fi
        done <"$user_units"
    fi
}

# -------------------------------------------------------------
# Neovim (repo propio)
# -------------------------------------------------------------
do_nvim() {
    step "Neovim"
    local repo="${NVIM_REPO:-git@github.com:sayagodev/nvim.git}"
    local dst="$REAL_HOME/.config/nvim"

    if [[ -d $dst/.git ]]; then
        ok "nvim ya está clonado en $dst"
        return
    fi
    if [[ -e $dst ]]; then
        warn "$dst existe pero no es un repo git; no lo toco"
        warn "muévelo aparte y repite, o clónalo a mano: git clone $repo $dst"
        return
    fi
    if ! have git; then
        fail "git no está instalado" "sudo pacman -S git"
        return
    fi
    if ((DRY_RUN)); then
        info "[dry-run] git clone $repo $dst"
        return
    fi
    if run_logged "clonando $repo" git clone "$repo" "$dst"; then
        ok "nvim clonado desde $repo"
    else
        fail "no se pudo clonar el repo de nvim" \
            "Si es privado y falla SSH: NVIM_REPO=https://github.com/sayagodev/nvim.git ./install.sh --nvim"
    fi
}

# -------------------------------------------------------------
# Validación previa
# -------------------------------------------------------------
preflight() {
    step "Comprobaciones previas"

    if ((DRY_RUN)); then
        info "modo dry-run: no se escribe nada"
    fi

    have bash || fail "bash no encontrado" "Instala bash (no deberías necesitarlo)"

    if ! detect_ml4w; then
        printf '\n%s✘ No encuentro la instalación de ML4W.%s\n' "$C_RED" "$C_RESET"
        printf '  %sSin el árbol de ML4W no hay dónde aplicar el overlay.%s\n\n' "$C_DIM" "$C_RESET"
        printf '  Instálalo primero:\n'
        printf '    %shttps://github.com/mylinuxforwork/dotfiles%s\n' "$C_BLUE" "$C_RESET"
        printf '  o con el instalador:\n'
        printf '    %sml4w-dotfiles-installer%s\n\n' "$C_BLUE" "$C_RESET"
        printf '  Después vuelve a ejecutar: %s./install.sh%s\n' "$C_BOLD" "$C_RESET"
        exit 2
    fi
    ok "ML4W detectado en $ML4W_ROOT"

    if [[ -f $REAL_HOME/.config/ml4w/version.json ]] && have jq; then
        local ver base
        ver="$(jq -r '.Version // "desconocida"' "$REAL_HOME/.config/ml4w/version.json" 2>/dev/null)"
        base="$(cat "$DOTFILES_DIR/overrides/BASE_VERSION" 2>/dev/null || echo desconocida)"
        info "versión declarada por ML4W: $ver (base de los overrides: $base)"
    fi

    if [[ ! -d $DOTFILES_DIR/overlay ]]; then
        fail "no existe overlay/ en el repo" "¿Estás ejecutando el install.sh correcto?"
    fi
    if [[ ! -d $DOTFILES_DIR/overrides ]]; then
        fail "no existe overrides/ en el repo" "El repo está incompleto"
    fi

    start_sudo
}

# -------------------------------------------------------------
# Resumen
# -------------------------------------------------------------
summary() {
    printf '\n%s━━ Resumen %s%s\n' "$C_BOLD" "$C_RESET" ""

    if ((${#FAILED[@]} == 0)); then
        printf '  %s✔ %d acciones correctas, %d avisos, 0 fallos%s\n' \
            "$C_GREEN" "$OK_COUNT" "$WARN_COUNT" "$C_RESET"
        printf '  %sLog: %s%s\n' "$C_DIM" "$LOG_FILE" "$C_RESET"
        if ((DRY_RUN)); then
            printf '\n  %sDry-run: no se ha modificado nada.%s\n' "$C_BLUE" "$C_RESET"
        else
            printf '\n  %sSiguiente paso: abre un shell nuevo y recarga Hyprland (%s + SHIFT + R).%s\n' \
                "$C_DIM" "SUPER" "$C_RESET"
        fi
        return 0
    fi

    printf '  %s✘ %d fallo(s), %d avisos, %d acciones correctas%s\n\n' \
        "$C_RED" "${#FAILED[@]}" "$WARN_COUNT" "$OK_COUNT" "$C_RESET"
    printf '  %sQué falló y cómo arreglarlo:%s\n' "$C_BOLD" "$C_RESET"
    local item desc hint
    for item in "${FAILED[@]}"; do
        desc="${item%%|*}"
        hint="${item#*|}"
        printf '    %s✘ %s%s\n' "$C_RED" "$desc" "$C_RESET"
        [[ -n $hint ]] && printf '      %s↳ %s%s\n' "$C_YELLOW" "$hint" "$C_RESET"
    done
    printf '\n  %sLog completo: %s%s\n' "$C_DIM" "$LOG_FILE" "$C_RESET"
    printf '  %sPuedes repetir ./install.sh: es idempotente.%s\n' "$C_DIM" "$C_RESET"
    return 1
}

# -------------------------------------------------------------
# Main
# -------------------------------------------------------------
# should_run <categoría>
#   Sin --only: las categorías de config siempre; el resto según su flag.
#   Con --only: solo las listadas.
should_run() {
    local key="$1"
    if [[ -n $ONLY ]]; then
        [[ ",$ONLY," == *",$key,"* ]]
        return
    fi
    case "$key" in
        links|overrides|host|dotagents) return 0 ;;
        native|aur|flatpak) ((DO_PACKAGES)) ;;
        tools) ((DO_TOOLS)) ;;
        system) ((DO_SYSTEM)) ;;
        nvim) ((DO_NVIM)) ;;
        voxtype) ((DO_VOXTYPE)) ;;
        agent) ((DO_AGENT)) ;;
        *) return 1 ;;
    esac
}

validate_only() {
    [[ -z $ONLY ]] && return 0
    ONLY="${ONLY// /}" # tolera "links, overrides"
    # Alias cómodo: packages = native,aur,flatpak
    ONLY="${ONLY//packages/native,aur,flatpak}"
    local key valid=",links,overrides,host,dotagents,native,aur,flatpak,tools,system,nvim,voxtype,agent,"
    local IFS=,
    for key in $ONLY; do
        [[ -z $key ]] && continue
        if [[ $valid != *",$key,"* ]]; then
            fail "categoría desconocida en --only: $key" \
                "Válidas: links, overrides, host, dotagents, native, aur, flatpak, tools, system, nvim, voxtype, agent (o packages)"
            return 1
        fi
    done
    return 0
}

main() {
    printf '%s╭──────────────────────────────────────────────╮%s\n' "$C_BLUE" "$C_RESET"
    printf '%s│  dotfiles overlay para ML4W                   │%s\n' "$C_BLUE" "$C_RESET"
    printf '%s╰──────────────────────────────────────────────╯%s\n' "$C_BLUE" "$C_RESET"

    preflight
    validate_only

    should_run links && do_links
    should_run overrides && do_overrides
    should_run host && do_host
    should_run dotagents && do_dotagents
    should_run native && do_native
    should_run aur && do_aur
    should_run flatpak && do_flatpak
    should_run tools && do_tools
    should_run system && do_system
    should_run voxtype && do_voxtype
    should_run agent && do_agent
    should_run nvim && do_nvim

    summary
}

main "$@"

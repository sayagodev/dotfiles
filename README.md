# dotfiles — overlay sobre ML4W

Configuración personal encima de [ML4W](https://github.com/mylinuxforwork/dotfiles).
No es un fork: ML4W sigue siendo ML4W y este repo solo añade lo tuyo,
de forma idempotente y sobreviviendo a sus actualizaciones.

## Instalación interactiva (recomendada)

```bash
./setup.sh
```

Arranca una TUI (Go + [bubbletea/bubbles](https://github.com/charmbracelet/bubbles))
donde marcas qué aplicar en esta pasada: config, overrides, host, reglas de
agentes, paquetes oficiales, AUR, flatpak, voxtype, OpenCode remoto,
herramientas, servicios y Neovim. Tiene toggle de
**dry-run**, selección recomendada y al aplicar ejecuta
`install.sh --only <selección>`: la TUI no reimplementa nada.

Teclas: `espacio` marca · `p` paquetes · `h` perfil de máquina · `a` todo ·
`n` nada · `r` recomendado · `d` dry-run · `enter` aplica · `?` ayuda.

- **`h` perfil de máquina**: al arrancar se detecta solo por hardware:
  laptop si hay batería, tapa o chasis de portátil; escritorio si no. El
  perfil elegido se guarda en `~/.config/dotfiles/host`, pero si es de la
  otra clase de máquina se ignora: una laptop no arranca como `dev` aunque
  el hostname sea el mismo. `h` permite cambiarlo para esa pasada.
- **Seguridad de monitores**: antes de copiar `monitors.lua` se comprueba
  que sus salidas (`eDP-1`, `HDMI-A-1`…) estén conectadas. Si no coincide
  ninguna, se omite para no dejar la pantalla rota. Para forzarlo:
  `DOTFILES_FORCE_HOST=1 ./install.sh --only host`.
- **`p` paquetes**: `gum filter` con todos los paquetes. `tab` marca,
  `enter` confirma. Sustituye las listas completas y activa solo las
  categorías con paquetes elegidos. Para instalar únicamente `blesh-git`:
  `p` → `blesh` → `tab` → `enter` → aplicar.

La primera vez:

1. Detecta Go. Si no está, descarga la **última estable** desde `go.dev`,
   verifica su sha256 y la extrae en `~/.local/share/dotfiles/go` (sin sudo).
2. Compila `tui/` en `~/.local/share/dotfiles/bin/dotfiles-tui`. Sin `gum`
   verás puntos de progreso; la primera compilación puede tardar.
3. Usa [gum](https://github.com/charmbracelet/gum) para confirmaciones,
   spinners y el selector de paquetes si está disponible (ya viene en
   `packages/native.txt`).

Opciones:

```bash
./setup.sh --list       # estado por categoría, sin TUI ni TTY
./setup.sh --rebuild    # fuerza recompilar la TUI
./setup.sh --classic    # install.sh de siempre (acepta sus flags)
```

Sin terminal interactiva, `setup.sh` cae solo a `install.sh`. La compilación
necesita red la primera vez (Go + módulos); el binario queda cacheado.

## Instalación en una máquina nueva (modo clásico)

```bash
# 1. Arch base + tu kernel/drivers + yay
# 2. ML4W (su instalador oficial)
ml4w-dotfiles-installer

# 3. Este repo (público, no necesita token para clonar)
git clone https://github.com/sayagodev/dotfiles.git ~/dotfiles
cd ~/dotfiles
./scripts/check.sh          # valida sintaxis antes de tocar nada
./install.sh --dry-run      # mira qué va a hacer
./install.sh                # enlaces + overrides + host
./install.sh --packages     # paquetes oficiales, AUR y flatpak
./install.sh --tools        # oh-my-posh y nvm
./install.sh --system       # servicios, grupos y unidades de usuario
./install.sh --nvim         # clona git@github.com:sayagodev/nvim.git
./install.sh --voxtype      # dictado opcional: paquete, modelo y servicio
# o todo de una: ./install.sh --all
```

`dotfiles` es público. El repo `~/.agents` es privado: antes de ejecutar
`./setup.sh` en una máquina nueva, configura una clave SSH para GitHub o
ejecuta `gh auth login`. La categoría `dotagents` clona ese repo y enlaza
`AGENTS.md`; sin esa autenticación, el resto se instala pero `dotagents`
avisa y se omite.

Neovim vive en su propio repo (no se duplica aquí). Si el clone por SSH
falla: `NVIM_REPO=https://github.com/sayagodev/nvim.git ./install.sh --nvim`.

Después: cierra sesión (o `SUPER + SHIFT + R` para Hyprland y abre un
shell nuevo).

`install.sh` es idempotente y **no aborta al primer error**: cada acción
sale en verde/rojo con una pista, y al final hay un resumen. El log queda en
`~/.local/state/dotfiles/install.log`.

Si la selección incluye paquetes, AUR, flatpak, servicios o voxtype, `sudo`
pide la contraseña **al principio** y la mantiene viva mientras dura la
instalación. La salida de pacman/yay/flatpak se muestra en pantalla y se
guarda en el log.

## Voxtype (dictado por voz, opcional)

[Voxtype](https://voxtype.io) convierte voz en texto y lo escribe en la app
activa. Es opcional: la TUI lo muestra como categoría propia y no se instala
salvo que lo marques.

```bash
./install.sh --only voxtype     # paquete, dependencias, modelo y servicio
```

La categoría hace:

1. Enlaza `hosts/<perfil>/voxtype/config.toml` a
   `~/.config/voxtype/config.toml` (con backup del original).
2. Instala `voxtype-bin` desde AUR si falta (con `yay` o `paru`). Se usa el
   paquete de binarios precompilados: el paquete `voxtype` compila desde
   fuente y su `cargo test` falla por el aviso de `bind` del bashrc.
3. Instala `wtype`, `wl-clipboard` y `playerctl` si faltan.
4. Descarga el modelo del motor activo: `[gguf] model` (Qwen3-ASR) en
   laptop y `[whisper] model` (`medium`) en dev.
5. Detecta la GPU, instala el driver Vulkan si falta (`vulkan-intel` o
   `vulkan-radeon`) y ejecuta `sudo voxtype setup gpu --enable`.
6. Habilita y reinicia `voxtype.service`.

`voxtype` no está en `packages/aur.txt` ni `voxtype.service` en
`system/user-units.txt`: esta categoría es la única que los toca, así que
quien no quiera dictado no lo recibe con `--aur` ni con `--system`.

### Cambiar la tecla

La tecla de dictado está en `overlay/.config/hypr/custom.lua`:

```lua
local voxtypeKey = "KP_Enter"
```

Cámbiala por `F9`, `SUPER + F9`, `ALT + grave`, etc., y recarga Hyprland
(`SUPER + SHIFT + R`). En una laptop sin teclado numérico, `KP_Enter` no
existe: usa por ejemplo `SUPER + F9`.

El bloque `[hotkey]` de `config.toml` es el hotkey evdev propio de voxtype
y está desactivado porque se usa el binding del compositor. Si lo activas,
pon ahí la tecla (`key = "SCROLLLOCK"`, `enabled = true`).

### Modelo por máquina

Cada perfil tiene su propio `hosts/<perfil>/voxtype/config.toml`; el modelo
activo es `engine` y la línea `model` de esa sección (`[gguf]` o `[whisper]`):

| Perfil | Modelo | Por qué |
| --- | --- | --- |
| `dev` (escritorio, GPU) | `medium` | Más precisión con Vulkan |
| `laptop` (iGPU) | Qwen3-ASR 0.6B (GGUF) | Multilingüe en/es, code-switching, 812 MB, Vulkan |

Para una laptop sin GPU dedicada:

- **Qwen3-ASR 0.6B** (812 MB, GGUF + Vulkan) es el default de la laptop:
  entiende español e inglés y mezcla ambos en la misma frase, con
  puntuación y acentos. No inventa texto cuando hay silencio.
- **`small`** de Whisper (466 MB) queda como fallback en `[whisper]` por si
  Qwen falla o se quiere comparar.
- **`base`** (142 MB) o **`tiny`** (75 MB) de Whisper si hace falta aún menos
  peso.
- **`medium`** (1.5 GB, ~5 GB de VRAM) no es para iGPU;
  **`large-v3-turbo`** solo con GPU dedicada.
- **Parakeet** (`parakeet-tdt-0.6b-v3-int8`, 670 MB) es más rápido y trae
  puntuación, pero es solo inglés; no sirve para mezclar español e inglés.
  Requiere el binario ONNX.

Comprueba qué está usando:

```bash
voxtype info accel        # GPU/CPU y backend
voxtype setup check       # dependencias, modelo, grupo input
systemctl --user status voxtype
```

Si el portátil no tiene Vulkan o falla, fuerza CPU:

```bash
voxtype setup gpu --status
voxtype setup gpu --disable
```

Cambiar el modelo:

```bash
# Edita el config del perfil (o usa voxtype config set, que escribe
# a través del symlink al repo) y aplica:
vi ~/dotfiles/hosts/laptop/voxtype/config.toml   # model = "small"
./install.sh --only voxtype
```

`voxtype setup check` y el CLI leen el mismo config que el servicio, así que
no hay que llevar el modelo en dos sitios.

### Atajos de reunión

`custom.lua` ya define:

- `SUPER + CTRL + M` — empezar transcripción de reunión
- `SUPER + ALT + M` — pausar
- `SUPER + SHIFT + ALT + M` — reanudar
- `SUPER + SHIFT + CTRL + M` — parar

Documentación oficial: [modelos](https://voxtype.io/docs/MODEL_SELECTION_GUIDE),
[configuración](https://voxtype.io/docs/CONFIGURATION) y
[Parakeet](https://voxtype.io/docs/PARAKEET).

## OpenCode remoto (Telegram + Hyprland, opcional)

Controla OpenCode desde Telegram y deja que use tu escritorio Hyprland,
el navegador y tmux. Es una categoría opcional: no se instala con
`./install.sh` sin flags.

```bash
./install.sh --only agent --dry-run
./install.sh --only agent
```

Qué instala:

- `hypr-agent` y `hypr-agent-mcp` en `~/.local/bin`, compilados desde
  `overlay/.local/share/opencode-remote/`.
- `wayland-mcp` con un MCP persistente de 14 herramientas para click,
  teclado, capturas y árbol de accesibilidad AT-SPI.
- El envoltorio `playwright-mcp-profile` en `~/.local/bin`, que elige un
  perfil persistente por proyecto.
- `@playwright/mcp` global y el bot `@grinev/opencode-telegram-bot`.
- El comando local `/bypass` del bot y el modo `minimal` por defecto.
- OpenCode si falta, con su servicio arrancado al final.
- `apps.json` con el acceso directo a Slack DataMatic si no existe.
- Los servidores MCP `hypr`, `wayland` y `playwright` en
  `~/.config/opencode/opencode.json`, con backup previo.
- `~/.config/systemd/user/opencode-telegram.service`, habilitado en
  `graphical-session.target`.
- El autostart en `overlay/.config/hypr/custom.lua` para arrancar
  `opencode service start` y el bot con la sesión.

El token del bot no se versiona. Si ejecutas `./install.sh --only agent`
desde una terminal, el instalador te pedirá el token y tu user ID y dejará
el bot configurado. Si lo ejecutas desde la TUI o sin TTY, instala todo pero
tendrás que configurar el token aparte:

1. En Telegram, `@BotFather` → `/newbot` → copia el token.
2. En Telegram, `@userinfobot` → copia tu ID numérico.
3. Ejecuta:

```bash
~/.local/share/opencode-remote/scripts/configure-telegram.sh
systemctl --user start opencode-telegram
```

El script escribe `~/.config/opencode-telegram-bot/.env` con permisos `0600`
y lee la contraseña del servicio de OpenCode. No pegues el token en el repo.

**Un bot/token por máquina.** Telegram solo permite un consumidor por token.
Si usas el mismo bot en el escritorio y la laptop, el segundo recibe
`409 Conflict` y ambos entran en un bucle de reinicios con mensajes
“Bot iniciado”. Crea un bot distinto para la laptop (`@tu_bot_laptop`) y
configura ese token solo en la laptop.

Comandos útiles:

```bash
hypr-agent doctor
hypr-agent windows
hypr-agent focus "class:firefox"
hypr-agent screenshot ./escritorio.png
systemctl --user status opencode-telegram
journalctl --user -u opencode-telegram -f
```

Seguridad:

- El bot solo responde a `TELEGRAM_ALLOWED_USER_ID`.
- `open_app`, `close_window` y `move_window` piden aprobación en Telegram.
- Playwright usa un perfil aislado y bloquea `browser_evaluate`,
  `browser_run_code_unsafe`, subida de archivos y herramientas de red.
- OpenCode escucha en `127.0.0.1`; no se abre ningún puerto.

Rendimiento:

- El bot viene en modo `minimal`: no muestra pensamientos, tool calls ni
  footer; solo la respuesta útil.
- Playwright usa un perfil persistente por proyecto
  (`playwright-mcp-profile`) y cierra el navegador tras 5 minutos sin uso.
- La interacción web usa el árbol de accesibilidad y referencias, no
  clics por píxeles; los screenshots se reservan para la prueba final.
- El MCP de Wayland es persistente y expone 14 herramientas, incluidas
  `a11y_enable`, `a11y_tree`, `a11y_find` y `a11y_act`, en vez de lanzar
  el CLI en cada clic. Para escribir en un campo: `SetFocus` con
  `a11y_act` y luego `wayland_type_text`.
- Para apps nativas, el agente usa el árbol AT-SPI antes de capturas. Si
  `screenshot` da timeout de screencopy, usa `hypr_screenshot` o el árbol;
  no reintenta capturas en bucle. Para webs complejas, Playwright es la vía
  principal: el escaneo global de AT-SPI se corta a 500 nodos/5 s.
- Si `a11y_find` devuelve 0 con `scanned_nodes=500` y hay navegadores
  abiertos, usa `a11y_tree` con `max_nodes` 1000-2000 y busca el nodo en el
  árbol; `a11y_find` no pasa de 500.
- Para menos razonamiento en DeepSeek, cambia la variante a `low` con
  `/models` en Telegram.
- `/bypass` alterna las aprobaciones de Hyprland; por defecto quedan en
  `allow`. Envía `/reload` después de cambiarlo.

La lista de aplicaciones permitidas vive en
`~/.config/opencode-remote/apps.json`. Si no existe, se usan los valores por
defecto. Para añadir una app, copia una entrada de `apps.json` del proyecto
y reinicia OpenCode.

### Perfiles de Playwright

El wrapper `playwright-mcp-profile` elige el perfil así:

1. `OPENCODE_PLAYWRIGHT_PROFILE` si está definido.
2. La primera línea de `.playwright-profile` en el proyecto o un padre.
3. El nombre del directorio del proyecto.

Los perfiles viven en
`~/.local/share/opencode-remote/playwright-profiles/<perfil>` con permisos
`0700`. Usa `personal` para navegación general y un nombre por proyecto
(`datamatic`, `hipocampus`…) para conservar logins distintos de Vercel,
GitHub o Slack.

Para el primer login con navegador visible:

```bash
PLAYWRIGHT_HEADED=1 playwright-mcp-profile
```

O con el CLI, apuntando al mismo perfil:

```bash
playwright-cli open --persistent \
  --profile ~/.local/share/opencode-remote/playwright-profiles/personal \
  https://vercel.com
```

Chromium lleva `--force-renderer-accessibility` en
`overlay/.config/chromium-flags.conf` para que el árbol AT-SPI exponga la
página. Para webs complejas como YouTube o Slack, Playwright sigue siendo
más rápido y acotado: el árbol global de AT-SPI se corta a 500 nodos/5 s.

El código de desarrollo vive en `~/workspace/opencode-remote/`; la copia que
instala dotfiles está en `overlay/.local/share/opencode-remote/`.

## RustDesk (Wayland, opcional)

RustDesk normal no permite acceso desatendido en Wayland. La instalación
usa el paquete AUR `rustdesk-unattended-wayland` (nightly con captura por
PipeWire y `libdrmtap`), ya incluido en `packages/aur.txt`, y habilita
`rustdesk.service`, ya incluido en `system/services.txt`.

```bash
./install.sh --only aur,system   # paquete + servicio al arranque
```

Notas de funcionamiento:

- El servicio corre como root y captura la pantalla por PipeWire/portal.
  La primera conexión pide permiso; concédelo una vez.
- Si el compositor sigue pidiendo permiso, ejecuta `rustdesk --service`
  dentro de la sesión y vuelve a probar.
- Para acceso desatendido, define una contraseña permanente en RustDesk
  (Ajustes → Seguridad). La opción
  `verification-method = 'use-permanent-password'` vive en
  `~/.config/rustdesk/RustDesk2.toml`.

### Configuración y secretos

`~/.config/rustdesk/` (`RustDesk.toml`, `RustDesk2.toml`,
`RustDesk_local.toml`, `RustDesk_group` y `peers/`) contiene el ID, la
clave privada, el hash de la contraseña y el token de acceso. **No se
versiona**: el repo es público y con esos datos se puede acceder al equipo.
Si quieres conservar el ID y los dispositivos de confianza al reinstalar,
guarda una copia privada (gestor de contraseñas o disco cifrado), nunca en
`~/dotfiles`.

## Modelo de capas

```
Arch + paquetes        -> packages/ + system/ + bootstrap/
ML4W                   -> lo instala su instalador (no se versiona)
~/dotfiles (este repo) -> overlay/ + overrides/ + hosts/
```

Regla al añadir algo nuevo:

1. **¿ML4W tiene hook?** Úsalo (`custom.lua`, `~/.config/bashrc/custom/`,
   `~/.config/bashrc-custom`, `~/.bashrc_custom`). Va en `overlay/` como
   symlink.
2. **¿Es configuración tuya completa?** Symlink en `overlay/` (tmux,
   fcitx5, kanata…).
3. **¿Es un fichero de ML4W sin hook?** Copia en `overrides/` + blacklist.
   Es el último recurso: cada override hay que revisarlo cuando ML4W cambia.

El override de `StatusbarApp/PowerProfileModule.qml` espera a que
`power-profiles-daemon` esté activo antes de tocar el servicio `PowerProfiles`
de Quickshell. Si el daemon arranca tarde (por ejemplo, por un
`wait-online` que agota su timeout), Quickshell lo marcaría como no
disponible y el selector de energía quedaría roto hasta reiniciar sesión.

## Qué hace exactamente `install.sh`

### Sin flags (siempre)

1. Detecta el árbol de ML4W (por `active.json`; si falla, siguiendo el
   symlink `~/.config/hypr`) y se detiene con un mensaje claro si no existe.
2. Crea **20 symlinks** desde `$HOME` al repo:
   `.bash_profile`, `.bashrc_custom`, `.blerc`, `.config/bashrc-custom`,
   `.config/bashrc/custom/00-init`, `.config/hypr/custom.lua`,
   `.config/hypr/scripts/skills-menu.sh`,
   `.config/ml4w/scripts/ml4w-toggle-no-suspend`,
   `.config/ml4w/wallpapers/shobun.jpg`, `.config/tmux`, `.config/lf`,
   `.config/fcitx5`, `.config/kanata`,
   `.config/environment.d/10-fcitx.conf`,
   `.config/autostart/gpu-screen-recorder-ui.desktop`,
   `.config/systemd/user/wayscriber.service` y los flags de Chromium/Edge/VS Code
   (`.config/chromium-flags.conf`, `.config/edge-flags.conf`,
   `.config/code-flags.conf`, `.config/electron-flags.conf`).
3. Copia **18 overrides** a `~/.config` (ficheros de ML4W que no tienen hook):
   `hypridle.conf`, keybindings, decorations, window, zen.toml, kitty.conf,
   `SidebarWindow.qml`, `PowerProfileModule.qml`, `mimeapps.list` y las
   preferencias de escritorio (`launcher`, `statusbar`, `wallpaper-app`,
   `browser.sh`, `filemanager`, `terminal.sh`, `editor.sh`, `dock-disabled`,
   `waybar-disabled`).
4. Copia `hosts/<hostname>/hypr/monitors.lua` si existe el perfil.
5. Clona o actualiza `~/.agents` y enlaza `~/.config/opencode/AGENTS.md`.
6. Añade las rutas necesarias al `blacklist` del instalador de ML4W y
   habilita `wayscriber.service` con un symlink en
   `graphical-session.target.wants` (sin necesitar sesión activa).

### Con flags

- `--packages`: `pacman -S --needed` con los 199 explícitos, los 4 de
  hardware del host, los 39 de AUR (con `yay` o `paru`) y 6 apps flatpak.
- `--tools`: `bootstrap/tools.sh` → oh-my-posh **29.36.0** en
  `~/.local/bin` y nvm **v0.40.4** en `~/.nvm`; avisa (sin fallar) de
  bun, pnpm, rustup, opencode, claude, codex, lf y hunk.
- `--system`: habilita los 18 servicios de `system/services.txt` (incluido
  `power-profiles-daemon`, que Quickshell necesita en marcha al iniciar la
  sesión), añade los 6 grupos de `system/groups.txt` y las 2 unidades de usuario.
- `--nvim`: clona `git@github.com:sayagodev/nvim.git` si no existe.
- `--voxtype`: dictado opcional. Instala `voxtype` desde AUR, sus
  dependencias, el modelo de `hosts/<perfil>/voxtype/config.toml` y
  habilita el servicio. Ver la sección de Voxtype.
- `--agent`: OpenCode remoto. Instala OpenCode si falta, el CLI y MCP de
  Hyprland, `wayland-mcp`, Playwright MCP con perfiles persistentes, el bot
  de Telegram, `/bypass`, el modo `minimal` y su servicio de usuario. Si hay
  TTY, pide el token del bot. Ver la sección de OpenCode remoto.
- `--only links,overrides,host,…`: ejecuta solo esas categorías. Es lo que
  usa la TUI. Válidas: `links`, `overrides`, `host`, `dotagents`, `native`,
  `aur`, `flatpak`, `tools`, `system`, `nvim`, `voxtype`, `agent` (y el
  alias `packages`).
- `--native-pkgs "firefox kitty"`, `--aur-pkgs "blesh-git"`,
  `--flatpak-apps "org.telegram.desktop"`: instala exactamente esos
  paquetes en vez de la lista completa. Con selección manual no se añaden
  los paquetes de hardware del host.
- `--all`: todo lo anterior, incluidos Voxtype y OpenCode remoto. `--dry-run`
  no escribe nada.

### Copias de seguridad

- Solo se respalda **lo que el instalador va a reemplazar y ya existe**.
- Destino: `~/.dotfiles-backup/<fecha>-<pid>/<ruta original>`.
- Se usa `cp -a`: conserva permisos, symlinks y directorios completos.
- Los symlinks existentes no se respaldan (se sustituyen).
- Si el backup falla, esa acción se cancela y se marca en rojo; nunca se
  borra nada sin copia previa.
- No se respalda el árbol completo de ML4W ni la base de datos de pacman.

## Estructura

```
setup.sh                    arranque interactivo: Go + build + TUI
install.sh                  motor idempotente con colores y resumen
tui/                        TUI en Go (bubbletea + bubbles + lipgloss)
lib/manifest.sh             fuente única de las rutas que se gestionan
overlay/                    espejo de $HOME; se enlaza con symlinks
  .bash_profile             source de .bashrc + bun
  .bashrc_custom            carga bashrc-custom + ble-attach final
  .blerc                    config de ble.sh (vi mode, autocompletado, ruler)
  .config/bashrc-custom     aliases, funciones, exports y Ctrl+O
  .config/bashrc/custom/    override del hook de ML4W (ble.sh temprano)
  .config/hypr/custom.lua   binds, input (US intl), fcitx, autostart
  .config/hypr/scripts/     skills-menu.sh
  .config/ml4w/scripts/     ml4w-toggle-no-suspend
  .config/ml4w/wallpapers/  shobun.jpg (único wallpaper versionado)
  .config/tmux/             tmux.conf + menu
  .config/lf/               lfrc + previewer/cleaner para kitty
  .config/fcitx5/           chino (pinyin) + perfil
  .config/kanata/           remapeo de teclado
  .config/environment.d/    XMODIFIERS / SDL_IM_MODULE para systemd
  .config/systemd/user/     wayscriber.service
  .config/opencode-remote/  apps.json con accesos directos (categoría agent)
  .local/share/opencode-remote/  CLI + MCP de Hyprland (categoría agent)
overrides/                  ficheros de ML4W que no tienen hook
  .upstream/                copia del upstream de la versión base
  BASE_VERSION              versión de ML4W sobre la que se tomaron
hosts/<perfil>/             monitores, paquetes y config de voxtype
packages/                   native / aur / flatpak (generados)
system/                     servicios, grupos, unidades de usuario
  opencode-telegram.service.in  plantilla del bot (categoría agent)
scripts/
  check.sh                  bash -n, luac, jq, shellcheck, gofmt, go vet
  check-drift.sh            ¿cambió upstream lo que overrideo?
  status.sh                 estado por categoría (lo usa la TUI)
  snapshot.sh               regenera listas y detecta overrides tocados
bootstrap/tools.sh          oh-my-posh, nvm y avisos de binarios
```

`system/` guarda lo que no es un dotfile: servicios de systemd, grupos del
usuario y unidades de usuario. Se aplican con `--system`.

## Qué NO se versiona (a propósito)

- `.config/ml4w/settings/` — estado runtime (tema, dock, statusbar). El
  instalador de ML4W ya lo preserva en sus updates.
- Colores de matugen, GTK/kitty/swaync generados por el tema y wallpapers
  salvo `shobun.jpg`.
- Historiales, cachés, `.nvm`, `~/.local/bin`, `~/.config/gh`, claves SSH.
- `~/.config/rustdesk/`: ID, clave privada, contraseña y token de acceso.
- `~/.config/opencode-telegram-bot/.env`: token del bot y contraseña del
  servicio de OpenCode. Se genera con la categoría `agent` y permisos
  `0600`.
- Modelos de voxtype (`~/.local/share/voxtype/models`): pesan cientos de
  MB y se descargan con `./install.sh --only voxtype`.
- Binarios grandes (`oh-my-posh`, `ocx`). Se reinstalan con
  `bootstrap/tools.sh` o su instalador.

## Revisión: qué falta o queda fuera (a propósito)

Detectado al contrastar con el sistema real, pendiente de decisión:

- **Wallpapers**: solo se versiona `shobun.jpg` (3.2 MB), en
  `overlay/.config/ml4w/wallpapers/`. Los `FM-01..05` quedan fuera. Tras
  instalar, shobun aparece en el selector de ML4W; hay que elegirlo una vez
  (la elección activa vive en `~/.cache`, no es config).
- **`~/.gitconfig`**: identidad y credential helper de `gh`. Versionable,
  pero expone tu email en el repo.
- **`~/.config/opencode/opencode.json`** y `~/.agents/`. `~/.agents` ya es
  su propio repo git; la categoría `dotagents` lo clona/actualiza y enlaza
  `AGENTS.md`, pero no se versiona aquí. `cli.json` es 0600 (auth) y no
  debe versionarse. La categoría `agent` modifica `opencode.json` con
  `configure-opencode.sh`, que hace backup antes de añadir los MCP.
- **Apps referenciadas y no instaladas**: `pinta` (screenshot-editor) y los
  flatpaks `org.gnome.Calculator` y `com.tomjwatson.Emote`. Las settings
  apuntan a ellas, así que hoy fallarían: o se añaden a `packages/` o se
  cambia la preferencia.
- **`iwd.service` + `NetworkManager.service`** habilitados a la vez. Se
  suele usar uno; lo dejé tal cual porque así está el sistema.
- **LunarVim** (`~/.config/lvim` y `~/.local/bin/lvim` con rutas
  hardcodeadas): parece un resto; no incluido.
- **Tema EDM115 de oh-my-posh**: alternativo y comentado; no incluido.

Lo que `install.sh` **no** hace: crear usuarios, tocar `/etc`, instalar
bootloader o kernel, restaurar contraseñas/claves SSH/`gh auth`, regenerar
temas de ML4W/matugen, ni recargar servicios de sesión. Tampoco copia
`~/.config/ml4w/settings` completo: solo las 9 preferencias listadas.

## Uso diario

Edita siempre en `~/dotfiles`, no en `~/.config`. Los symlinks hacen el
resto. Para ver qué está enlazado:

```bash
./install.sh --dry-run
```

Si cambias algo con la app de ajustes de ML4W (borde, blur, monitor…),
tráelo al repo:

```bash
./scripts/snapshot.sh            # solo informa
./scripts/snapshot.sh --update   # copia a overrides/ y regenera listas
```

## Previews en lf (kitty)

`lf` usa el **protocolo gráfico nativo de kitty** (`kitten icat`), no
ueberzug ni un demonio aparte. La configuración vive en `overlay/.config/lf/`:

| Fichero | Función |
| --- | --- |
| `lfrc` | activa el panel, `preload` y define `previewer`/`cleaner` |
| `preview` | elige cómo pintar cada tipo de fichero |
| `cleaner` | retira de kitty la imagen anterior antes de repintar |

Qué se ve:

- **Imágenes** (`jpg`, `png`, `gif`, `webp`, `avif`…): la imagen escalada al
  panel, con transparencia y sin perderla al hacer scroll.
- **PDF**: primera página rasterizada con `pdftoppm`; si no se puede pintar,
  metadatos de `pdfinfo`.
- **Vídeo**: miniatura del 10 % de la duración con `ffmpeg`.
- **Audio**: portada incrustada si existe; si no, título/artista/álbum,
  duración y bitrate con `ffprobe`.
- **Texto y código**: `bat` con colores y números de línea; si no está,
  `pygmentize` y, como último recurso, `sed`.
- **Comprimidos** (`zip`, `tar`, `7z`, `rar`…): listado con `bsdtar`.
- **Fuentes**: familia, estilo y foundry con `fc-scan`.
- **Binarios**: cabecera con `readelf` o un hexdump corto.

Dependencias: `kitten` (paquete `kitty`), `poppler` (`pdftoppm`,
`pdfinfo`) y `ffmpeg`. `bat` es recomendable para el texto; sin él se usa
`pygmentize`. Todas están en `packages/native.txt`; para aplicarlas:

```bash
./install.sh --only links
sudo pacman -S --needed bat poppler ffmpeg
# o todo el listado: ./install.sh --only native
```

Las miniaturas de PDF/vídeo/SVG/portadas se cachean en
`~/.cache/lf/preview/` y se limpian solas a los 7 días. No se cachean las
imágenes originales: `kitten` las lee directamente.

En **tmux** funciona si `allow-passthrough` está activo (ya está en
`overlay/.config/tmux/tmux.conf`). Kitty recomienda usarlo sin multiplexor:
dentro de tmux el repintado puede dejar restos al cambiar de pane. Si pasa,
añade a `lfrc` el redibujado en cada selección:

```
cmd on-select &{{ exec lf -remote 'send redraw' }}
```

Comprobación rápida fuera de lf:

```bash
echo "$KITTY_WINDOW_ID"          # debe tener valor dentro de kitty
kitten icat ~/Pictures/foto.jpg  # debe pintar la imagen
```

Si `kitten icat` pinta pero lf no, revisa que `~/.config/lf` sea el symlink
al repo (`ls -l ~/.config/lf`) y que los scripts tengan permiso `+x`.

## Actualizar ML4W

```bash
# 1. actualiza con su instalador
# 2. reaplica el overlay
cd ~/dotfiles && ./install.sh
# 3. comprueba que los overrides siguen siendo válidos
./scripts/check-drift.sh
```

`check-drift.sh` compara `overrides/.upstream/` (upstream de la versión
base) con el último release. Si un fichero cambió, te dice cuál y te da el
`diff` para revisarlo. Si todo está bien, sube `overrides/BASE_VERSION` y
actualiza `.upstream/`.

## Notas y decisiones

- **Base real: ML4W 2.15.** `~/.config/ml4w/version.json` decía 2.12.3, pero
  el árbol instalado corresponde a 2.15 (comprobado por hashes). Por eso el
  drift se ancla a `overrides/BASE_VERSION`, no a `version.json`.
- **Perfil por máquina**: `scripts/detect-host.sh` mira chasis, batería y
  tapa para elegir `laptop` o `dev`; el hostname ya no decide. Un perfil
  guardado de la otra clase se ignora, y `DOTFILES_HOST=...` sigue siendo
  el override explícito. Dos equipos llamados `dev` pueden usar
  `hosts/dev` y `hosts/laptop` sin pisarse monitores ni paquetes de
  hardware.
- **Teclado US internacional** (`us` + `intl` + `lv3:lalt_switch`) vive en
  `custom.lua`, no en `input.lua`, para sobrevivir a los updates.
- **HDR automático desactivado** (`render:cm_auto_hdr = 0`): en DP-3 el
  cambio de infoframe HDR provoca `Flip event timeout` en `nvidia-drm`
  (pantalla negra y vídeo descolorido). El monitor anuncia HDR400, pero se
  usa SDR. Para probar HDR:
  `hyprctl eval 'hl.config({ render = { cm_auto_hdr = 1 } })'`.
- **ble.sh** se carga temprano desde `bashrc/custom/00-init` y se engancha
  al final en `.bashrc_custom`. Ese orden es obligatorio.
- **`bashrc-custom`** se carga desde `.bashrc_custom`, con guarda contra
  doble carga. ML4W nuevo dejó de sourcearlo en `20-customization`; así los
  alias, funciones y `Ctrl+O` no dependen de la versión de ML4W.
- **oh-my-posh** se inicializa una sola vez (en `20-customization` de
  ML4W). Antes se inicializaba dos veces.
- **`alias c`** pisa el `c='clear'` de ML4W a propósito (`unalias` explícito
  antes). Si prefieres `clear`, renómbralo a `oc`.
- **Fcitx**: `custom.lua` exporta `XMODIFIERS`/`SDL_IM_MODULE` y
  `environment.d` los replica para systemd. **No** se exporta
  `GTK_IM_MODULE`: SDDM entra con `bash --login`, así que ponerlo en
  `bashrc-custom` contamina todo el compositor y fcitx5 avisa al arrancar.
  GTK usa el frontend nativo Wayland. Chromium, Edge y Electron/VS Code
  llevan `--enable-wayland-ime` en sus flags (`*-flags.conf`).
- **No-suspend** son dos piezas: el script
  `ml4w-toggle-no-suspend` (inhibidor de systemd + marker) y el switch del
  sidebar (`SidebarWindow.qml`). Ambas van en el repo; el QML es override.

## Seguridad

Este repo no contiene tokens, claves ni historiales. Antes de hacerlo
público: `grep -riE 'token|secret|password|api[_-]?key' .` y revisa
`git status` la primera vez.

# opencode-remote / Ling

Control remoto de OpenCode sobre Hyprland. Une Telegram, OpenCode y el escritorio con cuatro piezas:

- `ling-ui-mcp`: router de automatización semántica. Usa DOM/Playwright para el navegador gestionado, AT-SPI para apps nativas nativas y Hyprland para ventanas/escritorios. Las capturas son el último recurso.
- `hypr-agent`: CLI determinista para ventanas, escritorios, aplicaciones y capturas.
- `hypr-agent-mcp`: MCP delgado sobre el CLI de Hyprland (se conserva por compatibilidad y para tareas de compositor).
- `playwright-mcp-profile`: MCP oficial de Playwright con perfil persistente por proyecto (se conserva para tareas web complejas).

El bot de Telegram es [grinev/opencode-telegram-bot](https://github.com/grinev/opencode-telegram-bot). OpenCode sigue siendo el agente que razona; este proyecto le da manos semánticas.

## Arquitectura

```text
Telegram
   │  (bot con allowlist)
   ▼
opencode-telegram.service
   │  HTTP local 127.0.0.1:49374
   ▼
OpenCode V2 (hereda Wayland)
   ├── ling-ui-mcp
   │     ├── UI Automation Router
   │     │     ├── web   → Playwright + DOM + ARIA (Chromium gestionado)
   │     │     ├── atspi → puente Python/gi.repository.Atspi (GTK/Qt/Firefox)
   │     │     ├── hypr  → hyprctl + socket2 de eventos
   │     │     └── visual→ grim + tesseract (fallback)
   │     └── caché de refs, generaciones, batches, métricas
   ├── hypr-agent-mcp   → ventanas, workspaces, apps, grim
   ├── playwright-mcp   → navegador oficial para tareas complejas
   └── wayland-mcp      → entrada física/AT-SPI de bajo nivel (fallback)
```

### Por qué existe el router

El MCP de Wayland existente escanea el escritorio completo y se corta a 500 nodos/5 s. En un escritorio con Firefox y varias apps, una búsqueda global por `Nombre` puede devolver 0 coincidencias aunque la ventana activa sí exponga el campo. El router apunta a la app y ventana correctas por PID/título, devuelve solo controles compactos y conserva referencias reutilizables.

## Requisitos

- Arch Linux con Hyprland 0.55 o superior (probado en 0.57.2 con configuración Lua).
- Node.js 22.14 o superior (probado con 25.6.1).
- `python3` con GObject Introspection y el typelib `Atspi` (`at-spi2-core`). No hace falta `pyatspi`.
- `wtype` para foco/teclado nativo de respaldo.
- `grim` para capturas, `tesseract` para OCR opcional y `magick` para redimensionar capturas.
- Chromium del sistema (`/usr/bin/chromium`) o `LING_CHROMIUM` apuntando a otro binario.
- `jq`, `kitty` y `tmux` para las pruebas existentes.
- OpenCode V2 con el servicio de fondo activo: `opencode service status`.

## Dependencias añadidas

- `playwright-core` ^1.65.2: única dependencia npm nueva. Reutiliza el Chromium del sistema (`/usr/bin/chromium`); no descarga navegadores.
- `gi.repository.Atspi` de `at-spi2-core`: ya instalado. No se añadió `pyatspi` ni un runtime extra.
- `wtype` para foco/teclado nativo, `grim` para capturas, `tesseract` para OCR y `magick` para redimensionar: ya estaban instalados. `tesseract`/`magick` son opcionales para el fallback.
- No se añadieron APIs externas, modelos adicionales ni servicios de pago.

## Compilar y probar

```bash
pnpm install
pnpm build

node test/ui-e2e.mjs          # 35 checks: nativo, web, pestañas, stale refs, OCR
node test/ui-stress.mjs       # 16 checks: caídas, recuperación, memoria y procesos
node test/ui-batch-only.mjs   # 12 tools, 4 ocultas, batch obligatorio
node test/real-browser.mjs firefox        # open_app + navigate + get_url reales
node test/real-browser.mjs google-chrome  # misma prueba en Chrome
node test/baseline.mjs        # medición contra el sistema anterior
node test/playwright-locators.mjs
bash test/e2e.sh              # suite histórica del CLI y MCPs existentes
```

`test/ui-e2e.mjs` levanta sus propios fixtures (GTK4 y servidor HTTP local). No usa cuentas externas ni datos personales. Las únicas capturas son el bloque explícito de fallback visual.

### Instalación automática desde dotfiles

El instalador `--only agent` instala las dependencias que falten con `pacman` (`jq`, `grim`, `wtype`, `tesseract`, `tesseract-data-eng`, `imagemagick`, `python`, `python-gobject`, `at-spi2-core`, `chromium`, `kitty`, `tmux`, etc.), compila, crea los envoltorios, configura OpenCode y ejecuta el E2E semántico de 35 checks. Si no hay Node/npm, también los instala.

```bash
cd ~/dotfiles
git pull --ff-only
./install.sh --only agent --dry-run
./install.sh --only agent
```

Variables útiles:

```bash
# En una máquina secundaria: instalar pero dejar el bot apagado y desactivado
AGENT_DISABLE_TELEGRAM=1 ./install.sh --only agent

# Instalar y dejar el bot habilitado pero sin arrancarlo
AGENT_SKIP_TELEGRAM=1 ./install.sh --only agent

# Omitir la prueba E2E (no recomendado si quieres validar la instalación)
AGENT_SKIP_E2E=1 ./install.sh --only agent
```

El E2E abre ventanas de prueba GTK/kitty durante unos segundos y las cierra. Si falla, el instalador deja el log en `~/.local/state/dotfiles/install.log` y muestra el comando exacto para repetirlo.

Los resultados medidos están en [`docs/measurements.json`](docs/measurements.json), [`docs/e2e-results.json`](docs/e2e-results.json), [`docs/app-coverage.json`](docs/app-coverage.json), [`docs/real-apps-e2e.json`](docs/real-apps-e2e.json), [`docs/agent-e2e.json`](docs/agent-e2e.json), [`docs/agent-batch-e2e.json`](docs/agent-batch-e2e.json), [`docs/real-prompt-ff.json`](docs/real-prompt-ff.json), [`docs/real-browser-firefox.json`](docs/real-browser-firefox.json) y [`docs/real-browser-google-chrome.json`](docs/real-browser-google-chrome.json). El análisis está en [`docs/audit.md`](docs/audit.md), [`docs/architecture.md`](docs/architecture.md) y [`docs/results.md`](docs/results.md).

## Herramientas del router (`ui`)

| Herramienta | Uso |
|---|---|
| `inspect_ui` | Inspección semántica compacta; elige web o AT-SPI automáticamente. En navegadores usa `scope:"auto"` (solo pestaña visible) |
| `find_ui_element` | Busca por nombre, rol, texto, etiqueta o valor |
| `get_element_state` | Estado/valor/texto/acciones de una referencia |
| `get_active_window` | Ventana activa y ruta recomendada |
| `get_ui_changes` | Eventos de Hyprland y navegador; `wait_ms` sin polling |
| `open_app` | Abre una app permitida y, si es navegador, una URL http/https |
| `get_url` | URL completa de la pestaña activa (AT-SPI + portapapeles) |
| `click_ui_element` | Acción accesible del elemento (solo modo completo) |
| `type_into_element` | Escribe y verifica en campos de texto (solo modo completo) |
| `select_ui_element` | Selecciona opción por etiqueta o índice (solo modo completo) |
| `scroll_ui_element` | Scroll web o nativo por teclado (solo modo completo) |
| `execute_ui_actions` | Secuencia completa en una llamada: open_app, navigate, find, click, type, press, get_url, assert... |
| `navigate_web` | Abre una URL en el Chromium gestionado |
| `capture_screenshot` | Captura explícita (último recurso) |
| `inspect_visual_region` | Región + OCR local (último recurso) |
| `ui_doctor` | Diagnóstico, métricas y memoria |

Cada elemento devuelve `ref`, `role`, `name`, `value`, estados relevantes y texto acotado; el contexto de app/ventana va una sola vez en la cabecera, no repetido por elemento. Las referencias nativas incluyen la sesión del puente AT-SPI (`a<sid>:eN`); las web incluyen pestaña y snapshot (`w:<tab>:<nonce>:N`). Una referencia obsoleta devuelve `stale_ref` y nunca se reutiliza contra otra ventana.

### Enrutado

1. `target:"browser"` o el Chromium gestionado → DOM + Playwright.
2. Ventana nativa → AT-SPI dirigido por PID y título.
3. Ventana/escritorio → Hyprland (IPC + eventos socket2).
4. Si el árbol no existe o no alcanza → `route:"visual"`; el agente decide si captura.

`preferred target` recuerda si la última operación fue web o nativa, de modo que un `execute_ui_actions` posterior a `navigate_web` sigue en el navegador sin repetir `target`.

El servidor que usa OpenCode arranca con `LING_UI_BATCH_ONLY=1`: las herramientas de acción suelta (`click_ui_element`, `type_into_element`, `select_ui_element`, `scroll_ui_element`) no se registran. Toda acción va por `execute_ui_actions`, incluso si es un solo paso. Esto evita que el agente encadene llamadas sueltas y garantiza el batch. Para depurar manualmente puedes ejecutar `LING_UI_BATCH_ONLY=0 node dist/ui-mcp.js`.

### Flujo web optimizado

Para Firefox/Chrome nativo, `execute_ui_actions` acepta:

```json
[
  { "op": "open_app", "app": "firefox", "url": "https://example.org" },
  { "op": "navigate", "url": "https://example.org", "new_tab": true },
  { "op": "find", "role": "link", "text": "Example", "use_first": true },
  { "op": "click" },
  { "op": "get_url" },
  { "op": "press", "key": "ctrl+w" }
]
```

- `navigate` detecta el navegador nativo y espera el cambio de título (máximo 2.5 s). No requiere `wayland_key` ni `sleep`.
- `press` acepta acordes (`ctrl+t`, `ctrl+l`, `ctrl+w`, `alt+Left`).
- `get_url` lee la barra de direcciones y usa el portapapeles si Firefox/Chrome la muestran recortada; restaura el portapapeles de texto.
- `inspect_ui` en navegadores devuelve solo el `document web` visible: sin menús, bookmarks ni pestañas de fondo.
- Para YouTube: `yt-dlp --flat-playlist --print "%(id)s" "ytsearch1:QUERY"` + `navigate` a `https://www.youtube.com/watch?v=ID` evita conducir el buscador por UI.

### Caché, eventos e invalidación

- Inspecciones repetidas dentro de 1.5 s devuelven `cached:true` (medido: 39/40 aciertos en estrés).
- `get_ui_changes` consume eventos de Hyprland (foco, ventanas, workspaces, títulos) y del navegador (navegación, carga, pestañas, cierre).
- Navegar, cambiar de pestaña, cerrar una ventana o matar el puente invalida la caché.
- Las referencias nativas se validan contra la ventana viva antes de actuar; si la app/ventana desapareció, fallan como `stale_ref`.
- El puente Python y Chromium se reinician solos tras una caída; los tests de estrés lo comprueban.

### Seguridad

- `open_app` sigue usando una lista permitida; no hay comandos shell libres.
- El navegador gestionado solo acepta `http`, `https` y `about:blank`; no usa el perfil personal.
- Acciones sensibles (borrar, eliminar, enviar, comprar, pagar, publicar, cerrar, transferir) requieren `confirm:true`; por defecto se rechazan con `confirmation_required`.
- Los MCP de Playwright siguen bloqueando `browser_evaluate`, `browser_run_code_unsafe`, subida de archivos y red.
- El token de Telegram vive en un archivo `0600` y no se versiona.

## CLI de Hyprland

```bash
hypr-agent doctor
hypr-agent windows --json
hypr-agent active
hypr-agent focus "class:firefox"
hypr-agent close "title:YouTube"
hypr-agent workspace next
hypr-agent move 3 "class:kitty" --follow
hypr-agent open firefox
hypr-agent screenshot ./desktop.png
```

Los selectores aceptan `class:`, `title:`, `address:` o texto libre. Un texto libre debe coincidir con una sola ventana.

## Configuración de OpenCode

El servidor `ui` se registra así (ya está en `opencode.json` del proyecto y en la configuración global):

```json
{
  "mcp": {
    "servers": {
      "ui": {
        "type": "local",
        "command": ["ling-ui-mcp"],
        "protocol": "legacy",
        "codemode": false,
        "environment": { "LING_UI_BATCH_ONLY": "1" }
      }
    }
  }
}
```

Para reinstalar la configuración con respaldos:

```bash
bash scripts/configure-opencode.sh
```

El script añade/actualiza `hypr`, `ui`, `playwright` y `wayland` sin borrar el resto. Reinicia OpenCode o el servicio para que el agente cargue el servidor nuevo:

```bash
opencode service restart        # si tu instalación usa este comando
# o
systemctl --user restart opencode-telegram.service
```

Verifica que el bot ve el servidor con `/mcp` en Telegram.

## Uso desde OpenCode

La secuencia que debe seguir el agente está en [`AGENTS.md`](AGENTS.md):

1. `get_active_window` / `inspect_ui`.
2. `find_ui_element`.
3. acción (`click/type/select/scroll`) o un batch.
4. verificación semántica (`get_element_state` / `assert_*`).
5. captura solo si `route:"visual"` o el usuario la pide.

Si hay 2 o más acciones, los pasos 2–4 se ejecutan dentro de **un único `execute_ui_actions`**. No encadenes `find/click/type` sueltos.

Ejemplo nativo (una sola llamada de batch):

```json
{
  "actions": [
    { "op": "find", "name": "Nombre", "role": "textbox" },
    { "op": "type", "text": "Ling Test" },
    { "op": "find", "name": "Acepto los terminos", "role": "checkbox" },
    { "op": "check" },
    { "op": "find", "name": "Pais", "role": "combobox" },
    { "op": "select", "option": "Mexico" },
    { "op": "find", "name": "Continuar", "role": "button" },
    { "op": "click" },
    { "op": "wait_for_text", "text": "OK Ling Test Mexico", "timeout_ms": 2000 }
  ]
}
```

Ejemplo web:

```json
{ "op": "navigate", "url": "http://127.0.0.1:PUERTO/index.html" }
```

seguido de un batch con `target:"browser"` o de `navigate_web` + `inspect_ui target:"browser"`.

## Perfiles de navegador

El router usa su propio perfil persistente en `~/.local/share/opencode-remote/ling-browser` (permisos `0700`). No comparte perfil con `playwright-mcp-profile`, para que dos servidores no peleen por el mismo lock. El MCP Playwright mantiene su wrapper por proyecto:

1. `OPENCODE_PLAYWRIGHT_PROFILE`.
2. Primera línea de `.playwright-profile` en el proyecto o un padre.
3. Nombre del directorio del proyecto.

Para el primer login con navegador visible:

```bash
PLAYWRIGHT_HEADED=1 playwright-mcp-profile
# o el router:
LING_BROWSER_HEADED=1 node dist/ui-mcp.js
```

## Telegram

```bash
bash scripts/configure-telegram.sh
systemctl --user enable --now opencode-telegram.service
```

En Telegram, `/status` muestra el proyecto y el modelo; `/projects` cambia de proyecto; `/mcp` revisa los servidores; `/models` cambia de modelo. `/bypass` alterna las aprobaciones de Hyprland.

## Limitaciones conocidas

- **Firefox**: AT-SPI expone el árbol del navegador, pero es enorme y las acciones sobre contenido web pueden ser limitadas. Playwright no puede adjuntarse a un Firefox ya abierto. Para web se usa el Chromium gestionado o el MCP Playwright.
- **Accesibilidad forzada**: Firefox necesita `MOZ_ACCESSIBILITY_ATK2=1` (y `GNOME_ACCESSIBILITY=1`); Chromium/Electron necesitan `--force-renderer-accessibility` y `ACCESSIBILITY_ENABLED=1`. El router reintenta y despierta árboles perezosos, pero una app arrancada con el bus AT-SPI apagado debe reiniciarse. `custom.lua` ya define estas variables para apps lanzadas desde Hyprland.
- **Stremio/Electron y kitty**: no exponen AT-SPI en este entorno → `route:"visual"`.
- **Nautilus**: los `listitem` de la barra lateral son visibles/focusables pero no exponen `Action`; `click_ui_element` devuelve `no_action`. Se usa Ctrl+L/teclado como fallback y se verifica el título. No hay clic por geometría fiable.
- **Firefox**: el árbol AT-SPI permite leer y verificar la página, pero enfocar un input de contenido web puede fallar (Tab no llega); se usa un atajo de navegador como Ctrl+L y luego se verifica semánticamente.
- **GTK4**: los checkbox/radio pueden no exponer `Action`; se usa foco + Space. Los `extents` en Wayland no son coordenadas de pantalla fiables; no se hace clic por geometría.
- **Puente AT-SPI**: si una llamada D-Bus se bloquea, el cliente TypeScript recicla el proceso Python y la siguiente operación lo reinicia.
- **OCR**: tesseract solo tiene `eng` instalado (no `spa`); el OCR es fallback y puede fallar con fuentes pequeñas.
- **Capturas**: `wayland-mcp` puede dar timeout de screencopy; `hypr-agent`/`grim` es la ruta fiable. El router usa `grim`.
- **Navegador gestionado**: es Chromium, no Firefox. `navigate_web` no controla un Chromium lanzado por el MCP Playwright.
- **Eventos AT-SPI**: no se consume el bus de eventos de accesibilidad; la invalidación usa eventos de Hyprland/navegador + TTL + validación de refs.
- **Mediciones**: los tokens de texto son una estimación `bytes/4` y los de imagen `(ancho*alto)/750`; no son el tokenizador exacto del proveedor.

## Integración en dotfiles

La categoría `agent` copia este proyecto a `~/.local/share/opencode-remote`, compila, crea los envoltorios en `~/.local/bin`, instala Playwright MCP y el bot, actualiza la configuración global de OpenCode y genera la unidad de usuario.

```bash
cd ~/dotfiles
./install.sh --only agent --dry-run
./install.sh --only agent
```

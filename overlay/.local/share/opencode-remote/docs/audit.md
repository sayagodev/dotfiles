# Auditoría del entorno y de los MCP (2026-12-03)

## Resumen

El escritorio es Arch Linux + Hyprland 0.57.2 (modo Lua). AT-SPI 2 funciona sobre D-Bus y las apps GTK4/Firefox exponen árboles reales. El problema no era la ausencia de accesibilidad: era el **modo de acceso**. El MCP de Wayland escanea el escritorio completo y se corta a 500 nodos/5 s; con Firefox abierto, una búsqueda global por `Nombre` devolvió 0 coincidencias. El agente acababa usando capturas porque la vía semántica existente no llegaba a la ventana activa o devolvía árboles de cientos de KB.

La solución implementada añade `ling-ui-mcp`, un router que elige DOM/Playwright, AT-SPI dirigido por PID+ventana, Hyprland IPC o visión, en ese orden. No elimina los MCP existentes.

## Entorno medido

| Componente | Versión / estado |
|---|---|
| Hyprland | 0.57.2, configuración Lua |
| Wayland | `wayland-1`, socket `/run/user/1000/wayland-1` |
| AT-SPI | `at-spi2-core` 2.62.2, bus `unix:path=/run/user/1000/at-spi/bus_1` |
| `toolkit-accessibility` | `true` |
| Python | 3.14.10 |
| `pyatspi` | no instalado; se usa `gi.repository.Atspi` (GObject Introspection) |
| Node.js | 25.6.1 |
| GTK4 | 4.24.1 |
| Firefox | 160.0.1 / pid 2874 |
| Chromium | 158.0.8127.88 |
| Playwright | `playwright-core` 1.65.2 + `/usr/bin/chromium` |
| Tesseract | 5.5.4, idiomas `eng`, `afr`, `osd` (sin `spa`) |
| `wtype` | instalado |
| `grim`, `magick` | instalados |

Apps AT-SPI visibles durante la auditoría (16): `xdg-desktop-portal-gtk`, `polkit-gnome-authentication-agent-1`, `nm-applet`, `blueman-applet`, `voxtype-osd-gtk4`, `swaync`, `blueman-tray`, `Telegram`, `TelegramDesktop`, `quickshell` (x3), `Firefox`, `stremio`, `rustdesk`, `org.gnome.Nautilus`.

## Inventario de MCP

| MCP | Herramientas | Capturas | OCR | Árbol/UI | Entrada | API directa | Duplicación |
|---|---:|---|---|---|---|---|---|
| `hypr` (`hypr-agent-mcp`) | 12 | `screenshot` (grim) | no | no; solo ventanas | no | `hyprctl` IPC | Estado de ventanas/workspaces con `ui` |
| `wayland` (`wayland-mcp` 0.5.2) | 60+; 14 configuradas | `screenshot`, `get_app_state` | `read_text`, `find_text`, `wait_for_text` (modelos OCR ausentes) | `a11y_tree`, `a11y_find`, `a11y_act`, `a11y_set_value` | puntero, teclado, touch | Wayland nativo | Solapa AT-SPI y entrada con `ui` |
| `playwright` (`@playwright/mcp` 0.0.86) | 25 | `browser_take_screenshot` | no | `browser_snapshot`, `browser_find`, roles/refs | DOM/Playwright | CDP/Protocolo | Solapa navegador con `ui` |
| `ui` (`ling-ui-mcp`) | 14 | solo `capture_screenshot`/`inspect_visual_region` explícitos | tesseract local | DOM + AT-SPI + ARIA | acciones semánticas | Hypr IPC, D-Bus AT-SPI, Playwright | Router nuevo; conserva los demás como fallback |

### Herramientas configuradas de `wayland`

`doctor,screenshot,get_app_state,move,click,mouse_button,key,type_text,release_all,batch,a11y_enable,a11y_tree,a11y_find,a11y_act`.

`a11y_set_value` existe en el binario y se usó en la medición base, pero no está habilitada en la configuración actual del agente. `ui` cubre esa función con `type_into_element`.

### Diagnóstico de AT-SPI

- **GTK4**: expone `textbox`, `button`, `combobox` (con hijo `toggle button` que tiene `click`), `checkbox`, `slider`, `window`. Los checkbox/radio de GTK4 **no exponen Action** en este entorno; se resuelven con foco + `Space`. Los `extents` reportados por GTK4 en Wayland no son coordenadas de pantalla utilizables; no se hace clic por geometría.
- **Firefox**: expone árbol, pero es enorme y dominado por chrome/menús. `a11y_find` global se corta antes de llegar a la ventana. `a11y_tree` con 2000 nodos midió ~372 KB y 332 ms. Las acciones sobre contenido web son limitadas; para web se usa Chromium gestionado/Playwright. La exposición es perezosa: si arranca sin `MOZ_ACCESSIBILITY_ATK2=1`/`GNOME_ACCESSIBILITY=1` o antes de que el bus AT-SPI esté activo, puede no registrar el árbol; el router reintenta/despierta y `custom.lua` fuerza las variables para los próximos lanzamientos.
- **Nautilus**: GTK4; necesita profundidad ~16 porque los toolkits anidan paneles. Con la profundidad por defecto anterior (6) devolvía 0 elementos; con 16 devuelve 12 en 63 ms.
- **Stremio (Electron)**: no hay app AT-SPI con su PID; `route:"visual"`.
- **kitty**: terminal sin puente AT-SPI; `route:"visual"`.
- **Telegram**: la app `TelegramDesktop` existe en AT-SPI (2 hijos), pero no se inspeccionó su contenido para no leer datos privados.
- **Rustdesk**: app AT-SPI con 0 hijos; no se probó interacción.
- **Wayland/Hyprland**: AT-SPI funciona sobre D-Bus, independiente del compositor; no requiere X11. La sesión es Wayland pura.

## Diagnóstico de Playwright

Se comprobó con un fixture local y con `playwright-core`:

- `getByRole()`, `getByLabel()`, `getByText()`, `locator()`, `selectOption()`, `check()`, `click()` funcionan.
- `locator.ariaSnapshot()` devuelve YAML semántico (~716 bytes para el formulario de prueba).
- Se reciben eventos `framenavigated` y `load`.
- El DOM del formulario tiene 9 elementos interactivos; la extracción compacta devuelve 4–9 según el modo.
- Se usa Chromium del sistema; no se descargan navegadores.
- El MCP oficial Playwright sigue existiendo, pero su navegador es independiente. No se puede adjuntar Playwright a un Firefox ya abierto. El router usa su propio Chromium persistente y deja Playwright MCP para tareas complejas.

## Diagnóstico de Hyprland

- `hyprctl clients/activewindow/workspaces/monitors` responde JSON.
- El socket2 (`/run/user/1000/hypr/<sig>/.socket2.sock`) entrega `activewindow`, `openwindow`, `closewindow`, `workspace`, `focusedmon`, `windowtitle`, etc.
- El router mantiene una conexión persistente y usa esos eventos para invalidar caché y para `get_ui_changes` con espera acotada, sin polling.
- El CLI existente resuelve `class:`, `title:`, `address:` y texto libre.

## Línea base (antes del router)

La medición completa está en [`measurements.json`](measurements.json). Método: fixtures controlados, mismas tareas, mismas apps.

| Escenario | Llamadas | Tiempo | Texto transferido | Resultado |
|---|---:|---:|---:|---|
| `a11y_find` global por `Nombre` | 1 | 1312 ms | 57 B | **0 coincidencias**, 500 nodos escaneados |
| Workaround: `a11y_tree` 2000 + set/act + verificación | 4 | 713 ms | **745,225 B** (~186k tokens est.) | Éxito |
| Web Playwright MCP: navegar + snapshot + 3 acciones + verificar | 6 | 953 ms | 2,747 B | Éxito |
| Web página larga: snapshot completo | 2 | 55 ms | 3,823 B | Éxito |
| Captura Hyprland full desktop | 1 | 1,577 ms | **4,702,468 B base64**, 4480×1440 (~8,602 tokens imagen est.) | Imagen |
| Captura Wayland `max_dimension:900` | 1 | 57 ms | 861,256 B base64 | Intermitente: timeout en otra ejecución |
| Screenshot del router con límite 900 | 1 | 1,775 ms | 276,784 B base64, 900×289 (~347 tokens est.) | Imagen |

La causa del comportamiento anterior queda documentada: la herramienta global falla en un escritorio ocupado y el workaround semántico transfiere cientos de KB; la captura es aún más cara. El agente tomaba capturas porque era la vía que sí funcionaba.

## Limitaciones encontradas

- No se consume el bus de eventos AT-SPI; la invalidación es por eventos Hyprland/navegador, TTL y validación de objeto.
- No se puede controlar un Firefox ya abierto con Playwright; AT-SPI es la única vía nativa, con acciones limitadas.
- Stremio/Electron y terminales no exponen AT-SPI en este equipo.
- GTK4 no da geometría fiable en Wayland; no hay clic por coordenadas semánticas.
- OCR local solo tiene `eng`; el español requeriría `tesseract-data-spa`.
- `wayland-mcp` screencopy puede fallar; `grim` es la ruta fiable.
- El perfil del navegador del router (`ling-browser`) y el de Playwright MCP son distintos; no comparten sesión.
- Los tokens son estimaciones (`bytes/4` texto, `w*h/750` imagen), no un conteo del tokenizador del proveedor.

# Ling — instrucciones del agente

Este proyecto controla el escritorio Linux por Telegram/OpenCode. La regla central es **semántica primero, visión al final**.

## Flujo óptimo (batch-only)

1. No empieces siempre con `get_active_window`. Si el usuario ya dijo la app o la URL, actúa directamente. No gastes una llamada listando MCPs, modelos o archivos del proyecto: usa `ui_open_app` o `execute_ui_actions`.
2. Toda acción va dentro de **`execute_ui_actions`**, incluso si es un solo paso. Las herramientas sueltas `click_ui_element`, `type_into_element`, `select_ui_element` y `scroll_ui_element` no están registradas.
3. Para abrir: `ui_open_app` con `app` y, si es un navegador, `url` en la misma llamada. No uses `shell` con `nohup`, `sleep` ni variables de entorno.
4. Para navegar en Firefox/Chrome nativo: paso `navigate` con `url` y opcional `new_tab`; espera el cambio de título. Para el Chromium gestionado: `navigate_web` o `navigate target:"browser"`.
5. Para obtener el enlace de la página o de un tweet: `get_url`. No abras el menú `...`, no uses "Copiar enlace" ni vuelvas atrás.
6. Para pestañas: `press` con `ctrl+t` / `ctrl+w`, o `new_tab` / `select_tab` / `close_tab` dentro del mismo lote. No uses llamadas sueltas a `wayland_key`.
7. Para localizar y actuar: `find` con `use_first:true` seguido de `click` en el mismo lote. No hagas un `find` separado solo para leer el `ref`.
8. Usa `inspect_ui` solo cuando no sepas la estructura. En navegadores devuelve por defecto solo la pestaña visible (`scope:"auto"`), sin menús ni otras pestañas. No pidas 120 elementos ni `include_text` salvo necesidad.
9. Para YouTube: resuelve el vídeo con `yt-dlp --flat-playlist --print "%(id)s" "ytsearch1:QUERY"` y navega directo a `https://www.youtube.com/watch?v=ID`. Es determinista y evita el buscador por UI. Después pulsa `k` para reproducir/pausar; no busques el botón "Reproducir" salvo que `k` no funcione.
10. No uses `shell sleep`: `navigate`, `wait_for_text` y `assert_text` ya esperan. Un `sleep` cuesta una llamada completa al modelo.
11. Para audio/vídeo, verifica con `playerctl status` y/o `pactl list sink-inputs`; si confirman la reproducción, no captures pantalla.
12. Verifica al final con `assert_text` o `get_element_state`; no captures pantalla tras cada clic.

## Orden semántico

1. Identifica la ventana con `get_active_window` solo si no sabes dónde actuar.
2. Inspecciona con `inspect_ui` (`target:"browser"` para el Chromium gestionado; `target:"active"` para apps nativas).
3. Localiza el control con `find_ui_element` por `name`, `role`, `label`, `text` o `value`.
4. Actúa por referencia dentro de `execute_ui_actions`.
5. Verifica con `get_element_state` o con pasos `assert_text` / `assert_value`.

Para diagnosticar manualmente puedes arrancar el servidor con `LING_UI_BATCH_ONLY=0`.

## Navegador

- `ui_open_app app:"firefox" url:"..."` o `app:"google-chrome"` abre y enfoca el navegador en una sola llamada.
- `navigate` detecta si la ventana activa es Firefox/Chrome nativo y navega por teclado; `navigate_web` es solo para el Chromium Playwright gestionado.
- `get_url` lee la URL completa de la pestaña activa (AT-SPI + portapapeles como respaldo).
- Para formularios web: `type`, `select`, `check`, `click` y `assert_text`.
- El MCP `playwright` sigue disponible para tareas web complejas o para el navegador que ya esté usando el usuario, pero no es la primera opción si `ui` puede resolverlo.

## Apps nativas

- `ui` usa AT-SPI dirigido por PID + título de ventana; no escanea todas las apps.
- GTK4 expone roles, nombres, valores y acciones. Los checkbox/radio a veces no exponen acción: el router usa foco + Space.
- Los combobox de GTK se seleccionan por índice/etiqueta; no asumas que todos los ítems tienen nombre accesible.
- Si `inspect_ui` devuelve `route:"visual"` (p. ej. terminal, Electron sin a11y, canvas), solo entonces usa `capture_screenshot` o `inspect_visual_region`.
- No uses `wayland_get_app_state`, `wayland_screenshot`, `hypr_screenshot` ni capturas para "comprobar" un clic. Usa estado semántico.

## Referencias y errores

- Cada elemento devuelve un `ref` reutilizable. Úsalo; no inventes coordenadas.
- Si recibes `stale_ref`, `invalid_ref` o `window_not_found`: reinspecciona. No reintentes la misma referencia.
- Si `find_ui_element` no encuentra nada: prueba otro `role`/`name`/`text`, luego `inspect_ui`, luego fallback visual.
- Si una acción falla, intenta la alternativa semántica (teclado, otra ruta) antes de capturar.
- Acciones sensibles (borrar, enviar, comprar, publicar, cerrar, transferir) requieren `confirm:true`. No lo pongas por costumbre; pide autorización al usuario.

## Límites conocidos

- Firefox: AT-SPI expone su árbol, pero es enorme y las acciones sobre contenido web pueden ser limitadas; enfocar inputs de página puede fallar. Para web usa el Chromium gestionado o el MCP Playwright; si necesitas la sesión de Firefox, usa Ctrl+L/teclado y verifica por semántica. Firefox debe arrancar con `MOZ_ACCESSIBILITY_ATK2=1`/`GNOME_ACCESSIBILITY=1`; el router reintenta y despierta árboles perezosos.
- Chromium/Electron: necesitan `--force-renderer-accessibility` y `ACCESSIBILITY_ENABLED=1`; el navegador gestionado ya los usa. Stremio/Electron aquí no expone árbol.
- Nautilus: los listitem de la barra lateral no exponen Action; `click_ui_element` puede devolver `no_action`. Usa Ctrl+L/teclado y verifica el título.
- Stremio/Electron y kitty no exponen AT-SPI en este entorno: fallback visual.
- Los `extents` de GTK4 en Wayland no son coordenadas de pantalla fiables; no hagas clic por geometría.
- OCR usa tesseract con `eng`; no hay modelo español instalado.
- El MCP `wayland` puede dar timeout de screencopy; no reintentes en bucle.

## Comandos de verificación

```bash
pnpm build
node test/ui-e2e.mjs        # 35 checks: nativo + web + pestañas + stale + OCR
node test/ui-stress.mjs     # 16 checks: caídas, recuperación, memoria, procesos
node test/baseline.mjs      # comparación con el sistema anterior
node test/playwright-locators.mjs
```

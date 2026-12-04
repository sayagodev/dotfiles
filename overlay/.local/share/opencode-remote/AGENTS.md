# Ling — instrucciones del agente

Este proyecto controla el escritorio Linux por Telegram/OpenCode. La regla central es **semántica primero, visión al final**.

## Orden obligatorio

1. Identifica la ventana con `get_active_window` (MCP `ui`) o `hypr_get_active_window`.
2. Inspecciona con `inspect_ui`:
   - `target:"browser"` para el Chromium gestionado.
   - `target:"active"` o `window:"..."` para apps nativas.
   - `mode:"aria"` solo si necesitas el árbol ARIA completo; es más caro.
3. Localiza el control con `find_ui_element` por `name`, `role`, `label`, `text` o `value`.
4. Actúa por referencia: `click_ui_element`, `type_into_element`, `select_ui_element`, `scroll_ui_element`.
5. Verifica con `get_element_state` o con pasos `assert_text` / `assert_value` de `execute_ui_actions`.

El servidor `ui` del agente corre en **batch-only**: `click_ui_element`, `type_into_element`, `select_ui_element` y `scroll_ui_element` no están registradas. Toda acción va dentro de **`execute_ui_actions`**, incluso si es un solo paso. No encadenes `find/click/type` sueltos ni esperes que las herramientas de acción existan. Para diagnosticar manualmente puedes arrancar el servidor con `LING_UI_BATCH_ONLY=0`.

## Navegador

- Abre páginas con `navigate_web` (Chromium Playwright gestionado, perfil persistente aislado).
- Después usa `inspect_ui target:"browser"` o `find_ui_element target:"browser"`.
- Para formularios web: `type`, `select`, `check`, `click` y `assert_text`.
- Las pestañas se gestionan dentro de `execute_ui_actions` (`new_tab`, `select_tab`, `close_tab`) o con la pestaña activa del navegador.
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
node test/ui-e2e.mjs        # 34 checks: nativo + web + pestañas + stale + OCR
node test/ui-stress.mjs     # 16 checks: caídas, recuperación, memoria, procesos
node test/baseline.mjs      # comparación con el sistema anterior
node test/playwright-locators.mjs
```

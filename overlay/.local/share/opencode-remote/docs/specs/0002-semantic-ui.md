# 0002. Automatización semántica de Ling

**Date**: 2026-12-03
**Status**: Implemented
**Supersedes**: nothing; complements 0001.

## Summary

Añadir `ling-ui-mcp`, un router de automatización que elige DOM/Playwright, AT-SPI dirigido, Hyprland IPC o visión, en ese orden. Sustituye el hábito de capturar pantalla por inspección semántica compacta, referencias reutilizables, caché, eventos y ejecución por lotes. Conserva `hypr`, `wayland` y `playwright` como herramientas de bajo nivel o fallback.

## Context

El sistema de 0001 funciona, pero el agente dependía de capturas porque:

- `wayland-mcp` escanea el escritorio completo y se corta a 500 nodos/5 s.
- Sus árboles son verbosos (~40 KB para 60 nodos; ~372 KB para 2000).
- No hay router por app/ventana, refs cortas, caché ni invalidación por eventos.
- Cada paso requiere una llamada independiente.

La auditoría confirmó que AT-SPI funciona sobre D-Bus en Hyprland, sin X11, vía `gi.repository.Atspi`. Playwright ya ofrece `getByRole`, `getByLabel`, `ariaSnapshot` y DOM.

## Requirements

- **AC-1**: `inspect_ui` elige web para el Chromium gestionado y AT-SPI para apps nativas, sin que el LLM elija la tecnología.
- **AC-2**: la salida incluye solo elementos interactivos/contexto con ref, rol, nombre, valor, estados y acciones; no árboles completos por defecto.
- **AC-3**: las refs nativas se validan por PID+título+objeto; las web por pestaña+atributo DOM; una ref obsoleta falla como `stale_ref`.
- **AC-4**: `find_ui_element` busca por nombre/rol/texto/valor sin recorrer el árbol en el prompt.
- **AC-5**: `click_ui_element`, `type_into_element`, `select_ui_element` y `scroll_ui_element` funcionan en GTK4 y web; checkbox sin Action usa foco+Space.
- **AC-6**: `execute_ui_actions` ejecuta una secuencia con resultados por paso y se detiene en el primer error por defecto.
- **AC-7**: `get_ui_changes` usa eventos de Hyprland/navegador y permite esperar sin polling.
- **AC-8**: la caché se invalida por navegación, pestaña, foco/ventana y cierre; no se reutilizan refs obsoletas.
- **AC-9**: la visión solo se usa con `capture_screenshot`/`inspect_visual_region`; el router no captura automáticamente.
- **AC-10**: acciones sensibles requieren `confirm:true`.
- **AC-11**: E2E nativo+web, estrés y comparación reproducible pasan; no hay procesos huérfanos.
- **AC-12**: la configuración de OpenCode y las instrucciones del agente priorizan `ui` y desaconsejan capturas por costumbre.

## Decision

Nuevo servidor TypeScript `ling-ui-mcp` con:

- Puente Python persistente `gi.repository.Atspi` (sin `pyatspi`).
- Playwright + Chromium del sistema, perfil propio `ling-browser`.
- Eventos Hyprland socket2.
- Router, refs, caché TTL, batches, métricas y fallback `grim`+tesseract.

Se descartó extender `wayland-mcp` (Rust) porque se quería conservarlo como fallback estable y el router necesita Playwright/dominio. Se descartó controlar el MCP Playwright por stdio para no duplicar navegador/estado.

## Verification

- `node test/ui-e2e.mjs`: 34/34.
- `node test/ui-stress.mjs`: 16/16.
- `node test/baseline.mjs`: 99.5 % menos texto nativo, 75 % menos llamadas en batch, 84.9 % menos texto en página larga.
- `node test/playwright-locators.mjs`: roles/etiquetas/ARIA/eventos OK.
- `bash test/e2e.sh`: suite histórica OK.

Resultados completos: `docs/results.md`, `docs/measurements.json`, `docs/e2e-results.json`.

## Known limits

- Firefox AT-SPI es enorme y las acciones web son limitadas; no se adjunta Playwright a un Firefox ya abierto.
- Stremio/Electron y kitty no exponen AT-SPI aquí.
- No hay eventos AT-SPI en tiempo real.
- OCR solo `eng`.
- GTK4 no da geometría fiable en Wayland.
- El perfil del router y el de `playwright-mcp-profile` son distintos.

# Resultados de pruebas y comparación

Fecha: 2026-12-03. Todos los números se midieron en este equipo con los fixtures controlados de `test/fixtures/`. Los datos crudos están en [`measurements.json`](measurements.json), [`e2e-results.json`](e2e-results.json) y [`app-coverage.json`](app-coverage.json).

## Pruebas ejecutadas

| Comando | Resultado |
|---|---|
| `pnpm build` | OK |
| `node test/ui-e2e.mjs` | **34/34 checks**, 45 llamadas MCP, 8.5 s, 2 capturas (solo fallback explícito), 0 procesos huérfanos |
| `node test/ui-stress.mjs` | **16/16 checks**, recuperación de sidecar y navegador, refs obsoletas, app cerrada, memoria 149 MB, 0 huérfanos |
| `node test/baseline.mjs` | Comparación completa; ver tablas |
| `node test/playwright-locators.mjs` | OK; `getByRole`, `getByLabel`, `getByText`, `ariaSnapshot`, eventos de navegación |
| `bash test/e2e.sh` | OK; suite histórica del CLI/MCPs existentes sin regresiones |

El E2E nuevo cubre: inspección nativa, escritura, checkbox, combobox, botón, verificación, batch, guardia sensible, acción sobre la ventana correcta, caché, eventos Hyprland, terminal sin AT-SPI, DOM web, ariaSnapshot, formulario web completo, pestañas, refs obsoletas, elemento que desaparece, espera por texto, scroll, OCR y captura explícita.

## Comparación nativa (misma tarea)

Tarea: escribir un nombre, seleccionar un país, pulsar Continuar y verificar el estado.

| Métrica | Sistema anterior (workaround) | Sistema nuevo (directo) | Sistema nuevo (batch) |
|---|---:|---:|---:|
| Llamadas MCP | 4 | 6 | **1** |
| Tiempo | 713 ms | 878 ms | **354 ms** |
| Texto transferido | **745,225 B** | 3,492 B | **706 B** |
| Tokens texto (est. bytes/4) | ~186,307 | ~873 | **~177** |
| Tareas correctas | 1/1 | 1/1 | 1/1 |
| Capturas | 0 (workaround) | 0 | 0 |

La búsqueda global por defecto (`a11y_find` con `Nombre`) fue **incapaz de completar la tarea**: 1312 ms, 57 B, 0 coincidencias, 500 nodos escaneados. El workaround con `a11y_tree` de 2000 nodos sí funciona, pero transfiere ~372 KB por árbol y necesita dos árboles.

Lectura:

- Reducción de texto: **99.5 %** (745 KB → 3.5 KB directo; 706 B en batch).
- Reducción de llamadas en batch: **75 %** (4 → 1).
- Reducción de tiempo en batch: **50 %** (713 → 354 ms).
- El flujo directo hace más llamadas y tarda algo más, pero reduce el contexto en 99.5 %. El batch es la ruta recomendada.

## Comparación web (misma tarea)

Formulario local: nombre, país, checkbox, Continuar, verificación.

| Métrica | Playwright MCP anterior | Router `ui` |
|---|---:|---:|
| Llamadas | 6 | **2** |
| Tiempo | 953 ms | **610 ms** |
| Texto | 2,747 B | 2,533 B |
| Tokens texto (est.) | ~687 | ~634 |
| Snapshots completos | 1 (1,276 B) | 0 |
| Tarea correcta | Sí | Sí |

Página larga (80 elementos):

| Métrica | Snapshot Playwright completo | Inspección compacta + find |
|---|---:|---:|
| Texto | 3,823 B | **576 B** |
| Reducción | — | **84.9 %** |
| Tiempo | 55 ms | 34 ms |

El formulario pequeño tiene un árbol corto; la ventaja principal aparece en páginas grandes y en el número de llamadas. El router no manda HTML completo ni un snapshot ARIA salvo que se pida `mode:"aria"`.

## Inspección y caché

| Operación | Medición |
|---|---:|
| `inspect_ui` nativo GTK4 (6 elementos) | 34 ms, ~1.7 KB |
| `inspect_ui` nativo cacheado | 6–7 ms |
| 40 inspecciones consecutivas | 291 ms, 39/40 cache hits |
| `inspect_ui` web (9 elementos) | 8 ms, ~1.27 KB |
| `find_ui_element` web | 3–6 ms, ~230–260 B |
| `inspect_ui` Firefox | 218 ms, 5.2 KB, 20 elementos |
| `inspect_ui` Nautilus | 63 ms, 2.5 KB, 12 elementos |
| `find_ui_element` nativo | 28–37 ms |

La inspección nativa incluye profundidad 16 por defecto porque GTK4 anida muchos paneles; el límite de nodos y elementos evita árboles gigantes. Nautilus necesitó ese ajuste: con profundidad 6 devolvía 0 elementos.

## Capturas y visión

| Captura | Tiempo | Imagen base64 | Tamaño | Tokens imagen (est. w*h/750) |
|---|---:|---:|---:|---:|
| `hypr` full desktop 4480×1440 | 1,577 ms | 4,702,468 B | 4.7 MB | ~8,602 |
| `ui` fallback 900×289 | 1,775 ms | 276,784 B | 276 KB | ~347 |
| `wayland` `max_dimension:900` | 57 ms en una ejecución; timeout en otra | 861,256 B | 861 KB | — |

En el E2E nuevo se hicieron **0 capturas para completar tareas**. Las 2 capturas del reporte son exclusivamente la prueba explícita de `capture_screenshot` y `inspect_visual_region` (OCR `LING OCR 123`). No se atribuye una reducción de capturas no medida en el agente anterior; sí se documenta el coste de una sola captura y que el flujo nuevo no la necesita.

## Cobertura de aplicaciones

| Aplicación | Ruta | Resultado |
|---|---|---|
| Chromium gestionado (fixture web) | web / DOM+Playwright | Formulario, pestañas, scroll, stale refs, OCR: OK |
| GTK4 (`gtk_form.py`) | atspi | Texto, checkbox, combobox, botón, slider, verificación: OK |
| Nautilus | atspi | 12 elementos, 63 ms; list items y botones |
| Firefox | atspi | 20 elementos, 218 ms; árbol enorme, acciones web limitadas |
| Telegram | atspi | App presente; no se inspeccionó contenido privado |
| Stremio (Electron) | visual | Sin app AT-SPI con su PID |
| kitty | visual | Sin puente AT-SPI |
| Rustdesk (Qt) | sin hijos AT-SPI | Fallback visual si se necesita |
| Canvas/WebGL | visual | Por diseño |

## Prueba integral con el agente real

Se ejecutó `opencode run` sobre la ventana GTK de prueba con un prompt que exigía usar solo el MCP `ui` y no capturar pantalla. La sesión terminó con `outcome: succeeded` (export en [`agent-e2e.json`](agent-e2e.json)):

| Métrica | Valor |
|---|---:|
| Herramientas | solo `ui_*` |
| Llamadas de herramienta | 31 |
| Capturas | 0 |
| Duración | 126 s |
| Input | 28,566 tokens |
| Output | 1,587 tokens |
| Reasoning | 7,385 tokens |
| Cache read | 963,452 tokens |
| Coste reportado | 0 |

El agente verificó `Nombre = Ling Agent`, `Pais = Mexico`, checkbox `true` y el estado `OK Ling Agent Mexico 1`. También encontró un caso real: al pulsar un `listitem` del combobox GTK (sin acción) el popup se cerraba sin cambiar el valor; usó `select_ui_element` y funcionó.

Esta primera ejecución usó 31 llamadas porque el agente encadenó `find/click/type` en vez de un batch. Por eso se endurecieron las instrucciones (`AGENTS.md` y el servidor `ui`) para exigir **un único `execute_ui_actions` cuando hay 2+ acciones**.

Se repitió la prueba integral con esa instrucción y un batch explícito de 10 pasos ([`agent-batch-e2e.json`](agent-batch-e2e.json)):

| Métrica | Primera prueba | Prueba con batch |
|---|---:|---:|
| Herramientas | 31 llamadas `ui_*` sueltas | **1** `ui_execute_ui_actions` |
| Duración | 126 s | **7.5 s** |
| Input | 28,566 tokens | **15,509 tokens** |
| Output | 1,587 tokens | **341 tokens** |
| Reasoning | 7,385 tokens | **46 tokens** |
| Cache read | 963,452 tokens | **32,280 tokens** |
| Resultado | `OK Ling Agent Mexico 1` | `OK Ling Batch Argentina 1` |
| Capturas | 0 | **0** |

El segundo agente respondió `ok — 10 pasos` y el estado final se verificó por separado: `Nombre=Ling Batch`, `Pais=Argentina`, checkbox `true`, label `OK Ling Batch Argentina 1`. La ruta batch reduce llamadas, tiempo y tokens de forma medible.

`assert_text` dentro de un lote ahora reintenta hasta `timeout_ms` (1 s por defecto) en vez de fallar en la primera lectura; el agente detectó esa carrera en una prueba real y quedó corregida.

Además, el servidor que usa el agente quedó en **batch-only** (`LING_UI_BATCH_ONLY=1`): las 4 herramientas de acción suelta no se registran y solo quedan 10 herramientas `ui`. Una prueba directa de ese modo confirmó `tools=10`, `hidden=4` y un batch nativo de 5 pasos correcto. Para depurar manualmente se puede arrancar con `LING_UI_BATCH_ONLY=0`.

## Pruebas en apps reales (autorizadas por el usuario)

Se ejecutaron tareas reales, de solo lectura/navegación, con la sesión del usuario. Datos crudos en [`real-apps-e2e.json`](real-apps-e2e.json).

| App | Tarea real | Resultado | Capturas |
|---|---|---|---:|
| Firefox (sesión real) | Buscar `OpenCode` en YouTube | Título `OpenCode - YouTube` y 8 coincidencias semánticas, incluidos enlaces reales a cursos | 0 |
| Chromium gestionado | Abrir README de `opencode-ai/opencode` | Batch de 3 pasos, 901 ms; URL/título del README verificados | 0 |
| Nautilus | Abrir `Downloads` | 12 elementos inspeccionados; `listitem` sin Action; navegación con Ctrl+L y título `Downloads` verificado | 0 |
| Stremio | Inspección | `route:"visual"`, 0 elementos, hint de fallback | 0 |

No se enviaron mensajes, no se publicó nada y no se borraron archivos. La búsqueda de YouTube demuestra el límite real de Firefox: el árbol AT-SPI permite leer y verificar resultados, pero enfocar el buscador de la página por accesibilidad falló (24 Tab) y se usó Ctrl+L como fallback de teclado. GitHub/Nautilus confirman que el router funciona en apps reales, y Nautilus confirma que un `listitem` visible/focusable sin Action no se puede pulsar semánticamente; hace falta un fallback de teclado/pointer para ese caso.

## Tasa de éxito y errores

- E2E: **34/34** checks; 2 errores esperados (guardia sensible y stale ref), el servidor siguió funcionando.
- Estrés: **16/16**; sidecar matado y recuperado, navegador matado y relanzado, app cerrada, refs viejas rechazadas, memoria 149 MB, 0 procesos huérfanos.
- Suite histórica: OK; no se rompieron `hypr`, `wayland` ni `playwright`.
- Baseline por defecto: 0/1 en la búsqueda global; workaround 1/1.

## Qué está implementado y probado

- Router web/nativo/visual con `inspect_ui`, `find_ui_element`, `get_element_state`, `get_active_window`, `get_ui_changes`.
- Acciones semánticas web y nativas, incluyendo checkbox sin Action (foco + Space), combobox GTK y sliders.
- Batch de hasta 40 pasos con resultados por paso y `stop_on_error`.
- Refs con sesión/ventana/pestaña, TTL, eventos Hyprland/navegador, invalidación y rechazo de obsoletas.
- Chromium persistente Playwright, pestañas, navegación, scroll, `ariaSnapshot`.
- Fallback `grim` + OCR local verificado.
- Recuperación de sidecar y navegador, sin procesos huérfanos.
- Configuración de OpenCode y `AGENTS.md`.

## Implementado pero no probado

- `LING_BROWSER_HEADED=1` para login manual en el Chromium del router (el modo headless sí está probado).
- `execute_ui_actions` con `stop_on_error:false` en un caso real multi-error (la lógica existe; el E2E usa el modo por defecto).
- OCR sobre capturas más grandes que la ventana de prueba.
- Interacción con Telegram/Nautilus más allá de inspección (no se tocaron datos privados).

## No implementado o no compatible

- Eventos AT-SPI en tiempo real.
- Adjuntar Playwright a un Firefox ya abierto.
- Clic semántico de `listitem` sin Action (Nautilus); requiere fallback de teclado/pointer.
- Enfocar inputs de contenido web en Firefox cuando `Tab` no llega; se usa Ctrl+L/teclado.
- Clic por geometría GTK4 en Wayland.
- OCR español (falta `tesseract-data-spa`).
- Igualar el perfil de `ling-browser` con `playwright-mcp-profile`.
- Cobertura Qt específica más allá de lo que exponga AT-SPI.

## Limitaciones de la medición

- Los tokens de texto son `bytes/4`; los de imagen, `w*h/750`. No son el tokenizador exacto del proveedor.
- Los tiempos varían con la carga del escritorio; se reporta una ejecución representativa, no un benchmark estadístico.
- La captura full depende del contenido y del número de monitores; su tamaño cambió entre ejecuciones (1.4–4.7 MB base64).
- `wayland` screencopy puede dar timeout; por eso el router usa `grim`.
- La comparación nativa usa el workaround `a11y_tree` porque la búsqueda global por defecto no completa la tarea. Es el escenario realista del sistema anterior, no una versión idealizada.

## Mejoras pendientes

1. Consumir eventos AT-SPI (`object:state-changed`, `property:name-changed`) para invalidar refs sin TTL.
2. Adjuntar Playwright a Chromium existente por CDP cuando el usuario ya tenga uno con puerto de depuración.
3. Añadir `tesseract-data-spa` y OCR con selección de idioma.
4. Explorar `xdotool`/protocolos de entrada para apps GTK que no exponen acciones ni foco.
5. Añadir un modo `headed` persistente para logins y una herramienta de selección de perfil.
6. Medir el agente completo en Telegram con una tarea real y contar tokens del proveedor (no estimados).

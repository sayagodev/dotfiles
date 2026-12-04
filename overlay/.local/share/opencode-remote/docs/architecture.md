# Arquitectura: UI Automation Router de Ling

## Objetivo

Que el agente comprenda y opere aplicaciones por semántica (DOM, accesibilidad, APIs) y use visión solo cuando no exista una representación estructurada. La implementación prioriza **menos llamadas, menos bytes y menos capturas**, no sustituir una captura por diez llamadas lentas.

## Componentes

```text
OpenCode
  │  MCP stdio
  ▼
ling-ui-mcp (TypeScript)
  ├── UiRouter
  │    ├── HyprEvents ──────────────► socket2 de Hyprland
  │    ├── AtspiClient ─────────────► Python sidecar (JSON lines)
  │    │                               └── gi.repository.Atspi → D-Bus AT-SPI
  │    ├── BrowserManager ──────────► Playwright + Chromium persistente
  │    ├── refs / cache / métricas
  │    └── fallback visual ─────────► grim + tesseract
  └── herramientas MCP (14)
```

### `ling-ui-mcp`

Servidor MCP stdio. Arranca Hyprland events de inmediato; el puente AT-SPI y Chromium se inician de forma perezosa en la primera operación que los necesita. Esto mantiene el arranque del agente rápido.

Archivos:

- `src/ui-mcp.ts`: definición de herramientas, validación Zod, imágenes MCP.
- `src/ui/router.ts`: decisión de ruta, refs, caché, batches, seguridad.
- `src/ui/atspi-client.ts`: cliente JSON-lines con timeout y reciclado del sidecar.
- `src/ui/atspi_bridge.py`: puente persistente AT-SPI (GObject Introspection).
- `src/ui/browser.ts`: Chromium/Playwright, extracción DOM, pestañas, eventos.
- `src/ui/hypr-events.ts`: socket2, ring buffer, waiters.
- `src/ui/visual.ts`: grim, recorte, downscale, OCR.
- `src/ui/metrics.ts`: contadores para `ui_doctor` y comparaciones.

### Puente AT-SPI

Se eligió un proceso Python persistente porque:

- `pyatspi` no está instalado y no hace falta: `gi.repository.Atspi` funciona con Python 3.14 y `at-spi2-core`.
- Un proceso por llamada añadiría ~100 ms y perdería los objetos/refs.
- El sidecar mantiene `ref -> (Accessible, metadatos)` y puede validar `DEFUNCT` antes de actuar.

Protocolo: una línea JSON por petición (`{id, op, params}`) y una por respuesta (`{id, ok, result|error}`). Los logs van a stderr. Si una operación excede el timeout (12 s por defecto), el cliente mata el proceso y la siguiente operación lo reinicia.

Operaciones: `ping`, `apps`, `inspect`, `find`, `state`, `act`, `focus`, `set_value`, `press`, `type`, `select`, `scroll`.

### Navegador

`playwright-core` 1.65.2 + `/usr/bin/chromium` (o `LING_CHROMIUM`). Contexto persistente en `~/.local/share/opencode-remote/ling-browser` con permisos `0700`. `LING_BROWSER_HEADED=1` permite verlo para logins.

- No usa el perfil personal ni el perfil de `playwright-mcp-profile`.
- `navigate_web` acepta `http`, `https` y `about:blank`; bloquea `file:`.
- La extracción inyecta `data-ling-ref` en los controles y devuelve un modelo compacto: rol, nombre, etiqueta, valor, checked, disabled, opciones.
- Las acciones usan locators de Playwright (`fill`, `selectOption`, `check`, `click`, `press`, `pressSequentially`), no coordenadas.
- `ariaSnapshot` está disponible con `inspect_ui mode:"aria"` para lectura completa cuando haga falta.

### Hyprland

El router se conecta al socket2 y mantiene un ring buffer de eventos. No hace polling para foco/ventanas/workspaces. `get_ui_changes` puede esperar hasta 5 s a un evento. Los eventos relevantes incrementan una generación y limpian la caché de inspección.

## Decisión de ruta

```text
target == browser  ─────────────────────────────► web
ventana activa/indicada
   ├── Chromium gestionado (PID/título) ────────► web
   ├── app AT-SPI por PID + título ─────────────► atspi
   └── sin app/árbol ────────────────────────────► visual
```

- `web`: DOM/Playwright.
- `atspi`: AT-SPI dirigido.
- `visual`: no se captura automáticamente. La respuesta incluye `route:"visual"` y un `hint`; el agente decide si llama a las herramientas visuales.
- `hypr`: reservado para estado del compositor; las herramientas de ventanas siguen en el MCP `hypr`.

### Batch-only

El servidor que usa OpenCode se arranca con `LING_UI_BATCH_ONLY=1`. En ese modo no registra `click_ui_element`, `type_into_element`, `select_ui_element` ni `scroll_ui_element`: la única vía de acción es `execute_ui_actions`. Se hace así porque las instrucciones por sí solas no garantizan que el modelo agrupe pasos; ocultar las herramientas de acción suelta lo obliga. Los tests directos siguen usando el servidor completo.

### Scope de contenido y compactación

En Firefox/Chrome/Chromium, AT-SPI expone a la vez el chrome del navegador (menús, bookmarks, toolbar) y los documentos de **todas** las pestañas. El puente busca el `document web` con estado `SHOWING` y empieza a recorrer ahí. Eso elimina menús y pestañas de fondo, y evita que `find` devuelva coincidencias de otra pestaña. `scope:"all"` conserva el comportamiento antiguo para diagnósticos.

La respuesta nativa ya no repite `app`, `pid` y `window` en cada elemento: van una vez en la cabecera. Los `states` se reducen a los relevantes (`checked`, `selected`, `focused`, `expanded`, `editable`, `disabled`) y `actions` solo se devuelve en `get_element_state`. Medido en el E2E: 38 002 → 22 348 bytes (−41.2 %).

### Navegación nativa, URL y atajos

`execute_ui_actions` acepta `open_app` (app + URL), `navigate` (detecta Firefox/Chrome nativo y usa Ctrl+L + pegado + Return), `get_url` (lee la barra de direcciones y usa el portapapeles como respaldo), `press` con acordes (`ctrl+t`, `ctrl+w`, `alt+Left`) y `select_tab`/`close_tab` nativos (Ctrl+1..8 / Ctrl+W). El pegado evita que el autocompletado de Chrome se coma caracteres como `/?`.

`navigate` espera hasta 2.5 s a que cambie el título. Si la URL no cambia el título, no debe usarse como única verificación: el lote debe incluir `wait_for_text` o `assert_text`.

### `preferredTarget`

El router recuerda si la última operación fue web o nativa. Así, un `execute_ui_actions` inmediatamente después de `navigate_web` sigue en el navegador aunque el navegador gestionado sea headless y no sea la ventana activa. Un `inspect_ui` nativo cambia la preferencia a nativo.

## Referencias

### Nativas

Formato: `a<sid>:e<N>`.

- `sid`: identificador de la sesión del sidecar (se renueva al reiniciar).
- `e<N>`: índice del objeto en el sidecar.
- El sidecar guarda el `Accessible`, app, PID, ventana, rol y nombre.
- Antes de actuar, el router encuentra la ventana viva por PID+título, enfoca esa ventana y verifica el foco. Si la ventana/app desapareció, devuelve `stale_ref`.
- Las referencias no se reutilizan contra otra ventana aunque tengan el mismo título.

### Web

Formato: `w:<tab>:<nonce>:<N>`.

- `tab`: secuencia interna de la pestaña.
- `nonce`: identifica la extracción que asignó el atributo.
- `N`: índice del control.
- El locator es `[data-ling-ref="<nonce>-<N>"]`. Si el atributo no existe (navegación, DOM reemplazado, elemento eliminado) → `stale_ref`.
- Cambiar de pestaña activa o navegar invalida la referencia.

## Caché e invalidación

- Caché del router: TTL 1.5 s por combinación de ruta, ventana, parámetros y generación. Devuelve `cached:true`.
- Caché del sidecar: 1 s para inspecciones repetidas.
- Generación: se incrementa con eventos Hyprland (`activewindow`, `openwindow`, `closewindow`, `workspace`, `windowtitle`, etc.) y eventos del navegador (navegación, carga, pestaña, cierre).
- Acciones (`click`, `type`, `select`, `scroll`) limpian la caché del router.
- Refs nativas: se validan contra la ventana y el objeto; no dependen de la generación global.
- Refs web: se validan contra el atributo DOM y la pestaña.

## Batch (`execute_ui_actions`)

Pasos soportados: `navigate`, `new_tab`, `select_tab`, `close_tab`, `inspect`, `find`, `click`, `type`, `select`, `scroll`, `press`, `check`, `wait`, `wait_for_text`, `assert_text`, `assert_value`, `screenshot` (solo con `allow_visual:true`).

- Máximo 40 pasos; por defecto se detiene en el primer error.
- Devuelve un resultado estructurado por paso (`ok`, `ms`, `route`, `ref`, error con `code`/`message`).
- `find` actualiza `lastRef` cuando hay una sola coincidencia o `use_first:true`; los pasos siguientes pueden omitir `ref`.
- Los resultados de `inspect`/`find` dentro del batch se compactan (ref/rol/nombre/valor/checked) para no repetir opciones/estados.
- `stop_on_error:false` permite continuar y reportar todos los fallos.
- No captura pantalla salvo un paso `screenshot` explícito con `allow_visual:true`.

## Seguridad

- No hay shell libre ni comandos arbitrarios.
- El navegador solo acepta `http(s)`/`about:blank`.
- `open_app` del MCP `hypr` sigue usando lista permitida.
- Guardia de acciones sensibles: regex sobre nombre/rol (`delete`, `eliminar`, `borrar`, `purchase`, `comprar`, `pay`, `pagar`, `publish`, `publicar`, `send`, `enviar`, `confirm`, `confirmar`, `transfer`, `transferir`, `close`, `cerrar`, `drop`, `truncate`). Requiere `confirm:true`.
- Cerrar una ventana por `window.close` requiere confirmación explícita.
- Los campos de contraseña se devuelven enmascarados (`***`).
- El OCR se ejecuta localmente con tesseract; no se envían imágenes a servicios externos.

## Códigos de error

| Código | Significado |
|---|---|
| `stale_ref` | El elemento/ventana/pestaña ya no es válido; reinspecciona |
| `invalid_ref` | Formato de referencia desconocido |
| `window_not_found` | Selector sin coincidencias |
| `ambiguous_window` | Selector con varias ventanas |
| `no_active_window` | No hay ventana activa |
| `no_accessibility` | La app no expone AT-SPI |
| `no_action` | El elemento no expone una acción compatible |
| `confirmation_required` | Acción sensible sin `confirm:true` |
| `focus_failed` | No se pudo enfocar el elemento/ventana |
| `text_not_found` | `wait_for_text` agotó el tiempo |
| `assertion_failed` | `assert_text`/`assert_value` no coincide |
| `option_not_found` | Opción de combobox no encontrada |
| `atspi_timeout` | El puente no respondió; se recicla |
| `atspi_unavailable` | Python/GI/AT-SPI no disponible |
| `browser_unavailable` | Chromium/Playwright no disponible |
| `invalid_url` / `blocked_url` | URL inválida o protocolo no permitido |

## Alternativas consideradas

1. **Extender `wayland-mcp`** (Rust) con router/caché/batch. Se descartó porque el binario no expone una API de composición y se quería mantenerlo como fallback estable; además el router necesita Playwright y lógica de dominio.
2. **Controlar el MCP Playwright por stdio desde `ui`**. Se descartó porque duplicaría una instancia de navegador y el estado de pestañas; se reutiliza la librería Playwright y se deja el MCP oficial para tareas complejas.
3. **`pyatspi`**. No está instalado; `gi.repository.Atspi` ofrece la misma información sin una dependencia adicional.
4. **Capturas automáticas cuando AT-SPI falla**. Se descartó: rompe la reducción de tokens y hace que la visión vuelva a ser el camino por defecto. El router devuelve `route:"visual"` y el agente decide.

## No implementado / no compatible

- Eventos AT-SPI en tiempo real (se usa Hyprland/navegador + TTL + validación).
- Adjuntar Playwright a un Firefox ya abierto (requiere Juggler/arranque especial; no se intentó).
- Soporte específico de Qt más allá de lo que exponga AT-SPI (Rustdesk no expone hijos en este equipo).
- Activación de `listitem` sin Action (Nautilus): se usa Ctrl+L/teclado; no hay clic por geometría fiable.
- Foco de inputs de contenido web en Firefox cuando Tab no llega; se usa un atajo de navegador y verificación semántica.
- OCR español (falta `tesseract-data-spa`).
- Clic por geometría GTK4 en Wayland (extents no fiables).
- Igualar el perfil/sesión entre `ling-browser` y `playwright-mcp-profile` (deliberadamente separados para evitar locks).

#!/usr/bin/env node
import { readFile } from "node:fs/promises";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import { BridgeError } from "./ui/atspi-client.js";
import { UiRouter } from "./ui/router.js";
import type { UiActionStep, UiRoute, UiTarget } from "./ui/types.js";

const VERSION = "0.2.0";
const BATCH_ONLY = process.env.LING_UI_BATCH_ONLY === "1";

function textResult(value: unknown): CallToolResult {
  return {
    content: [
      {
        type: "text",
        text: typeof value === "string" ? value : JSON.stringify(value),
      },
    ],
  };
}

function errorResult(error: unknown): CallToolResult {
  const message = error instanceof Error ? error.message : String(error);
  const code = error instanceof BridgeError ? error.code : "ui_error";
  return {
    isError: true,
    content: [
      {
        type: "text",
        text: JSON.stringify({ ok: false, error: { code, message } }),
      },
    ],
  };
}

const targetShape = {
  target: z
    .enum(["active", "browser", "window"])
    .optional()
    .describe("active: ventana enfocada; browser: Chromium gestionado; window: la indicada en window."),
  window: z
    .string()
    .optional()
    .describe("Selector de ventana: address:0x..., class:firefox, title:Texto o texto libre único."),
};

const inspectShape = {
  ...targetShape,
  max_elements: z
    .number()
    .int()
    .min(1)
    .max(120)
    .optional()
    .describe("Máximo de elementos interactivos a devolver (por defecto 30)."),
  max_depth: z
    .number()
    .int()
    .min(1)
    .max(24)
    .optional()
    .describe("Profundidad máxima del árbol AT-SPI (por defecto 16; los toolkits GTK anidan contenedores)."),
  include_text: z
    .boolean()
    .optional()
    .describe("Incluir texto de nodos (más tokens; por defecto false)."),
  refresh: z.boolean().optional().describe("Ignorar la caché de inspección."),
  mode: z
    .enum(["interactive", "aria", "all"])
    .optional()
    .describe("interactive: solo controles; aria: ariaSnapshot de Playwright; all: incluye contexto."),
  scope: z
    .enum(["auto", "content", "chrome", "all"])
    .optional()
    .describe(
      "auto: en navegadores inspecciona solo la pestaña visible (sin menús ni otras pestañas); all: todo el árbol.",
    ),
};

const findShape = {
  ...targetShape,
  name: z.string().optional().describe("Nombre o etiqueta accesible, sin distinguir mayúsculas."),
  role: z.string().optional().describe("Rol normalizado: button, textbox, checkbox, combobox, link, tab, menuitem..."),
  text: z.string().optional().describe("Texto visible o contenido accesible."),
  value: z.string().optional().describe("Valor actual del control."),
  max_results: z.number().int().min(1).max(30).optional(),
  refresh: z.boolean().optional(),
  scope: z
    .enum(["auto", "content", "chrome", "all"])
    .optional()
    .describe("auto: solo la pestaña visible en navegadores; all: incluye chrome del navegador."),
};

const regionShape = {
  x: z.number(),
  y: z.number(),
  width: z.number().positive(),
  height: z.number().positive(),
};

async function main(): Promise<void> {
  const router = new UiRouter();
  router.start();

  const server = new McpServer(
    { name: "ling-ui", version: VERSION },
    {
      instructions: BATCH_ONLY
        ? "Router de automatización semántica de Ling en MODO BATCH-ONLY. Las herramientas de acción suelta (click_ui_element, type_into_element, select_ui_element, scroll_ui_element) NO están registradas. Toda acción debe ejecutarse con execute_ui_actions, incluso si es un solo paso. No explores el entorno con shell (which, ls, hypr_get_windows) ni listes recursos/modelos antes de actuar: si la app o URL ya se conoce, empieza con open_app o execute_ui_actions. Flujo óptimo: 1) para una tarea web conocida no inspecciones primero: usa open_app con la URL o un paso navigate; 2) agrupa el flujo completo en un solo execute_ui_actions (navigate, find con use_first, click, press ctrl+t, get_url, assert_text); 3) en Firefox/Chrome nativos navigate abre la URL y espera el cambio de título; 4) para el enlace de una página usa get_url, no abras menús ni vuelvas atrás; 5) si no sabes la estructura, find_ui_element con nombre/rol concreto antes de inspect_ui; inspect_ui solo devuelve la pestaña visible por defecto (scope=auto); 6) no uses shell sleep: navigate/wait_for_text ya esperan; 7) usa press con ctrl+l, ctrl+t, ctrl+w, alt+Left en lugar de herramientas sueltas; 8) en YouTube pulsa k para reproducir/pausar y verifica con playerctl/pactl. Usa capture_screenshot e inspect_visual_region SOLO cuando inspect_ui devuelva route=visual, cuando el usuario pida una captura o no haya información semántica. No captures tras cada clic. Reinspecciona si stale_ref. No ejecutes acciones sensibles sin confirm:true."
        : "Router de automatización semántica de Ling. Orden obligatorio: 1) get_active_window o inspect_ui/inspect_ui target=browser; 2) si la tarea tiene 2 o más acciones, usa execute_ui_actions en UNA sola llamada (open_app/navigate/find/type/select/check/click/press/get_url/wait_for_text/assert_text); no encadenes find_ui_element + click_ui_element + type_into_element por separado, eso multiplica latencia y tokens; 3) usa herramientas sueltas solo para una acción única o para diagnosticar un fallo; 4) verifica con get_element_state o pasos assert_* del lote. Para web usa navigate y get_url; no uses shell sleeps. Usa capture_screenshot e inspect_visual_region SOLO cuando inspect_ui devuelva route=visual, cuando el usuario pida una captura, o cuando la información semántica no permita identificar el elemento. No captures pantalla tras cada clic. Las referencias caducan al navegar, cambiar de pestaña o cerrar la aplicación: reinspecciona si recibes stale_ref. No ejecutes compras, publicaciones, envíos, borrados ni cierres sin confirm:true.",
    },
  );

  server.registerTool(
    "inspect_ui",
    {
      title: "Inspeccionar la interfaz activa",
      description:
        "Ruta principal. Elige automáticamente DOM/Playwright para el Chromium gestionado o AT-SPI para apps nativas. Devuelve solo elementos interactivos compactos con ref reutilizable, rol, nombre, valor, estados y acciones. No usa capturas. Si route=visual, usa el fallback visual.",
      inputSchema: inspectShape,
    },
    async (input) => {
      try {
        return textResult(
          await router.inspect({
            target: input.target as UiTarget | undefined,
            window: input.window,
            maxElements: input.max_elements,
            maxDepth: input.max_depth,
            includeText: input.include_text,
            refresh: input.refresh,
            mode: input.mode,
            scope: input.scope,
          }),
        );
      } catch (error: unknown) {
        return errorResult(error);
      }
    },
  );

  server.registerTool(
    "find_ui_element",
    {
      title: "Buscar un elemento por semántica",
      description:
        "Busca por nombre, rol, texto o valor en el DOM o en AT-SPI sin recorrer el árbol completo en el prompt. Devuelve coincidencias compactas con ref. Prefiere esto antes que una captura.",
      inputSchema: findShape,
    },
    async (input) => {
      try {
        return textResult(
          await router.find({
            target: input.target as UiTarget | undefined,
            window: input.window,
            name: input.name,
            role: input.role,
            text: input.text,
            value: input.value,
            maxResults: input.max_results,
            refresh: input.refresh,
            scope: input.scope,
          }),
        );
      } catch (error: unknown) {
        return errorResult(error);
      }
    },
  );

  server.registerTool(
    "get_element_state",
    {
      title: "Consultar el estado de un elemento",
      description:
        "Devuelve estado actual, valor, texto, acciones y ventana de un ref, sin captura. Sirve para verificar el resultado de una acción.",
      inputSchema: {
        ref: z.string().min(1).describe("Referencia devuelta por inspect_ui o find_ui_element."),
      },
    },
    async ({ ref }) => {
      try {
        return textResult(await router.getState(ref));
      } catch (error: unknown) {
        return errorResult(error);
      }
    },
  );

  server.registerTool(
    "get_active_window",
    {
      title: "Ventana activa y ruta recomendada",
      description:
        "Devuelve la ventana activa de Hyprland y la ruta que usaría el router (web o atspi). No inspecciona el árbol ni captura.",
      inputSchema: {},
    },
    async () => {
      try {
        const active = await router.activeWindow();
        if (!active) return textResult(null);
        return textResult(await router.describeWindow(active));
      } catch (error: unknown) {
        return errorResult(error);
      }
    },
  );

  server.registerTool(
    "get_ui_changes",
    {
      title: "Cambios de interfaz recientes",
      description:
        "Eventos de Hyprland y del navegador (foco, ventanas, workspaces, navegación, pestañas). Usa wait_ms para esperar un cambio sin polling y since como cursor de la llamada anterior.",
      inputSchema: {
        since: z.number().optional().describe("Timestamp/cursor devuelto por la llamada anterior."),
        wait_ms: z.number().int().min(0).max(5000).optional(),
        limit: z.number().int().min(1).max(100).optional(),
      },
    },
    async (input) => {
      try {
        return textResult(
          await router.changes({
            since: input.since,
            waitMs: input.wait_ms,
            limit: input.limit,
          }),
        );
      } catch (error: unknown) {
        return errorResult(error);
      }
    },
  );

  server.registerTool(
    "open_app",
    {
      title: "Abrir una aplicación o una URL",
      description:
        "Abre una app de la lista permitida y, si es un navegador, le pasa la URL en la misma llamada. Evita el shell manual y los sleeps. La URL solo acepta http/https.",
      inputSchema: {
        app: z.string().min(1).describe("firefox, chromium, kitty, code..."),
        url: z
          .string()
          .optional()
          .describe("URL http/https para abrir en el navegador (solo firefox/chromium)."),
      },
    },
    async ({ app, url }) => {
      try {
        return textResult(await router.openApp(app, url));
      } catch (error: unknown) {
        return errorResult(error);
      }
    },
  );

  server.registerTool(
    "get_url",
    {
      title: "URL actual del navegador",
      description:
        "Devuelve la URL de la pestaña activa del Chromium gestionado o, en Firefox/Chrome nativos, lee la barra de direcciones (y usa el portapapeles si está recortada). Es la forma correcta de obtener el enlace de un tweet/página.",
      inputSchema: {
        ...targetShape,
      },
    },
    async ({ target, window }) => {
      try {
        return textResult(
          await router.getUrl({
            target: target as UiTarget | undefined,
            window,
          }),
        );
      } catch (error: unknown) {
        return errorResult(error);
      }
    },
  );

  if (!BATCH_ONLY) {
  server.registerTool(
    "click_ui_element",
    {
      title: "Pulsar un elemento semántico",
      description:
        "Ejecuta la acción accesible del ref (click/press/activate) o la acción indicada. Para checkbox/radio usa Space automáticamente si AT-SPI no expone acción. No usa coordenadas ni capturas. Las acciones sensibles requieren confirm:true.",
      inputSchema: {
        ref: z.string().min(1),
        action: z
          .string()
          .optional()
          .describe("Acción expuesta, por ejemplo click o window.close. Por defecto la acción principal."),
        confirm: z
          .boolean()
          .optional()
          .describe("Autorización explícita para acciones sensibles (borrar, enviar, comprar, cerrar...)."),
      },
    },
    async ({ ref, action, confirm }) => {
      try {
        return textResult(await router.click(ref, { action, confirm }));
      } catch (error: unknown) {
        return errorResult(error);
      }
    },
  );

  server.registerTool(
    "type_into_element",
    {
      title: "Escribir en un campo",
      description:
        "Escribe texto directamente en un textbox web o nativo y verifica el valor. No usa capturas. Para reemplazar usa replace:true; para añadir, replace:false.",
      inputSchema: {
        ref: z.string().min(1),
        text: z.string(),
        replace: z.boolean().optional(),
      },
    },
    async ({ ref, text, replace }) => {
      try {
        return textResult(await router.type(ref, text, { replace }));
      } catch (error: unknown) {
        return errorResult(error);
      }
    },
  );

  server.registerTool(
    "select_ui_element",
    {
      title: "Seleccionar una opción",
      description:
        "Selecciona una opción de un combobox/select web o nativo por etiqueta o índice. Verifica la selección.",
      inputSchema: {
        ref: z.string().min(1),
        option: z.string().optional(),
        option_index: z.number().int().min(0).optional(),
      },
    },
    async ({ ref, option, option_index }) => {
      try {
        if (option === undefined && option_index === undefined) {
          throw new BridgeError("invalid_option", "Indica option u option_index");
        }
        return textResult(await router.select(ref, option, option_index));
      } catch (error: unknown) {
        return errorResult(error);
      }
    },
  );

  server.registerTool(
    "scroll_ui_element",
    {
      title: "Desplazar un contenedor o la página",
      description:
        "Desplaza el elemento o la página activa por teclado (nativo) o DOM (web), sin capturas.",
      inputSchema: {
        ref: z.string().optional(),
        direction: z.enum(["up", "down", "left", "right", "home", "end"]).optional(),
        amount: z.number().int().min(1).max(20).optional(),
        target: z.enum(["active", "browser", "window"]).optional(),
      },
    },
    async ({ ref, direction, amount, target }) => {
      try {
        return textResult(
          await router.scroll(
            ref,
            direction ?? "down",
            amount ?? 1,
            (target as UiTarget | undefined) ?? "active",
          ),
        );
      } catch (error: unknown) {
        return errorResult(error);
      }
    },
  );

  }

  server.registerTool(
    "execute_ui_actions",
    {
      title: "Ejecutar una secuencia semántica",
      description:
        "Ejecuta varios pasos en una sola llamada: open_app, navigate (Chromium gestionado o Firefox/Chrome nativo), inspect, find, click, type, select, scroll, press (acepta ctrl+l, ctrl+t, alt+Left), check, get_url, wait_for_text, assert_text, assert_value, new_tab, select_tab, close_tab. find con use_first deja el ref listo para click/type. Se detiene al primer error por defecto. Devuelve resultados estructurados por paso. No captura pantalla salvo allow_visual explícito.",
      inputSchema: {
        actions: z
          .array(z.record(z.string(), z.unknown()))
          .min(1)
          .max(40)
          .describe("Lista de pasos; cada uno necesita op y sus campos."),
        stop_on_error: z.boolean().optional(),
        confirm_sensitive: z.boolean().optional(),
        max_steps: z.number().int().min(1).max(40).optional(),
      },
    },
    async ({ actions, stop_on_error, confirm_sensitive, max_steps }) => {
      try {
        return textResult(
          await router.execute({
            actions: actions as UiActionStep[],
            stopOnError: stop_on_error,
            confirmSensitive: confirm_sensitive,
            maxSteps: max_steps,
          }),
        );
      } catch (error: unknown) {
        return errorResult(error);
      }
    },
  );

  server.registerTool(
    "navigate_web",
    {
      title: "Navegar en el Chromium gestionado",
      description:
        "Abre una URL http/https en el navegador Playwright gestionado (perfil persistente, sin perfil personal). Después usa inspect_ui target=browser o find_ui_element. No usa capturas.",
      inputSchema: {
        url: z.string().min(1),
        new_tab: z.boolean().optional(),
      },
    },
    async ({ url, new_tab }) => {
      try {
        return textResult(await router.navigateWeb(url, new_tab ?? false));
      } catch (error: unknown) {
        return errorResult(error);
      }
    },
  );

  server.registerTool(
    "capture_screenshot",
    {
      title: "Captura de pantalla (último recurso)",
      description:
        "Captura la pantalla o una ventana. Úsala solo si route=visual, si el usuario la pide, o si la inspección semántica no basta. Nunca como verificación tras un clic. Devuelve imagen y metadatos.",
      inputSchema: {
        path: z.string().optional().describe("Ruta PNG relativa al proyecto o absoluta."),
        window: z.string().optional().describe("Selector de ventana para recortar."),
        max_dimension: z.number().int().min(200).max(4000).optional(),
        reason: z.string().optional().describe("Motivo explícito del fallback visual."),
      },
    },
    async ({ path, window, max_dimension, reason }) => {
      try {
        const capture = await router.capture({
          path,
          window,
          maxDimension: max_dimension,
        });
        const data = await readFile(capture.path);
        return {
          content: [
            {
              type: "image",
              data: data.toString("base64"),
              mimeType: "image/png",
            },
            {
              type: "text",
              text: JSON.stringify({ ...capture, route: "visual", reason: reason ?? null }),
            },
          ],
        };
      } catch (error: unknown) {
        return errorResult(error);
      }
    },
  );

  server.registerTool(
    "inspect_visual_region",
    {
      title: "Analizar una región visual (fallback)",
      description:
        "Captura una región lógica y opcionalmente la pasa por OCR local (tesseract). Úsala solo cuando la semántica no alcance, por ejemplo canvas o elementos sin accesibilidad. Devuelve imagen, texto y cajas.",
      inputSchema: {
        region: z.object(regionShape),
        path: z.string().optional(),
        max_dimension: z.number().int().min(100).max(3000).optional(),
        ocr: z.boolean().optional(),
        reason: z.string().optional(),
      },
    },
    async ({ region, path, max_dimension, ocr, reason }) => {
      try {
        const capture = await router.inspectVisual({
          path,
          region,
          maxDimension: max_dimension,
          ocr: ocr ?? true,
        });
        const data = await readFile(capture.path);
        return {
          content: [
            {
              type: "image",
              data: data.toString("base64"),
              mimeType: "image/png",
            },
            {
              type: "text",
              text: JSON.stringify({
                ...capture,
                route: "visual" as UiRoute,
                reason: reason ?? null,
              }),
            },
          ],
        };
      } catch (error: unknown) {
        return errorResult(error);
      }
    },
  );

  server.registerTool(
    "ui_doctor",
    {
      title: "Diagnóstico del router semántico",
      description:
        "Comprueba Hyprland, eventos, AT-SPI, wtype, Chromium/Playwright, OCR y métricas internas. No captura ni abre el navegador.",
      inputSchema: {},
    },
    async () => {
      try {
        return textResult(await router.doctor());
      } catch (error: unknown) {
        return errorResult(error);
      }
    },
  );

  const transport = new StdioServerTransport();
  await server.connect(transport);
  console.error("ling-ui-mcp listo");

  let closing = false;
  const shutdown = async (): Promise<void> => {
    if (closing) return;
    closing = true;
    await router.stop().catch(() => {});
    // Give the client a moment to read the last response before the process
    // exits. `opencode mcp list` closes stdin right after initialize and used
    // to report this server as failed because exit(0) raced with stdout.
    await new Promise((resolve) => setTimeout(resolve, 120));
    process.exit(0);
  };
  transport.onclose = () => {
    void shutdown();
  };
  process.on("SIGINT", () => void shutdown());
  process.on("SIGTERM", () => void shutdown());
}

main().catch((error: unknown) => {
  console.error(`ling-ui-mcp error: ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
});

#!/usr/bin/env node
import { readFile } from "node:fs/promises";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import {
  buildSelector,
  closeWindow,
  doctor,
  focusWindow,
  getActiveWindow,
  getMonitors,
  getWindows,
  getWorkspaces,
  moveWindow,
  normalizeWindow,
  switchWorkspace,
} from "./core/hyprland.js";
import { listApps, openApp } from "./core/apps.js";
import { screenshot } from "./core/screenshot.js";

const VERSION = "0.1.0";

function textResult(value: unknown): CallToolResult {
  return {
    content: [
      {
        type: "text",
        text: typeof value === "string" ? value : JSON.stringify(value, null, 2),
      },
    ],
  };
}

function errorResult(error: unknown): CallToolResult {
  const message = error instanceof Error ? error.message : String(error);
  return {
    isError: true,
    content: [{ type: "text", text: message }],
  };
}

function hasSelector(input: {
  selector?: string;
  class?: string;
  title?: string;
  address?: string;
}): boolean {
  return Boolean(
    input.selector?.trim() ||
      input.class?.trim() ||
      input.title?.trim() ||
      input.address?.trim(),
  );
}

const selectorShape = {
  selector: z
    .string()
    .optional()
    .describe(
      "Selector de Hyprland: class:firefox, title:YouTube, address:0x... o texto libre que coincida con una sola ventana.",
    ),
  class: z
    .string()
    .optional()
    .describe("Clase de ventana, por ejemplo firefox o kitty."),
  title: z.string().optional().describe("Texto del título de la ventana."),
  address: z
    .string()
    .optional()
    .describe("Dirección de ventana de Hyprland, por ejemplo 0x55e457541ae0."),
};

function buildSelectorFrom(input: {
  selector?: string;
  class?: string;
  title?: string;
  address?: string;
}): string {
  return buildSelector(input);
}

async function main(): Promise<void> {
  const server = new McpServer(
    { name: "hypr-agent", version: VERSION },
    {
      instructions:
        "Servidor de control de Hyprland. Usa get_windows para descubrir ventanas antes de enfocar o cerrar. Los selectores aceptan class:, title:, address: o texto libre. open_app solo abre aplicaciones de la lista permitida. screenshot guarda un PNG y devuelve la imagen; para Telegram usa una ruta relativa al proyecto.",
    },
  );

  server.registerTool(
    "get_windows",
    {
      title: "Listar ventanas de Hyprland",
      description:
        "Devuelve las ventanas abiertas con address, class, title, workspace, monitor, pid y geometría. Filtra por escritorio, clase o título si hace falta.",
      inputSchema: {
        workspace: z
          .number()
          .int()
          .optional()
          .describe("Filtra por número de escritorio."),
        class: z
          .string()
          .optional()
          .describe("Filtra por clase de ventana, sin distinguir mayúsculas."),
        title: z
          .string()
          .optional()
          .describe("Filtra por texto del título, sin distinguir mayúsculas."),
      },
    },
    async ({ workspace, class: className, title }) => {
      try {
        let windows = (await getWindows()).map(normalizeWindow);
        if (workspace !== undefined) {
          windows = windows.filter(
            (window) => window.workspace.id === workspace,
          );
        }
        if (className) {
          const needle = className.toLowerCase();
          windows = windows.filter((window) =>
            window.class.toLowerCase().includes(needle),
          );
        }
        if (title) {
          const needle = title.toLowerCase();
          windows = windows.filter((window) =>
            window.title.toLowerCase().includes(needle),
          );
        }
        return textResult(windows);
      } catch (error: unknown) {
        return errorResult(error);
      }
    },
  );

  server.registerTool(
    "get_active_window",
    {
      title: "Consultar la ventana activa",
      description: "Devuelve la ventana activa o null si no hay ninguna.",
      inputSchema: {},
    },
    async () => {
      try {
        const active = await getActiveWindow();
        return textResult(active ? normalizeWindow(active) : null);
      } catch (error: unknown) {
        return errorResult(error);
      }
    },
  );

  server.registerTool(
    "focus_window",
    {
      title: "Enfocar una ventana",
      description:
        "Enfoca una ventana por selector, clase, título o dirección. Si usas texto libre debe coincidir con una sola ventana.",
      inputSchema: selectorShape,
    },
    async (input) => {
      try {
        const selector = buildSelectorFrom(input);
        const resolved = await focusWindow(selector);
        return textResult({ ok: true, selector: resolved });
      } catch (error: unknown) {
        return errorResult(error);
      }
    },
  );

  server.registerTool(
    "close_window",
    {
      title: "Cerrar una ventana",
      description:
        "Cierra la ventana indicada de forma graceful. Sin selector cierra la ventana activa.",
      inputSchema: selectorShape,
    },
    async (input) => {
      try {
        const selector = hasSelector(input)
          ? buildSelectorFrom(input)
          : undefined;
        const resolved = await closeWindow(selector);
        return textResult({ ok: true, selector: resolved });
      } catch (error: unknown) {
        return errorResult(error);
      }
    },
  );

  server.registerTool(
    "switch_workspace",
    {
      title: "Cambiar de escritorio",
      description:
        "Cambia al escritorio indicado. Acepta un número, next, prev, e+1 o e-1.",
      inputSchema: {
        workspace: z
          .union([z.number().int().positive(), z.string().min(1)])
          .describe("Número de escritorio o desplazamiento relativo."),
      },
    },
    async ({ workspace }) => {
      try {
        const target = await switchWorkspace(workspace);
        return textResult({ ok: true, workspace: target });
      } catch (error: unknown) {
        return errorResult(error);
      }
    },
  );

  server.registerTool(
    "move_window",
    {
      title: "Mover una ventana de escritorio",
      description:
        "Mueve una ventana al escritorio indicado. Sin selector mueve la ventana activa. follow decide si el foco sigue a la ventana.",
      inputSchema: {
        workspace: z.number().int().positive().describe("Escritorio destino."),
        follow: z
          .boolean()
          .optional()
          .describe("Si es true, el foco sigue a la ventana movida."),
        ...selectorShape,
      },
    },
    async ({ workspace, follow, ...selectorInput }) => {
      try {
        const selector = hasSelector(selectorInput)
          ? buildSelectorFrom(selectorInput)
          : undefined;
        await moveWindow(workspace, selector, follow ?? false);
        return textResult({
          ok: true,
          workspace,
          selector: selector ?? "active",
          follow: follow ?? false,
        });
      } catch (error: unknown) {
        return errorResult(error);
      }
    },
  );

  server.registerTool(
    "open_app",
    {
      title: "Abrir una aplicación permitida",
      description:
        "Abre una aplicación de la lista permitida. No acepta comandos libres. Usa list_apps para ver los nombres disponibles.",
      inputSchema: {
        app: z
          .string()
          .min(1)
          .describe("Nombre de la aplicación, por ejemplo firefox o kitty."),
      },
    },
    async ({ app }) => {
      try {
        const result = await openApp(app);
        return textResult(result);
      } catch (error: unknown) {
        return errorResult(error);
      }
    },
  );

  server.registerTool(
    "list_apps",
    {
      title: "Listar aplicaciones permitidas",
      description:
        "Devuelve las aplicaciones que open_app puede abrir, con su comando y descripción.",
      inputSchema: {},
    },
    async () => {
      try {
        return textResult(await listApps());
      } catch (error: unknown) {
        return errorResult(error);
      }
    },
  );

  server.registerTool(
    "get_workspaces",
    {
      title: "Listar escritorios",
      description:
        "Devuelve los escritorios de Hyprland con id, nombre, monitor y número de ventanas.",
      inputSchema: {},
    },
    async () => {
      try {
        return textResult(await getWorkspaces());
      } catch (error: unknown) {
        return errorResult(error);
      }
    },
  );

  server.registerTool(
    "get_monitors",
    {
      title: "Listar monitores",
      description:
        "Devuelve los monitores conectados con nombre, resolución, posición y escala.",
      inputSchema: {},
    },
    async () => {
      try {
        return textResult(await getMonitors());
      } catch (error: unknown) {
        return errorResult(error);
      }
    },
  );

  server.registerTool(
    "screenshot",
    {
      title: "Tomar una captura de pantalla",
      description:
        "Captura todos los monitores o uno concreto y devuelve la imagen PNG. Si pasas path, se guarda en esa ruta; usa una ruta relativa al proyecto para que Telegram pueda enviarla.",
      inputSchema: {
        monitor: z
          .string()
          .optional()
          .describe("Nombre del monitor, por ejemplo HDMI-A-1 o DP-3."),
        path: z
          .string()
          .optional()
          .describe(
            "Ruta del PNG. Relativa al directorio del proyecto o absoluta.",
          ),
      },
    },
    async ({ monitor, path }) => {
      try {
        const result = await screenshot({ monitor, path });
        const data = await readFile(result.path);
        return {
          content: [
            {
              type: "image",
              data: data.toString("base64"),
              mimeType: "image/png",
            },
            {
              type: "text",
              text: JSON.stringify(result, null, 2),
            },
          ],
        };
      } catch (error: unknown) {
        return errorResult(error);
      }
    },
  );

  server.registerTool(
    "doctor",
    {
      title: "Comprobar el entorno de Hyprland",
      description:
        "Comprueba Wayland, Hyprland, el modo Lua o clásico, grim, monitores, ventanas y la lista de aplicaciones.",
      inputSchema: {},
    },
    async () => {
      try {
        return textResult(await doctor());
      } catch (error: unknown) {
        return errorResult(error);
      }
    },
  );

  const transport = new StdioServerTransport();
  await server.connect(transport);
  console.error("hypr-agent-mcp listo");
}

main().catch((error: unknown) => {
  const message = error instanceof Error ? error.message : String(error);
  console.error(`hypr-agent-mcp error: ${message}`);
  process.exit(1);
});

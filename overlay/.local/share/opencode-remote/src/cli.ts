#!/usr/bin/env node
import {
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
import type { NormalizedWindow } from "./core/types.js";

const VERSION = "0.1.0";

class UsageError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "UsageError";
  }
}

function usage(message: string): never {
  throw new UsageError(message);
}

function takeOption(args: string[], flag: string): string | undefined {
  const index = args.indexOf(flag);
  if (index === -1) {
    return undefined;
  }
  const value = args[index + 1];
  if (!value || value.startsWith("--")) {
    usage(`Falta el valor de ${flag}`);
  }
  args.splice(index, 2);
  return value;
}

function takeFlag(args: string[], flag: string): boolean {
  const index = args.indexOf(flag);
  if (index === -1) {
    return false;
  }
  args.splice(index, 1);
  return true;
}

function printJson(value: unknown): void {
  console.log(JSON.stringify(value, null, 2));
}

function formatWindow(window: NormalizedWindow): string {
  return `ws=${window.workspace.id} monitor=${window.monitor} ${window.class} "${window.title}" ${window.address}`;
}

function printHelp(): void {
  console.log(`hypr-agent ${VERSION}

Uso:
  hypr-agent doctor [--json]
  hypr-agent windows [--json] [--workspace N] [--class TEXTO] [--title TEXTO]
  hypr-agent active [--json]
  hypr-agent focus <selector>
  hypr-agent close [selector]
  hypr-agent workspace <N|next|prev|e+1|e-1>
  hypr-agent move <N> [selector] [--follow]
  hypr-agent open <app>
  hypr-agent apps [--json]
  hypr-agent workspaces [--json]
  hypr-agent monitors [--json]
  hypr-agent screenshot [ruta] [--monitor NOMBRE]
  hypr-agent version

Selectores:
  class:firefox, title:YouTube, address:0x..., o texto libre.
  Un texto libre debe coincidir con una sola ventana.`);
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const json = takeFlag(args, "--json");
  const command = args.shift() ?? "help";

  switch (command) {
    case "help":
    case "--help":
    case "-h":
      printHelp();
      return;

    case "version":
    case "--version":
    case "-v":
      if (json) {
        printJson({ version: VERSION });
      } else {
        console.log(VERSION);
      }
      return;

    case "doctor": {
      const report = await doctor();
      if (json) {
        printJson(report);
      } else {
        for (const check of report.checks) {
          console.log(`${check.ok ? "ok" : "fallo"}  ${check.name}: ${check.detail}`);
        }
        console.log(report.ok ? "Entorno compatible" : "Entorno no compatible");
      }
      if (!report.ok) {
        process.exitCode = 1;
      }
      return;
    }

    case "windows": {
      const workspace = takeOption(args, "--workspace");
      const classFilter = takeOption(args, "--class");
      const titleFilter = takeOption(args, "--title");
      let windows = (await getWindows()).map(normalizeWindow);

      if (workspace !== undefined) {
        windows = windows.filter(
          (window) => String(window.workspace.id) === workspace,
        );
      }
      if (classFilter) {
        const needle = classFilter.toLowerCase();
        windows = windows.filter((window) =>
          window.class.toLowerCase().includes(needle),
        );
      }
      if (titleFilter) {
        const needle = titleFilter.toLowerCase();
        windows = windows.filter((window) =>
          window.title.toLowerCase().includes(needle),
        );
      }

      if (json) {
        printJson(windows);
      } else if (windows.length === 0) {
        console.log("(sin ventanas)");
      } else {
        windows.forEach((window) => console.log(formatWindow(window)));
      }
      return;
    }

    case "active": {
      const active = await getActiveWindow();
      const normalized = active ? normalizeWindow(active) : null;
      if (json) {
        printJson(normalized);
      } else {
        console.log(normalized ? formatWindow(normalized) : "No hay ventana activa");
      }
      return;
    }

    case "focus": {
      const selector = args.join(" ").trim();
      if (!selector) {
        usage("Uso: hypr-agent focus <selector>");
      }
      const resolved = await focusWindow(selector);
      if (json) {
        printJson({ ok: true, selector: resolved });
      } else {
        console.log(`ok  ventana enfocada (${resolved})`);
      }
      return;
    }

    case "close": {
      const selector = args.join(" ").trim() || undefined;
      const resolved = await closeWindow(selector);
      if (json) {
        printJson({ ok: true, selector: resolved });
      } else {
        console.log(`ok  ventana cerrada${resolved ? ` (${resolved})` : ""}`);
      }
      return;
    }

    case "workspace": {
      const value = args[0];
      if (!value) {
        usage("Uso: hypr-agent workspace <N|next|prev|e+1|e-1>");
      }
      const target = await switchWorkspace(
        /^\d+$/.test(value) ? Number(value) : value,
      );
      if (json) {
        printJson({ ok: true, workspace: target });
      } else {
        console.log(`ok  escritorio ${target}`);
      }
      return;
    }

    case "move": {
      const workspace = Number(args.shift());
      if (!Number.isInteger(workspace) || workspace < 1) {
        usage("Uso: hypr-agent move <N> [selector] [--follow]");
      }
      const follow = takeFlag(args, "--follow");
      const selector = args.join(" ").trim() || undefined;
      await moveWindow(workspace, selector, follow);
      if (json) {
        printJson({ ok: true, workspace, selector: selector ?? "active", follow });
      } else {
        console.log(`ok  ventana movida al escritorio ${workspace}`);
      }
      return;
    }

    case "open": {
      const app = args[0];
      if (!app) {
        usage("Uso: hypr-agent open <app>");
      }
      const result = await openApp(app);
      if (json) {
        printJson(result);
      } else {
        console.log(`ok  ${result.name} abierta (pid ${result.pid})`);
      }
      return;
    }

    case "apps": {
      const apps = await listApps();
      if (json) {
        printJson(apps);
      } else {
        apps.forEach((app) =>
          console.log(`${app.name}  ${app.description}  ${app.command.join(" ")}`),
        );
      }
      return;
    }

    case "workspaces": {
      const workspaces = await getWorkspaces();
      if (json) {
        printJson(workspaces);
      } else {
        workspaces.forEach((workspace) => {
          console.log(
            `id=${workspace.id} name=${workspace.name} monitor=${workspace.monitor} windows=${workspace.windows}`,
          );
        });
      }
      return;
    }

    case "monitors": {
      const monitors = await getMonitors();
      if (json) {
        printJson(monitors);
      } else {
        monitors.forEach((monitor) => {
          console.log(
            `${monitor.name} ${monitor.width}x${monitor.height} x=${monitor.x} y=${monitor.y} scale=${monitor.scale}${monitor.focused ? " focused" : ""}`,
          );
        });
      }
      return;
    }

    case "screenshot": {
      const monitor = takeOption(args, "--monitor");
      const target = args[0];
      const result = await screenshot({ path: target, monitor });
      if (json) {
        printJson(result);
      } else {
        console.log(result.path);
        console.log(
          `${result.width}x${result.height}  ${result.bytes} bytes${result.monitor ? `  monitor=${result.monitor}` : ""}`,
        );
      }
      return;
    }

    default:
      usage(`Comando desconocido: ${command}. Usa "hypr-agent help".`);
  }
}

main().catch((error: unknown) => {
  const message = error instanceof Error ? error.message : String(error);
  if (process.argv.includes("--json")) {
    printJson({ error: message });
  } else {
    console.error(`error: ${message}`);
  }
  process.exitCode = error instanceof UsageError ? 2 : 1;
});

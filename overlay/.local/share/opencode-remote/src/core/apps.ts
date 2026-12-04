import { readFile } from "node:fs/promises";
import { spawn } from "node:child_process";
import path from "node:path";
import os from "node:os";
import { z } from "zod";
import type { AppConfig, AppEntry, OpenAppResult } from "./types.js";

const appEntrySchema = z.object({
  command: z.array(z.string().min(1)).min(1),
  description: z.string().optional(),
});

const appConfigSchema = z.object({
  apps: z.record(z.string(), appEntrySchema),
});

export const DEFAULT_APPS: AppConfig = {
  apps: {
    firefox: {
      command: ["env", "MOZ_ACCESSIBILITY_ATK2=1", "GNOME_ACCESSIBILITY=1", "firefox"],
      description: "Navegador Firefox con accesibilidad forzada",
    },
    chromium: {
      command: ["chromium", "--force-renderer-accessibility"],
      description: "Navegador Chromium con accesibilidad forzada",
    },
    "google-chrome": {
      command: ["google-chrome", "--force-renderer-accessibility"],
      description: "Google Chrome con accesibilidad forzada",
    },
    kitty: { command: ["kitty"], description: "Terminal kitty" },
    foot: { command: ["foot"], description: "Terminal foot" },
    alacritty: { command: ["alacritty"], description: "Terminal alacritty" },
    code: { command: ["code"], description: "Visual Studio Code" },
    dolphin: { command: ["dolphin"], description: "Gestor de archivos Dolphin" },
    nautilus: { command: ["nautilus"], description: "Gestor de archivos Nautilus" },
  },
};

export function appsConfigPath(): string {
  return (
    process.env.OPENCODE_REMOTE_APPS ??
    path.join(os.homedir(), ".config", "opencode-remote", "apps.json")
  );
}

export async function loadApps(): Promise<Record<string, AppEntry>> {
  const defaults = DEFAULT_APPS.apps;
  try {
    const raw = await readFile(appsConfigPath(), "utf8");
    const parsed = appConfigSchema.parse(JSON.parse(raw));
    return { ...defaults, ...parsed.apps };
  } catch (error: unknown) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      return defaults;
    }
    const message = error instanceof Error ? error.message : String(error);
    throw new Error(
      `No se pudo leer la lista de aplicaciones en ${appsConfigPath()}: ${message}`,
    );
  }
}

export async function resolveApp(name: string): Promise<AppEntry> {
  const apps = await loadApps();
  const aliases: Record<string, string> = {
    chrome: "google-chrome",
    "google chrome": "google-chrome",
    "google-chrome-stable": "google-chrome",
    "firefox-esr": "firefox",
  };
  const needle = (aliases[name.trim().toLowerCase()] ?? name.trim().toLowerCase());
  const key = Object.keys(apps).find(
    (candidate) => candidate.toLowerCase() === needle,
  );
  const entry = key ? apps[key] : undefined;

  if (!entry) {
    const available = Object.keys(apps).sort().join(", ");
    throw new Error(
      `Aplicación no permitida: "${name}". Disponibles: ${available}`,
    );
  }
  return entry;
}

export async function openApp(name: string, extraArgs: string[] = []): Promise<OpenAppResult> {
  const entry = await resolveApp(name);
  const [command, ...args] = entry.command;

  const child = spawn(command, [...args, ...extraArgs], {
    detached: true,
    stdio: "ignore",
    env: process.env,
  });

  await new Promise<void>((resolve, reject) => {
    child.once("spawn", () => resolve());
    child.once("error", (error) => {
      reject(
        new Error(
          `No se pudo abrir "${name}" (${entry.command.join(" ")}): ${error.message}`,
        ),
      );
    });
  });

  child.unref();
  return {
    name,
    pid: child.pid ?? -1,
    command: [...entry.command, ...extraArgs],
  };
}

export async function listApps(): Promise<
  Array<{ name: string; description: string; command: string[] }>
> {
  const apps = await loadApps();
  return Object.entries(apps)
    .map(([name, entry]) => ({
      name,
      description: entry.description ?? "",
      command: entry.command,
    }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

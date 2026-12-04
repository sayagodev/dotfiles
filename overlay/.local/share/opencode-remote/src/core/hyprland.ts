import { execFile } from "node:child_process";
import { promisify } from "node:util";
import type {
  DoctorCheck,
  DoctorReport,
  HyprMonitor,
  HyprWindow,
  HyprWorkspace,
  NormalizedWindow,
} from "./types.js";
import { loadApps } from "./apps.js";

const execFileAsync = promisify(execFile);

export class HyprlandError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "HyprlandError";
  }
}

interface ExecFailure extends Error {
  stdout?: Buffer | string;
  stderr?: Buffer | string;
  code?: number | string;
}

export async function runCommand(
  command: string,
  args: string[],
  timeout = 10_000,
): Promise<string> {
  try {
    const { stdout } = await execFileAsync(command, args, {
      timeout,
      maxBuffer: 10 * 1024 * 1024,
      env: process.env,
    });
    return stdout;
  } catch (error: unknown) {
    const failure = error as ExecFailure;
    const stderr = failure.stderr?.toString().trim() ?? "";
    const stdout = failure.stdout?.toString().trim() ?? "";
    const message = stderr || stdout || failure.message || "error desconocido";
    throw new HyprlandError(
      `${command} ${args.join(" ")} falló: ${message}`,
    );
  }
}

async function hyprctl(args: string[]): Promise<string> {
  return runCommand("hyprctl", args);
}

async function hyprctlJson<T>(args: string[]): Promise<T> {
  const raw = await hyprctl(args);
  try {
    return JSON.parse(raw) as T;
  } catch {
    throw new HyprlandError(
      `hyprctl ${args.join(" ")} no devolvió JSON válido`,
    );
  }
}

let luaModePromise: Promise<boolean> | null = null;

export async function supportsLua(): Promise<boolean> {
  if (!luaModePromise) {
    luaModePromise = (async () => {
      try {
        await hyprctl(["eval", "return 1"]);
        return true;
      } catch {
        return false;
      }
    })();
  }
  return luaModePromise;
}

export async function getVersion(): Promise<{
  raw: string;
  version: string | null;
  lua: boolean;
}> {
  const raw = (await hyprctl(["version"])).split("\n")[0]?.trim() ?? "";
  const match = raw.match(/Hyprland\s+([0-9][^\s]*)/i);
  return {
    raw,
    version: match?.[1] ?? null,
    lua: await supportsLua(),
  };
}

export async function getWindows(): Promise<HyprWindow[]> {
  return hyprctlJson<HyprWindow[]>(["clients", "-j"]);
}

export async function getActiveWindow(): Promise<HyprWindow | null> {
  const data = await hyprctlJson<HyprWindow | Record<string, never>>([
    "activewindow",
    "-j",
  ]);
  return Object.keys(data).length === 0 ? null : (data as HyprWindow);
}

export async function getWorkspaces(): Promise<HyprWorkspace[]> {
  return hyprctlJson<HyprWorkspace[]>(["workspaces", "-j"]);
}

export async function getMonitors(): Promise<HyprMonitor[]> {
  return hyprctlJson<HyprMonitor[]>(["monitors", "-j"]);
}

export function normalizeWindow(window: HyprWindow): NormalizedWindow {
  const at = window.at ?? [0, 0];
  const size = window.size ?? [0, 0];
  return {
    address: window.address,
    class: window.class ?? "",
    title: window.title ?? "",
    workspace: {
      id: window.workspace?.id ?? 0,
      name: window.workspace?.name ?? "",
    },
    monitor: window.monitor ?? -1,
    pid: window.pid ?? -1,
    x: at[0],
    y: at[1],
    width: size[0],
    height: size[1],
    floating: window.floating ?? false,
    fullscreen: window.fullscreen ?? 0,
  };
}

const SELECTOR_RE = /^(class|title|address|pid|initialClass|initialTitle):/i;

export function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export async function resolveSelector(input: string): Promise<string> {
  const trimmed = input.trim();
  if (!trimmed) {
    throw new HyprlandError("El selector de ventana está vacío");
  }
  if (SELECTOR_RE.test(trimmed)) {
    return trimmed;
  }

  const windows = await getWindows();
  const needle = trimmed.toLowerCase();
  const matches = windows.filter((window) => {
    const className = (window.class ?? "").toLowerCase();
    const title = (window.title ?? "").toLowerCase();
    return className.includes(needle) || title.includes(needle);
  });

  if (matches.length === 1) {
    return `address:${matches[0].address}`;
  }
  if (matches.length === 0) {
    throw new HyprlandError(`No hay ventanas que coincidan con "${input}"`);
  }

  const lines = matches
    .map(
      (window) =>
        `  ${window.class ?? "?"} | ${window.title ?? "?"} | ${window.address}`,
    )
    .join("\n");
  throw new HyprlandError(
    `Selector ambiguo "${input}". Coincidencias:\n${lines}\nUsa class:, title: o address:.`,
  );
}

export function buildSelector(input: {
  selector?: string;
  class?: string;
  title?: string;
  address?: string;
}): string {
  if (input.selector?.trim()) {
    return input.selector.trim();
  }
  if (input.address?.trim()) {
    return `address:${input.address.trim()}`;
  }
  if (input.class?.trim()) {
    return `class:^${escapeRegex(input.class.trim())}$`;
  }
  if (input.title?.trim()) {
    return `title:${input.title.trim()}`;
  }
  throw new HyprlandError(
    "Falta un selector de ventana (selector, class, title o address)",
  );
}

function luaString(value: string): string {
  return JSON.stringify(value);
}

async function dispatch(expression: string): Promise<void> {
  await hyprctl(["dispatch", expression]);
}

export async function focusWindow(selector: string): Promise<string> {
  const resolved = await resolveSelector(selector);
  const windows = await getWindows();
  let target: HyprWindow | undefined;
  if (resolved.startsWith("address:")) {
    const address = resolved.slice("address:".length);
    target = windows.find((window) => window.address === address);
  } else if (resolved.startsWith("class:")) {
    const pattern = resolved.slice("class:".length).replace(/^\^|\$$/g, "").toLowerCase();
    target = windows.find((window) => (window.class ?? "").toLowerCase() === pattern);
  } else if (resolved.startsWith("title:")) {
    const needle = resolved.slice("title:".length).toLowerCase();
    target = windows.find((window) => (window.title ?? "").toLowerCase().includes(needle));
  }
  // focuswindow does not switch workspaces on Hyprland. Without this, opening
  // a browser on another workspace left the agent inspecting the previous app.
  if (target?.workspace?.id && target.workspace.id > 0) {
    await switchWorkspace(target.workspace.id);
  }
  if (await supportsLua()) {
    await dispatch(`hl.dsp.focus({ window = ${luaString(resolved)} })`);
  } else {
    await hyprctl(["dispatch", "focuswindow", resolved]);
  }
  return resolved;
}

export async function closeWindow(selector?: string): Promise<string | null> {
  let resolved: string | null = null;
  if (selector?.trim()) {
    resolved = await focusWindow(selector);
  }
  if (await supportsLua()) {
    await dispatch("hl.dsp.window.close()");
  } else {
    await hyprctl(["dispatch", "killactive"]);
  }
  return resolved;
}

export async function switchWorkspace(
  workspace: number | string,
): Promise<string> {
  const value = typeof workspace === "number" ? String(workspace) : workspace.trim();
  if (!/^(next|prev|e[+-]\d+|\d+)$/.test(value)) {
    throw new HyprlandError(`Escritorio inválido: ${value}`);
  }
  const target = value === "next" ? "e+1" : value === "prev" ? "e-1" : value;

  if (await supportsLua()) {
    const literal = /^\d+$/.test(target) ? target : luaString(target);
    await dispatch(`hl.dsp.focus({ workspace = ${literal} })`);
  } else {
    await hyprctl(["dispatch", "workspace", target]);
  }
  return target;
}

export async function moveWindow(
  workspace: number,
  selector?: string,
  follow = false,
): Promise<void> {
  if (!Number.isInteger(workspace) || workspace < 1) {
    throw new HyprlandError(`Escritorio inválido: ${workspace}`);
  }
  if (selector?.trim()) {
    await focusWindow(selector);
  }

  if (await supportsLua()) {
    await dispatch(
      `hl.dsp.window.move({ workspace = ${workspace}, follow = ${
        follow ? "true" : "false"
      } })`,
    );
  } else {
    await hyprctl([
      "dispatch",
      follow ? "movetoworkspace" : "movetoworkspacesilent",
      String(workspace),
    ]);
  }
}

export async function doctor(): Promise<DoctorReport> {
  const checks: DoctorCheck[] = [];

  const wayland = process.env.WAYLAND_DISPLAY ?? "";
  checks.push({
    name: "WAYLAND_DISPLAY",
    ok: wayland.length > 0,
    detail: wayland || "no definido",
  });

  const signature = process.env.HYPRLAND_INSTANCE_SIGNATURE ?? "";
  checks.push({
    name: "HYPRLAND_INSTANCE_SIGNATURE",
    ok: signature.length > 0,
    detail: signature || "no definido",
  });

  let version: Awaited<ReturnType<typeof getVersion>> | null = null;
  try {
    version = await getVersion();
    checks.push({ name: "hyprctl", ok: true, detail: version.raw });
    checks.push({
      name: "modo de configuración",
      ok: true,
      detail: version.lua ? "Lua (0.55 o superior)" : "clásico",
    });
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : String(error);
    checks.push({ name: "hyprctl", ok: false, detail: message });
  }

  try {
    const monitors = await getMonitors();
    checks.push({
      name: "monitores",
      ok: monitors.length > 0,
      detail: `${monitors.length} conectados`,
    });
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : String(error);
    checks.push({ name: "monitores", ok: false, detail: message });
  }

  try {
    const windows = await getWindows();
    checks.push({
      name: "ventanas",
      ok: true,
      detail: `${windows.length} abiertas`,
    });
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : String(error);
    checks.push({ name: "ventanas", ok: false, detail: message });
  }

  try {
    const grim = (await runCommand("which", ["grim"])).trim();
    checks.push({ name: "grim", ok: true, detail: grim });
  } catch {
    checks.push({ name: "grim", ok: false, detail: "no encontrado en PATH" });
  }

  try {
    const apps = await loadApps();
    checks.push({
      name: "aplicaciones permitidas",
      ok: Object.keys(apps).length > 0,
      detail: `${Object.keys(apps).length} configuradas`,
    });
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : String(error);
    checks.push({ name: "aplicaciones permitidas", ok: false, detail: message });
  }

  return {
    ok: checks.every((check) => check.ok),
    checks,
  };
}

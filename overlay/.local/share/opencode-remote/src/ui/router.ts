import { createRequire } from "node:module";
import { existsSync } from "node:fs";
import {
  getActiveWindow,
  getMonitors,
  getVersion,
  getWindows,
  normalizeWindow,
  focusWindow,
  runCommand,
} from "../core/hyprland.js";
import type { NormalizedWindow } from "../core/types.js";
import { openApp as openAppCore } from "../core/apps.js";
import { AtspiClient, BridgeError } from "./atspi-client.js";
import { BrowserManager } from "./browser.js";
import { HyprEvents } from "./hypr-events.js";
import { Metrics } from "./metrics.js";
import { captureVisual } from "./visual.js";
import type {
  NativeActionResult,
  UiActionStep,
  UiChangeEvent,
  UiDoctorCheck,
  UiDoctorReport,
  UiElement,
  UiRoute,
  UiSnapshot,
  UiState,
  UiStepResult,
  UiTarget,
  VisualCapture,
} from "./types.js";

const CACHE_TTL_MS = 1500;
const require = createRequire(import.meta.url);

const BROWSER_CLASS_HINTS = [
  "firefox",
  "librewolf",
  "chromium",
  "chrome",
  "google-chrome",
  "brave",
  "edge",
  "vivaldi",
  "opera",
  "zen",
];

function isBrowserClass(value: string): boolean {
  const normalized = value.toLowerCase();
  return BROWSER_CLASS_HINTS.some((hint) => normalized.includes(hint));
}

function sameApp(name: string, window: NormalizedWindow): boolean {
  const app = name.toLowerCase();
  const cls = window.class.toLowerCase();
  const aliases: Record<string, string[]> = {
    firefox: ["firefox", "librewolf"],
    chromium: ["chromium", "chrome", "google-chrome"],
    "google-chrome": ["google-chrome", "chrome", "chromium"],
    nautilus: ["nautilus", "org.gnome.nautilus"],
    code: ["code", "visual studio code"],
  };
  return (aliases[app] ?? [app]).some((hint) => cls.includes(hint));
}

const SENSITIVE =
  /\b(delete|eliminar|borrar|remove|quitar|purchase|comprar|pay|pagar|publish|publicar|send|enviar|confirm|confirmar|transfer|transferir|close|cerrar|drop|truncate)\b/i;

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, ms);
    timer.unref?.();
  });
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function errorCode(error: unknown): string {
  if (error instanceof BridgeError) return error.code;
  return "ui_error";
}

function sensitiveName(name: string, role = ""): boolean {
  return SENSITIVE.test(name) || SENSITIVE.test(role);
}

function batchElement(element: UiElement): UiElement {
  return {
    ref: element.ref,
    role: element.role,
    name: element.name,
    ...(element.value !== undefined ? { value: element.value } : {}),
    ...(element.checked !== undefined ? { checked: element.checked } : {}),
    ...(element.disabled !== undefined ? { disabled: element.disabled } : {}),
  };
}

const KEEP_STATES = new Set(["checked", "selected", "focused", "expanded", "editable", "defunct"]);

function compactText(value: unknown, cap = 160): string {
  return String(value ?? "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, cap);
}

function compactNativeElement(element: UiElement, sid: string): UiElement {
  const states = (element.states ?? []).filter((state) => KEEP_STATES.has(state));
  const disabled =
    element.disabled === true ||
    (element.states !== undefined &&
      !element.states.includes("sensitive") &&
      !["window", "frame", "label", "document web"].includes(element.role));
  const value =
    typeof element.value === "string" ? compactText(element.value) : element.value;
  return {
    ref: `a${sid}:${element.ref}`,
    role: element.role,
    name: compactText(element.name),
    ...(element.label ? { label: compactText(element.label) } : {}),
    ...(value !== undefined ? { value } : {}),
    ...(element.text ? { text: compactText(element.text, 240) } : {}),
    ...(states.length > 0 ? { states } : {}),
    ...(disabled ? { disabled: true } : {}),
    ...(element.checked !== undefined ? { checked: element.checked } : {}),
  };
}

export class UiRouter {
  readonly hyprEvents: HyprEvents;
  readonly atspi: AtspiClient;
  readonly browser: BrowserManager;
  readonly metrics = new Metrics();

  private generation = 1;
  private cache = new Map<string, { at: number; value: UiSnapshot }>();
  private lastReason = "";
  private preferredTarget: UiTarget = "active";

  constructor() {
    this.hyprEvents = new HyprEvents((reason) => this.invalidate(reason));
    this.browser = new BrowserManager((reason) => this.invalidate(`browser:${reason}`));
    this.atspi = new AtspiClient();
  }

  start(): void {
    this.hyprEvents.start();
  }

  async stop(): Promise<void> {
    this.hyprEvents.stop();
    await Promise.allSettled([this.atspi.close(), this.browser.close()]);
  }

  invalidate(reason: string): void {
    this.lastReason = reason;
    this.generation += 1;
    this.cache.clear();
  }

  currentGeneration(): number {
    return this.generation;
  }

  private cacheGet(key: string): UiSnapshot | null {
    const entry = this.cache.get(key);
    if (!entry) return null;
    if (Date.now() - entry.at > CACHE_TTL_MS) {
      this.cache.delete(key);
      return null;
    }
    this.metrics.cacheHit();
    return { ...entry.value, cached: true };
  }

  private cacheSet(key: string, value: UiSnapshot): void {
    const copy = { ...value };
    delete copy.cached;
    delete copy.ms;
    this.cache.set(key, { at: Date.now(), value: copy });
  }

  async activeWindow(): Promise<NormalizedWindow | null> {
    const active = await getActiveWindow();
    return active ? normalizeWindow(active) : null;
  }

  async resolveWindow(input: { window?: string; target?: UiTarget }): Promise<NormalizedWindow> {
    if (input.window?.trim()) {
      const raw = input.window.trim();
      const windows = (await getWindows()).map(normalizeWindow);
      let matches: NormalizedWindow[] = [];
      if (raw.startsWith("address:")) {
        const address = raw.slice("address:".length);
        matches = windows.filter((window) => window.address === address);
      } else if (raw.startsWith("pid:")) {
        const pid = Number(raw.slice("pid:".length));
        matches = windows.filter((window) => window.pid === pid);
      } else if (raw.startsWith("class:")) {
        const needle = raw
          .slice("class:".length)
          .replace(/^\^|\$$/g, "")
          .toLowerCase();
        matches = windows.filter((window) => window.class.toLowerCase() === needle);
      } else if (raw.startsWith("title:")) {
        const needle = raw.slice("title:".length).toLowerCase();
        matches = windows.filter((window) => window.title.toLowerCase().includes(needle));
      } else {
        const needle = raw.toLowerCase();
        matches = windows.filter(
          (window) =>
            window.class.toLowerCase().includes(needle) ||
            window.title.toLowerCase().includes(needle),
        );
      }
      if (matches.length === 0) {
        throw new BridgeError("window_not_found", `No hay ventanas que coincidan con "${raw}"`);
      }
      if (matches.length > 1) {
        const lines = matches
          .map((window) => `${window.class} | ${window.title} | ${window.address}`)
          .join("\n");
        throw new BridgeError(
          "ambiguous_window",
          `Selector ambiguo "${raw}". Coincidencias:\n${lines}`,
        );
      }
      return matches[0];
    }
    const active = await this.activeWindow();
    if (!active) {
      throw new BridgeError("no_active_window", "No hay ventana activa");
    }
    return active;
  }

  private async routeFor(window: NormalizedWindow): Promise<UiRoute> {
    if (await this.browser.isManagedWindow(window)) return "web";
    return "atspi";
  }

  async describeWindow(window: NormalizedWindow): Promise<{
    window: NormalizedWindow;
    route: UiRoute;
    generation: number;
  }> {
    return {
      window,
      route: await this.routeFor(window),
      generation: this.generation,
    };
  }

  async inspect(options: {
    target?: UiTarget;
    window?: string;
    maxElements?: number;
    maxDepth?: number;
    includeText?: boolean;
    refresh?: boolean;
    mode?: "interactive" | "aria" | "all";
    scope?: "auto" | "content" | "chrome" | "all";
  } = {}): Promise<UiSnapshot> {
    const started = Date.now();
    const target = options.target ?? "active";
    const maxElements = Math.min(Math.max(options.maxElements ?? 30, 1), 120);
    const maxDepth = Math.min(Math.max(options.maxDepth ?? 16, 1), 24);
    const includeText = options.includeText ?? false;
    const mode = options.mode ?? "interactive";
    const scope = options.scope ?? "auto";

    let window: NormalizedWindow | undefined;
    if (target !== "browser") {
      window = await this.resolveWindow({ window: options.window, target });
    }
    const route = target === "browser" ? "web" : await this.routeFor(window as NormalizedWindow);
    this.preferredTarget = route === "web" ? "browser" : "active";

    if (route === "web") {
      const key = `web:${maxElements}:${includeText}:${mode}:${this.generation}`;
      if (!options.refresh) {
        const cached = this.cacheGet(key);
        if (cached) return { ...cached, ms: Date.now() - started };
      }
      if (mode === "aria") {
        const aria = await this.browser.ariaSnapshot();
        const tabs = await this.browser.tabs();
        const active = tabs.find((tab) => tab.active);
        const snapshot: UiSnapshot = {
          route: "web",
          generation: this.generation,
          ...(window ? { window } : {}),
          browser: {
            tab: active?.seq ?? -1,
            url: active?.url ?? "",
            title: active?.title ?? "",
            tabs: tabs.length,
          },
          elements: [],
          aria,
          hint: "ariaSnapshot de Playwright. Para actuar usa inspect_ui sin mode=aria y sus refs.",
        };
        this.cacheSet(key, snapshot);
        this.metrics.browserScan();
        this.metrics.record(Date.now() - started, true);
        return { ...snapshot, ms: Date.now() - started };
      }
      const result = await this.browser.snapshot({ maxElements, includeText });
      const snapshot: UiSnapshot = {
        route: "web",
        generation: this.generation,
        ...(window ? { window } : {}),
        browser: {
          tab: result.tab,
          url: result.url,
          title: result.title,
          tabs: result.tabs,
        },
        elements: result.elements as UiElement[],
        truncated: result.truncated,
      };
      this.cacheSet(key, snapshot);
      this.metrics.browserScan();
      this.metrics.record(Date.now() - started, true);
      return { ...snapshot, ms: Date.now() - started };
    }

    const active = window as NormalizedWindow;
    const key = `atspi:${active.address}:${active.title}:${maxElements}:${maxDepth}:${includeText}:${mode}:${scope}:${this.generation}`;
    if (!options.refresh) {
      const cached = this.cacheGet(key);
      if (cached) return { ...cached, ms: Date.now() - started };
    }
    try {
      const result = await this.atspi.inspect({
        pid: active.pid,
        window: active.title,
        max_nodes: Math.max(maxElements * 8, 300),
        max_depth: maxDepth,
        max_elements: maxElements,
        include_text: includeText,
        include_context: mode !== "interactive",
        refresh: options.refresh ?? false,
        scope,
      });
      const elements = result.elements.map((element) =>
        compactNativeElement(element as UiElement, result.sid),
      );
      const snapshot: UiSnapshot = {
        route: "atspi",
        generation: this.generation,
        window: active,
        app: { name: result.app.name, pid: result.app.pid, window: result.window },
        elements,
        truncated: result.truncated,
        sid: result.sid,
        ...(elements.length === 0
          ? { hint: "La aplicación no expone elementos interactivos en esta ventana." }
          : {}),
      };
      this.cacheSet(key, snapshot);
      this.metrics.atspiScan();
      this.metrics.record(Date.now() - started, true);
      return { ...snapshot, ms: Date.now() - started };
    } catch (error: unknown) {
      if (errorCode(error) !== "no_accessibility" && errorCode(error) !== "atspi_unavailable") {
        this.metrics.record(Date.now() - started, false);
        throw error;
      }
      const snapshot: UiSnapshot = {
        route: "visual",
        generation: this.generation,
        window: active,
        elements: [],
        hint: `AT-SPI no expone esta aplicación (${errorMessage(error)}). Usa capture_screenshot o inspect_visual_region solo como fallback.`,
      };
      this.metrics.record(Date.now() - started, true);
      return { ...snapshot, ms: Date.now() - started };
    }
  }

  async find(options: {
    target?: UiTarget;
    window?: string;
    name?: string;
    role?: string;
    text?: string;
    value?: string;
    maxResults?: number;
    refresh?: boolean;
    scope?: "auto" | "content" | "chrome" | "all";
  }): Promise<UiSnapshot> {
    const started = Date.now();
    const target = options.target ?? "active";
    const scope = options.scope ?? "auto";
    let window: NormalizedWindow | undefined;
    if (target !== "browser") {
      window = await this.resolveWindow({ window: options.window, target });
    }
    const route = target === "browser" ? "web" : await this.routeFor(window as NormalizedWindow);
    this.preferredTarget = route === "web" ? "browser" : "active";
    const maxResults = Math.min(Math.max(options.maxResults ?? 8, 1), 30);
    const query = [
      options.name ?? "",
      options.role ?? "",
      options.text ?? "",
      options.value ?? "",
      maxResults,
      scope,
    ].join("|");
    const key = `${route}:find:${window?.address ?? "web"}:${query}:${this.generation}`;
    if (!options.refresh) {
      const cached = this.cacheGet(key);
      if (cached) return { ...cached, ms: Date.now() - started };
    }
    try {
      if (route === "web") {
        const result = await this.browser.find({
          name: options.name,
          role: options.role,
          text: options.text,
          value: options.value,
          maxResults,
        });
        const snapshot: UiSnapshot = {
          route: "web",
          generation: this.generation,
          ...(window ? { window } : {}),
          browser: {
            tab: result.tab,
            url: result.url,
            title: result.title,
            tabs: result.tabs,
          },
          elements: result.elements,
          ...(result.elements.length === 0
            ? { hint: "No hay coincidencias en el DOM; prueba name, role o text, o inspect_ui." }
            : {}),
        };
        this.cacheSet(key, snapshot);
        this.metrics.browserScan();
        this.metrics.record(Date.now() - started, true);
        return { ...snapshot, ms: Date.now() - started };
      }

      const active = window as NormalizedWindow;
      const result = await this.atspi.find({
        pid: active.pid,
        window: active.title,
        name: options.name,
        role: options.role,
        text: options.text,
        value: options.value,
        max_results: maxResults,
        max_nodes: 2200,
        max_depth: 16,
        scope,
      });
      const elements = result.matches.map((element) =>
        compactNativeElement(element as UiElement, result.sid),
      );
      const snapshot: UiSnapshot = {
        route: "atspi",
        generation: this.generation,
        window: active,
        app: { name: result.app.name, pid: result.app.pid, window: result.window },
        elements,
        truncated: result.truncated,
        sid: result.sid,
        ...(elements.length === 0
          ? { hint: "No hay coincidencias. Prueba con role/name/text o inspect_ui." }
          : {}),
      };
      this.cacheSet(key, snapshot);
      this.metrics.atspiScan();
      this.metrics.record(Date.now() - started, true);
      return { ...snapshot, ms: Date.now() - started };
    } catch (error: unknown) {
      if (errorCode(error) !== "no_accessibility" && errorCode(error) !== "atspi_unavailable") {
        this.metrics.record(Date.now() - started, false);
        throw error;
      }
      const snapshot: UiSnapshot = {
        route: "visual",
        generation: this.generation,
        ...(window ? { window } : {}),
        elements: [],
        hint: `AT-SPI no está disponible para esta ventana (${errorMessage(error)}). Usa el fallback visual.`,
      };
      this.metrics.record(Date.now() - started, true);
      return { ...snapshot, ms: Date.now() - started };
    }
  }

  private parseNativeRef(ref: string): string {
    const match = /^a([a-z0-9]+):(e\d+)$/.exec(ref);
    if (!match) {
      throw new BridgeError("invalid_ref", `Referencia AT-SPI inválida: ${ref}`);
    }
    if (this.atspi.sessionId && match[1] !== this.atspi.sessionId) {
      throw new BridgeError(
        "stale_ref",
        `La referencia pertenece a otra sesión AT-SPI (${match[1]}). Reinspecciona.`,
      );
    }
    return match[2];
  }

  private async windowForMeta(meta: {
    app?: string;
    pid?: number;
    window?: string;
  }): Promise<NormalizedWindow> {
    const windows = (await getWindows()).map(normalizeWindow);
    const pid = typeof meta.pid === "number" ? meta.pid : -1;
    const title = (meta.window ?? "").toLowerCase();
    let match = windows.find(
      (window) => window.pid === pid && title && window.title.toLowerCase() === title,
    );
    if (!match && title) {
      match = windows.find(
        (window) =>
          window.pid === pid &&
          (window.title.toLowerCase().includes(title) ||
            title.includes(window.title.toLowerCase())),
      );
    }
    if (!match) {
      const byPid = windows.filter((window) => window.pid === pid);
      if (byPid.length === 1) match = byPid[0];
    }
    if (!match && meta.app) {
      const app = meta.app.toLowerCase();
      const byName = windows.filter(
        (window) => window.class.toLowerCase() === app || app.includes(window.class.toLowerCase()),
      );
      if (byName.length === 1) match = byName[0];
    }
    if (!match) {
      throw new BridgeError(
        "stale_ref",
        `La ventana de ${meta.app ?? "la aplicación"} (${meta.window ?? "sin título"}) ya no existe. Reinspecciona.`,
      );
    }
    return match;
  }

  private async ensureNativeWindow(meta: {
    app?: string;
    pid?: number;
    window?: string;
  }): Promise<NormalizedWindow> {
    const window = await this.windowForMeta(meta);
    const active = await this.activeWindow();
    if (active?.address !== window.address) {
      await focusWindow(`address:${window.address}`);
      await sleep(60);
      const after = await this.activeWindow();
      if (after?.address !== window.address) {
        throw new BridgeError(
          "focus_failed",
          `No se pudo enfocar ${window.class}: ${window.title}`,
        );
      }
    }
    return window;
  }

  private async nativeState(ref: string): Promise<UiState> {
    const sidecarRef = this.parseNativeRef(ref);
    const result = await this.atspi.state(sidecarRef);
    const element = result.element;
    await this.windowForMeta(element);
    return {
      ref,
      role: element.role,
      name: element.name,
      label: element.label,
      value: element.value,
      states: element.states,
      actions: element.actions,
      text: element.text,
      app: element.app,
      window: element.window,
      pid: element.pid,
    };
  }

  async getState(ref: string): Promise<UiState & { route: UiRoute; generation: number }> {
    if (ref.startsWith("w")) {
      const state = await this.browser.state(ref);
      return { ...state, route: "web", generation: this.generation };
    }
    if (ref.startsWith("a")) {
      const state = await this.nativeState(ref);
      return { ...state, route: "atspi", generation: this.generation };
    }
    throw new BridgeError("invalid_ref", `Referencia desconocida: ${ref}`);
  }

  async click(
    ref: string,
    options: { action?: string; confirm?: boolean } = {},
  ): Promise<{
    ok: boolean;
    route: UiRoute;
    ref: string;
    action: string;
    verified?: boolean | null;
    window?: string;
  }> {
    const started = Date.now();
    try {
      this.preferredTarget = ref.startsWith("w") ? "browser" : "active";
      if (ref.startsWith("w")) {
        const state = await this.browser.state(ref);
        if (!options.confirm && sensitiveName(state.name || state.label || "")) {
          throw new BridgeError(
            "confirmation_required",
            `La acción sobre "${state.name}" parece sensible. Repite con confirm:true.`,
          );
        }
        const result = await this.browser.click(ref);
        this.metrics.action();
        this.cache.clear();
        this.metrics.record(Date.now() - started, true);
        return { ok: true, route: "web", ref, action: result.action };
      }
      if (!ref.startsWith("a")) {
        throw new BridgeError("invalid_ref", `Referencia desconocida: ${ref}`);
      }
      const sidecarRef = this.parseNativeRef(ref);
      const state = await this.nativeState(ref);
      const name = state.name || state.label || "";
      if (!options.confirm && sensitiveName(name, state.role)) {
        throw new BridgeError(
          "confirmation_required",
          `La acción sobre "${name}" parece sensible. Repite con confirm:true.`,
        );
      }
      if (options.action === "window.close" && !options.confirm) {
        throw new BridgeError(
          "confirmation_required",
          "Cerrar una ventana requiere confirm:true.",
        );
      }
      const window = await this.ensureNativeWindow({
        app: state.app,
        pid: state.pid,
        window: state.window,
      });
      const role = state.role;
      if (["checkbox", "radio", "switch"].includes(role) && !options.action) {
        const before = state.value;
        await this.atspi.press(sidecarRef, ["space"]);
        const after = await this.atspi.state(sidecarRef);
        this.metrics.action();
        this.cache.clear();
        this.metrics.record(Date.now() - started, true);
        return {
          ok: true,
          route: "atspi",
          ref,
          action: "keyboard.space",
          verified: String(before) !== String(after.element.value),
          window: `${window.class}: ${window.title}`,
        };
      }
      let actionResult: NativeActionResult;
      try {
        actionResult = await this.atspi.act(sidecarRef, options.action);
      } catch (error: unknown) {
        if (errorCode(error) === "no_action") {
          try {
            await this.atspi.press(sidecarRef, ["Return"]);
            this.metrics.action();
            this.cache.clear();
            this.metrics.record(Date.now() - started, true);
            return {
              ok: true,
              route: "atspi",
              ref,
              action: "keyboard.Return",
              verified: null,
              window: `${window.class}: ${window.title}`,
            };
          } catch {
            // Preserve the original no_action error below.
          }
        }
        throw error;
      }
      this.metrics.action();
      this.cache.clear();
      this.metrics.record(Date.now() - started, true);
      return {
        ok: true,
        route: "atspi",
        ref,
        action: actionResult.action ?? options.action ?? "click",
        verified: actionResult.verified ?? null,
        window: `${window.class}: ${window.title}`,
      };
    } catch (error: unknown) {
      this.metrics.record(Date.now() - started, false);
      throw error;
    }
  }

  async type(
    ref: string,
    text: string,
    options: { replace?: boolean } = {},
  ): Promise<{
    ok: boolean;
    route: UiRoute;
    ref: string;
    value: unknown;
    verified: boolean | null;
  }> {
    const started = Date.now();
    try {
      this.preferredTarget = ref.startsWith("w") ? "browser" : "active";
      if (ref.startsWith("w")) {
        const result = await this.browser.type(ref, text, options.replace ?? true);
        this.metrics.action();
        this.cache.clear();
        this.metrics.record(Date.now() - started, true);
        return { ok: true, route: "web", ref, value: result.value, verified: result.verified };
      }
      const sidecarRef = this.parseNativeRef(ref);
      const state = await this.nativeState(ref);
      await this.ensureNativeWindow({ app: state.app, pid: state.pid, window: state.window });
      if (["slider", "spin button"].includes(state.role) && text.trim() !== "" && Number.isFinite(Number(text))) {
        const result = await this.atspi.setValue(sidecarRef, Number(text));
        this.metrics.action();
        this.cache.clear();
        this.metrics.record(Date.now() - started, true);
        return {
          ok: true,
          route: "atspi",
          ref,
          value: result.after,
          verified: result.verified ?? null,
        };
      }
      const result = await this.atspi.type(sidecarRef, text, options.replace ?? true);
      const secret = /password|contraseña/i.test(`${state.name} ${state.label ?? ""}`);
      this.metrics.action();
      this.cache.clear();
      this.metrics.record(Date.now() - started, true);
      return {
        ok: true,
        route: "atspi",
        ref,
        value: secret && result.after ? "***" : result.after,
        verified: result.verified ?? null,
      };
    } catch (error: unknown) {
      this.metrics.record(Date.now() - started, false);
      throw error;
    }
  }

  async select(
    ref: string,
    option: string | undefined,
    optionIndex: number | undefined,
  ): Promise<{
    ok: boolean;
    route: UiRoute;
    ref: string;
    value: unknown;
    verified: boolean | null;
  }> {
    const started = Date.now();
    try {
      this.preferredTarget = ref.startsWith("w") ? "browser" : "active";
      if (ref.startsWith("w")) {
        const result = await this.browser.select(ref, option, optionIndex);
        this.metrics.action();
        this.cache.clear();
        this.metrics.record(Date.now() - started, true);
        return {
          ok: true,
          route: "web",
          ref,
          value: result.label || result.value,
          verified: result.verified,
        };
      }
      const sidecarRef = this.parseNativeRef(ref);
      const state = await this.nativeState(ref);
      await this.ensureNativeWindow({ app: state.app, pid: state.pid, window: state.window });
      const result = await this.atspi.select(sidecarRef, option, optionIndex);
      this.metrics.action();
      this.cache.clear();
      this.metrics.record(Date.now() - started, true);
      return {
        ok: true,
        route: "atspi",
        ref,
        value: result.after,
        verified: result.verified ?? null,
      };
    } catch (error: unknown) {
      this.metrics.record(Date.now() - started, false);
      throw error;
    }
  }

  async scroll(
    ref: string | undefined,
    direction: string,
    amount: number,
    target: UiTarget = "active",
  ): Promise<{ ok: boolean; route: UiRoute; ref?: string; detail: unknown }> {
    const started = Date.now();
    try {
      if (
        target === "browser" ||
        ref?.startsWith("w") ||
        (!ref && target === "active" && (await this.activeWindow()) && (await this.isActiveWeb()))
      ) {
        const result = await this.browser.scroll(ref, direction, amount);
        this.metrics.action();
        this.metrics.record(Date.now() - started, true);
        return { ok: true, route: "web", ref, detail: result };
      }
      let sidecarRef: string | undefined;
      if (ref) {
        sidecarRef = this.parseNativeRef(ref);
        const state = await this.nativeState(ref);
        await this.ensureNativeWindow({ app: state.app, pid: state.pid, window: state.window });
      } else {
        const window = await this.resolveWindow({});
        if ((await this.routeFor(window)) === "web") {
          const result = await this.browser.scroll(undefined, direction, amount);
          this.metrics.action();
          this.metrics.record(Date.now() - started, true);
          return { ok: true, route: "web", detail: result };
        }
      }
      const result = await this.atspi.scroll(sidecarRef, direction, amount);
      this.metrics.action();
      this.metrics.record(Date.now() - started, true);
      return { ok: true, route: "atspi", ref, detail: result };
    } catch (error: unknown) {
      this.metrics.record(Date.now() - started, false);
      throw error;
    }
  }

  private async isActiveWeb(): Promise<boolean> {
    const active = await this.activeWindow();
    if (!active) return false;
    return (await this.routeFor(active)) === "web";
  }

  async press(ref: string | undefined, key: string): Promise<{ ok: boolean; route: UiRoute }> {
    const started = Date.now();
    try {
      if (ref?.startsWith("w") || (!ref && (await this.isActiveWeb()))) {
        await this.browser.press(ref, key);
        this.metrics.record(Date.now() - started, true);
        return { ok: true, route: "web" };
      }
      let sidecarRef: string | undefined;
      if (ref) {
        sidecarRef = this.parseNativeRef(ref);
        const state = await this.nativeState(ref);
        await this.ensureNativeWindow({ app: state.app, pid: state.pid, window: state.window });
      }
      await this.atspi.press(sidecarRef, [key]);
      this.metrics.record(Date.now() - started, true);
      return { ok: true, route: "atspi" };
    } catch (error: unknown) {
      this.metrics.record(Date.now() - started, false);
      throw error;
    }
  }

  async navigateWeb(
    url: string,
    newTab = false,
  ): Promise<{ tab: number; tabs: number; url: string; title: string }> {
    const result = await this.browser.navigate(url, newTab);
    this.preferredTarget = "browser";
    this.invalidate(`navigate:${url}`);
    return result;
  }

  private validateUrl(url: string): string {
    let parsed: URL;
    try {
      parsed = new URL(url);
    } catch {
      throw new BridgeError("invalid_url", `URL inválida: ${url}`);
    }
    if (!["http:", "https:"].includes(parsed.protocol)) {
      throw new BridgeError(
        "blocked_url",
        `Protocolo no permitido: ${parsed.protocol}. Usa http o https.`,
      );
    }
    return parsed.toString();
  }

  async navigateNative(
    url: string,
    options: { newTab?: boolean; window?: string } = {},
  ): Promise<{
    url: string;
    title: string;
    changed: boolean;
    route: UiRoute;
    window: NormalizedWindow;
  }> {
    const targetUrl = this.validateUrl(url);
    const window = options.window
      ? await this.resolveWindow({ window: options.window })
      : await this.activeWindow();
    if (!window) {
      throw new BridgeError("no_active_window", "No hay una ventana activa para navegar");
    }
    if (!isBrowserClass(window.class)) {
      throw new BridgeError(
        "not_browser",
        `La ventana activa no es un navegador (${window.class}). Usa open_app firefox primero.`,
      );
    }
    await focusWindow(`address:${window.address}`);
    await sleep(60);
    const beforeTitle = window.title;
    await this.atspi.navigate(targetUrl, options.newTab ?? false);
    this.invalidate(`navigate-native:${targetUrl}`);

    const started = Date.now();
    let current = window;
    let changed = false;
    if (options.newTab) await sleep(450);
    while (Date.now() - started < 2500) {
      await sleep(180);
      const windows = (await getWindows()).map(normalizeWindow);
      const next =
        windows.find((candidate) => candidate.address === window.address) ??
        windows.find(
          (candidate) => candidate.pid === window.pid && isBrowserClass(candidate.class),
        );
      if (!next) break;
      current = next;
      const title = next.title.toLowerCase();
      const newTabTitle =
        title.includes("new tab") ||
        title.includes("nueva pestaña") ||
        title.includes("nueva tab");
      if (next.title !== beforeTitle && !newTabTitle) {
        changed = true;
        break;
      }
    }
    if (!changed) await sleep(250);
    this.preferredTarget = "active";
    return {
      url: targetUrl,
      title: current.title,
      changed,
      route: "atspi",
      window: current,
    };
  }

  async getUrl(
    options: { target?: UiTarget; window?: string } = {},
  ): Promise<{
    url: string;
    route: UiRoute;
    method: string;
    title?: string;
    window?: NormalizedWindow;
  }> {
    const target = options.target ?? this.preferredTarget;
    if (target === "browser" || (target === "active" && (await this.isActiveWeb()))) {
      const current = await this.browser.currentUrl();
      return { url: current.url, route: "web", method: "playwright", title: current.title };
    }
    const window = options.window
      ? await this.resolveWindow({ window: options.window })
      : await this.activeWindow();
    if (!window) {
      throw new BridgeError("no_active_window", "No hay una ventana activa");
    }
    if (!isBrowserClass(window.class)) {
      throw new BridgeError(
        "not_browser",
        `La ventana activa no es un navegador (${window.class})`,
      );
    }
    await focusWindow(`address:${window.address}`);
    await sleep(60);
    const result = await this.atspi.url({
      pid: window.pid,
      window: window.title,
    });
    return {
      url: result.url,
      route: "atspi",
      method: result.method,
      title: window.title,
      window,
    };
  }

  async openApp(
    name: string,
    url?: string,
  ): Promise<{
    app: string;
    pid: number;
    command: string[];
    window: NormalizedWindow | null;
  }> {
    const targetUrl = url ? this.validateUrl(url) : undefined;
    const result = await openAppCore(name, targetUrl ? [targetUrl] : []);
    let window: NormalizedWindow | null = null;
    const deadline = Date.now() + 8000;
    while (Date.now() < deadline) {
      await sleep(200);
      const windows = (await getWindows()).map(normalizeWindow);
      window = windows.find((candidate) => sameApp(name, candidate)) ?? null;
      if (window) break;
    }
    if (window) {
      await focusWindow(`address:${window.address}`).catch(() => {});
      await sleep(80);
    }
    return { app: name, pid: result.pid, command: result.command, window };
  }

  async selectTab(index: number): Promise<{ tab: number; url: string; title: string }> {
    const result = await this.browser.selectTab(index);
    this.invalidate(`selecttab:${index}`);
    return result;
  }

  async newTab(url?: string): Promise<{ tab: number; tabs: number; url: string; title: string }> {
    const result = await this.browser.newTab(url);
    this.invalidate("newtab");
    return result;
  }

  async closeTab(index: number): Promise<{ closed: number; tabs: number }> {
    const result = await this.browser.closeTab(index);
    this.invalidate(`closetab:${index}`);
    return result;
  }

  async changes(options: { since?: number; waitMs?: number; limit?: number } = {}): Promise<{
    events: UiChangeEvent[];
    cursor: number;
    generation: number;
    waited_ms: number;
  }> {
    const since = options.since ?? 0;
    const waitMs = Math.min(Math.max(options.waitMs ?? 0, 0), 5000);
    const collect = (): UiChangeEvent[] => {
      const merged = [...this.hyprEvents.changesSince(0, 200), ...this.browser.changesSince(0, 200)]
        .filter((event) => event.at > since)
        .sort((a, b) => a.at - b.at);
      return merged.slice(-(options.limit ?? 30));
    };
    let events = collect();
    if (events.length === 0 && waitMs > 0) {
      const started = Date.now();
      await Promise.race([
        this.hyprEvents.waitForChange(since, waitMs),
        this.browser.waitForChange(since, waitMs),
        sleep(waitMs),
      ]);
      events = collect();
      return {
        events,
        cursor: Date.now(),
        generation: this.generation,
        waited_ms: Date.now() - started,
      };
    }
    return {
      events,
      cursor: Date.now(),
      generation: this.generation,
      waited_ms: 0,
    };
  }

  async capture(options: {
    path?: string;
    window?: string;
    region?: { x: number; y: number; width: number; height: number };
    maxDimension?: number;
  }): Promise<VisualCapture> {
    const started = Date.now();
    try {
      const result = await captureVisual({ ...options, ocr: false });
      this.metrics.screenshot();
      this.metrics.record(Date.now() - started, true);
      return result;
    } catch (error: unknown) {
      this.metrics.record(Date.now() - started, false);
      throw error;
    }
  }

  async inspectVisual(options: {
    path?: string;
    window?: string;
    region?: { x: number; y: number; width: number; height: number };
    maxDimension?: number;
    ocr?: boolean;
  }): Promise<VisualCapture> {
    const started = Date.now();
    try {
      const result = await captureVisual({ ...options, ocr: options.ocr ?? false });
      this.metrics.screenshot();
      this.metrics.record(Date.now() - started, true);
      return result;
    } catch (error: unknown) {
      this.metrics.record(Date.now() - started, false);
      throw error;
    }
  }

  private async waitForText(
    text: string,
    timeoutMs: number,
    target: UiTarget = "active",
  ): Promise<{ found: boolean; route: UiRoute; url?: string; title?: string }> {
    const effective = Math.min(Math.max(timeoutMs, 100), 10_000);
    if (target === "browser" || (target === "active" && (await this.isActiveWeb()))) {
      const result = await this.browser.waitForText(text, effective);
      return { found: result.found, route: "web", url: result.url, title: result.title };
    }
    const deadline = Date.now() + effective;
    while (Date.now() < deadline) {
      // Force a fresh scan: the inspection cache is 1.5 s and would hide the
      // text that appeared right after the click.
      const snapshot = await this.find({ text, target, maxResults: 3, refresh: true });
      if (snapshot.elements.length > 0) {
        return { found: true, route: snapshot.route };
      }
      await sleep(Math.min(250, Math.max(50, deadline - Date.now())));
    }
    return { found: false, route: "atspi" };
  }

  private async assertText(
    text: string,
    target: UiTarget = "active",
    timeoutMs = 0,
  ): Promise<{ found: boolean; route: UiRoute }> {
    if (timeoutMs > 0) {
      const waited = await this.waitForText(text, timeoutMs, target);
      if (waited.found) return { found: true, route: waited.route };
    }
    if (target === "browser" || (target === "active" && (await this.isActiveWeb()))) {
      return { found: await this.browser.textIncludes(text), route: "web" };
    }
    const snapshot = await this.find({ text, target, maxResults: 3 });
    return { found: snapshot.elements.length > 0, route: snapshot.route };
  }

  async execute(options: {
    actions: UiActionStep[];
    stopOnError?: boolean;
    confirmSensitive?: boolean;
    maxSteps?: number;
  }): Promise<{
    ok: boolean;
    steps: UiStepResult[];
    ms: number;
  }> {
    const started = Date.now();
    const maxSteps = Math.min(Math.max(options.maxSteps ?? 20, 1), 40);
    const stopOnError = options.stopOnError ?? true;
    const steps: UiStepResult[] = [];
    let lastRef: string | undefined;
    let routeHint: UiTarget = this.preferredTarget;
    for (let index = 0; index < Math.min(options.actions.length, maxSteps); index += 1) {
      const step = options.actions[index];
      const stepStarted = Date.now();
      try {
        const op = String(step.op ?? "");
        let result: UiStepResult = { index, op, ok: true, ms: 0 };
        switch (op) {
          case "navigate": {
            const explicitTarget = step.target as UiTarget | undefined;
            const windowSelector = typeof step.window === "string" ? step.window : undefined;
            const active = await this.activeWindow().catch(() => null);
            const managedActive = active
              ? await this.browser.isManagedWindow(active).catch(() => false)
              : false;
            const useManaged =
              explicitTarget === "browser" ||
              (explicitTarget !== "active" && !windowSelector && managedActive);
            if (useManaged) {
              const nav = await this.navigateWeb(String(step.url ?? ""), Boolean(step.new_tab));
              routeHint = "browser";
              result = { ...result, route: "web", ...nav };
            } else {
              const nav = await this.navigateNative(String(step.url ?? ""), {
                newTab: Boolean(step.new_tab),
                window: windowSelector,
              });
              routeHint = "active";
              result = {
                ...result,
                route: "atspi",
                url: nav.url,
                title: nav.title,
                window: `${nav.window.class}: ${nav.window.title}`,
              };
            }
            break;
          }
          case "open_app": {
            const opened = await this.openApp(
              String(step.app ?? step.name ?? ""),
              typeof step.url === "string" ? step.url : undefined,
            );
            routeHint =
              opened.window && isBrowserClass(opened.window.class) ? "active" : routeHint;
            result = {
              ...result,
              route: opened.window ? "atspi" : result.route,
              app: opened.app,
              pid: opened.pid,
              window: opened.window?.title,
            };
            break;
          }
          case "get_url": {
            const got = await this.getUrl({
              target:
                (step.target as UiTarget | undefined) ??
                (routeHint === "browser" ? "browser" : "active"),
              window: typeof step.window === "string" ? step.window : undefined,
            });
            routeHint = got.route === "web" ? "browser" : "active";
            result = {
              ...result,
              route: got.route,
              url: got.url,
              title: got.title,
              method: got.method,
              window: got.window ? `${got.window.class}: ${got.window.title}` : undefined,
            };
            break;
          }
          case "new_tab": {
            const active = await this.activeWindow().catch(() => null);
            const managedActive = active
              ? await this.browser.isManagedWindow(active).catch(() => false)
              : false;
            if (active && !managedActive && isBrowserClass(active.class)) {
              await this.press(undefined, "ctrl+t");
              routeHint = "active";
              result = { ...result, route: "atspi", window: `${active.class}: ${active.title}` };
            } else {
              const tab = await this.newTab(
                typeof step.url === "string" ? step.url : undefined,
              );
              routeHint = "browser";
              result = { ...result, route: "web", ...tab };
            }
            break;
          }
          case "select_tab": {
            const active = await this.activeWindow().catch(() => null);
            const managedActive = active
              ? await this.browser.isManagedWindow(active).catch(() => false)
              : false;
            if (active && !managedActive && isBrowserClass(active.class)) {
              const index = Number(step.index ?? 0);
              if (!Number.isInteger(index) || index < 0 || index > 7) {
                throw new BridgeError(
                  "invalid_tab",
                  "En un navegador nativo usa index 0-7; se traduce a ctrl+1..ctrl+8.",
                );
              }
              await this.press(undefined, `ctrl+${index + 1}`);
              routeHint = "active";
              result = {
                ...result,
                route: "atspi",
                tab: index,
                window: `${active.class}: ${active.title}`,
              };
            } else {
              const tab = await this.selectTab(Number(step.index ?? 0));
              routeHint = "browser";
              result = { ...result, route: "web", ...tab };
            }
            break;
          }
          case "close_tab": {
            const active = await this.activeWindow().catch(() => null);
            const managedActive = active
              ? await this.browser.isManagedWindow(active).catch(() => false)
              : false;
            if (active && !managedActive && isBrowserClass(active.class)) {
              await this.press(undefined, "ctrl+w");
              routeHint = "active";
              result = {
                ...result,
                route: "atspi",
                window: `${active.class}: ${active.title}`,
              };
            } else {
              const tab = await this.closeTab(Number(step.index ?? 0));
              routeHint = "browser";
              result = { ...result, route: "web", ...tab };
            }
            break;
          }
          case "inspect": {
            const snapshot = await this.inspect({
              target:
                (step.target as UiTarget | undefined) ??
                (routeHint === "browser" ? "browser" : undefined),
              window: typeof step.window === "string" ? step.window : undefined,
              maxElements: typeof step.max_elements === "number" ? step.max_elements : 20,
              includeText: Boolean(step.include_text),
              mode: step.mode as "interactive" | "aria" | "all" | undefined,
              refresh: Boolean(step.refresh),
              scope: step.scope as "auto" | "content" | "chrome" | "all" | undefined,
            });
            routeHint = snapshot.route === "web" ? "browser" : "active";
            result = {
              ...result,
              route: snapshot.route,
              elements: snapshot.elements.slice(0, 12).map(batchElement),
              ref: snapshot.elements[0]?.ref,
              text: snapshot.aria,
            };
            break;
          }
          case "find": {
            const snapshot = await this.find({
              target:
                (step.target as UiTarget | undefined) ??
                (routeHint === "browser" ? "browser" : undefined),
              window: typeof step.window === "string" ? step.window : undefined,
              name: typeof step.name === "string" ? step.name : undefined,
              role: typeof step.role === "string" ? step.role : undefined,
              text: typeof step.text === "string" ? step.text : undefined,
              value: typeof step.value === "string" ? step.value : undefined,
              maxResults: typeof step.max_results === "number" ? step.max_results : 5,
              scope: step.scope as "auto" | "content" | "chrome" | "all" | undefined,
            });
            routeHint = snapshot.route === "web" ? "browser" : "active";
            result = {
              ...result,
              route: snapshot.route,
              matches: snapshot.elements.map(batchElement),
              ref: snapshot.elements[0]?.ref,
            };
            if (snapshot.elements.length === 1 || step.use_first) {
              lastRef = snapshot.elements[0]?.ref;
            }
            break;
          }
          case "click": {
            const ref = String(step.ref ?? lastRef ?? "");
            if (!ref) throw new BridgeError("missing_ref", "Falta ref para click");
            const clicked = await this.click(ref, {
              action: typeof step.action === "string" ? step.action : undefined,
              confirm: Boolean(step.confirm ?? options.confirmSensitive),
            });
            result = { ...result, ...clicked };
            break;
          }
          case "type": {
            const ref = String(step.ref ?? lastRef ?? "");
            if (!ref) throw new BridgeError("missing_ref", "Falta ref para type");
            const typed = await this.type(ref, String(step.text ?? ""), {
              replace: step.replace === undefined ? true : Boolean(step.replace),
            });
            result = { ...result, ...typed };
            break;
          }
          case "select": {
            const ref = String(step.ref ?? lastRef ?? "");
            if (!ref) throw new BridgeError("missing_ref", "Falta ref para select");
            const selected = await this.select(
              ref,
              typeof step.option === "string" ? step.option : undefined,
              typeof step.option_index === "number" ? step.option_index : undefined,
            );
            result = { ...result, ...selected };
            break;
          }
          case "scroll": {
            const ref = typeof step.ref === "string" ? step.ref : lastRef;
            if (!ref && routeHint === "browser") {
              const scrolled = await this.browser.scroll(
                undefined,
                String(step.direction ?? "down"),
                Number(step.amount ?? 1),
              );
              result = { ...result, route: "web", ...scrolled } as UiStepResult;
            } else {
              const scrolled = await this.scroll(
                ref,
                String(step.direction ?? "down"),
                Number(step.amount ?? 1),
              );
              result = { ...result, ...scrolled, detail: scrolled.detail } as UiStepResult;
            }
            break;
          }
          case "press": {
            const ref = typeof step.ref === "string" ? step.ref : lastRef;
            const key =
              typeof step.key === "string"
                ? step.key
                : Array.isArray(step.keys)
                  ? step.keys.map(String).join("+")
                  : "Return";
            if (!ref && routeHint === "browser") {
              await this.browser.press(undefined, key);
              result = { ...result, route: "web" };
            } else {
              const pressed = await this.press(ref, key);
              result = { ...result, ...pressed };
            }
            break;
          }
          case "check": {
            const ref = String(step.ref ?? lastRef ?? "");
            if (!ref) throw new BridgeError("missing_ref", "Falta ref para check");
            const desired = step.checked !== false;
            if (ref.startsWith("w")) {
              const resultCheck = await this.browser.check(ref, desired);
              result = { ...result, route: "web", ref, verified: resultCheck.checked };
            } else {
              const current = await this.getState(ref);
              if (Boolean(current.value) === desired) {
                result = { ...result, route: "atspi", ref, verified: desired };
              } else {
                await this.click(ref, { confirm: Boolean(options.confirmSensitive) });
                let verified: boolean | null = null;
                for (let attempt = 0; attempt < 6; attempt += 1) {
                  await sleep(80);
                  const after = await this.getState(ref);
                  if (Boolean(after.value) === desired) {
                    verified = true;
                    break;
                  }
                }
                result = {
                  ...result,
                  route: "atspi",
                  ref,
                  verified: verified ?? false,
                };
              }
            }
            break;
          }
          case "wait": {
            const ms = Math.min(Math.max(Number(step.ms ?? 250), 0), 5000);
            await sleep(ms);
            result = { ...result, ms };
            break;
          }
          case "wait_for_text": {
            const target =
              (step.target as UiTarget | undefined) ??
              (routeHint === "browser" ? "browser" : "active");
            const wait = await this.waitForText(
              String(step.text ?? ""),
              Number(step.timeout_ms ?? 3000),
              target,
            );
            if (!wait.found) {
              throw new BridgeError(
                "text_not_found",
                `No apareció el texto "${step.text}" en ${step.timeout_ms ?? 3000} ms`,
              );
            }
            routeHint = wait.route === "web" ? "browser" : "active";
            result = { ...result, route: wait.route, text: String(step.text), url: wait.url };
            break;
          }
          case "assert_text": {
            const target =
              (step.target as UiTarget | undefined) ??
              (routeHint === "browser" ? "browser" : "active");
            const assertion = await this.assertText(
              String(step.text ?? ""),
              target,
              typeof step.timeout_ms === "number" ? step.timeout_ms : 1000,
            );
            if (!assertion.found) {
              throw new BridgeError(
                "assertion_failed",
                `No se encontró el texto "${step.text}"`,
              );
            }
            routeHint = assertion.route === "web" ? "browser" : "active";
            result = { ...result, route: assertion.route, text: String(step.text) };
            break;
          }
          case "assert_value": {
            const ref = String(step.ref ?? lastRef ?? "");
            if (!ref) throw new BridgeError("missing_ref", "Falta ref para assert_value");
            const state = await this.getState(ref);
            const actual = state.value;
            const expected = step.value;
            if (String(actual) !== String(expected)) {
              throw new BridgeError(
                "assertion_failed",
                `Valor distinto: esperado ${String(expected)}, actual ${String(actual)}`,
              );
            }
            result = { ...result, ref, value: actual, verified: true };
            break;
          }
          case "screenshot": {
            if (!step.allow_visual) {
              throw new BridgeError(
                "visual_not_allowed",
                "Las capturas dentro de un lote requieren allow_visual:true y un motivo explícito.",
              );
            }
            const capture = await this.capture({
              path: typeof step.path === "string" ? step.path : undefined,
              window: typeof step.window === "string" ? step.window : undefined,
              maxDimension: typeof step.max_dimension === "number" ? step.max_dimension : undefined,
            });
            result = { ...result, route: "visual", text: capture.path };
            break;
          }
          default:
            throw new BridgeError("unknown_op", `Operación de lote desconocida: ${op}`);
        }
        result.ms = Date.now() - stepStarted;
        steps.push(result);
      } catch (error: unknown) {
        steps.push({
          index,
          op: String(step.op ?? ""),
          ok: false,
          ms: Date.now() - stepStarted,
          error: { code: errorCode(error), message: errorMessage(error) },
        });
        if (stopOnError) break;
      }
    }
    this.preferredTarget = routeHint;
    this.metrics.record(Date.now() - started, steps.every((step) => step.ok));
    return {
      ok: steps.length > 0 && steps.every((step) => step.ok),
      steps,
      ms: Date.now() - started,
    };
  }

  async doctor(): Promise<UiDoctorReport> {
    const checks: UiDoctorCheck[] = [];
    const warnings: string[] = [];
    let hyprOk = false;
    let atspiOk = false;
    let browserOk = false;

    try {
      const version = await getVersion();
      const monitors = await getMonitors();
      const windows = await getWindows();
      hyprOk = true;
      checks.push({ name: "hyprland", ok: true, detail: `${version.raw} · ${monitors.length} monitores · ${windows.length} ventanas` });
    } catch (error: unknown) {
      checks.push({ name: "hyprland", ok: false, detail: errorMessage(error) });
    }

    const eventStatus = this.hyprEvents.status();
    checks.push({
      name: "hyprland_events",
      ok: eventStatus.connected,
      detail: eventStatus.connected
        ? `${eventStatus.socket} · cursor ${eventStatus.cursor}`
        : `${eventStatus.socket || "sin socket"} · ${eventStatus.lastError || "sin conexión"}`,
    });
    if (!eventStatus.connected) warnings.push("El socket2 de Hyprland no está conectado; get_ui_changes puede quedarse sin eventos.");

    try {
      const ping = await this.atspi.ping();
      atspiOk = true;
      checks.push({
        name: "atspi",
        ok: true,
        detail: `python ${ping.python} · ${ping.apps} apps · wtype ${ping.wtype ?? "no"}`,
      });
      if (!ping.wtype) warnings.push("wtype no está instalado; la escritura/focus nativo de respaldo puede fallar.");
    } catch (error: unknown) {
      checks.push({ name: "atspi", ok: false, detail: errorMessage(error) });
      warnings.push("AT-SPI no está disponible; las apps nativas caerán a visión.");
    }

    const browserHealth = this.browser.health();
    checks.push({
      name: "playwright",
      ok: existsSync("/usr/bin/chromium") || Boolean(process.env.LING_CHROMIUM),
      detail: `playwright-core ${(() => {
        try {
          return (require("playwright-core/package.json") as { version: string }).version;
        } catch {
          return "?";
        }
      })()} · chromium ${process.env.LING_CHROMIUM ?? "/usr/bin/chromium"} · ${browserHealth.running ? `${browserHealth.tabs} pestañas` : "no iniciado"}`,
    });
    browserOk = existsSync(process.env.LING_CHROMIUM ?? "/usr/bin/chromium");
    if (!browserOk) warnings.push("Chromium no está instalado; el camino web no estará disponible.");

    for (const binary of ["grim", "wtype", "tesseract", "magick", "python3", "hyprctl"]) {
      try {
        const path = (await runCommand("which", [binary])).trim();
        checks.push({ name: `bin:${binary}`, ok: true, detail: path });
      } catch {
        checks.push({ name: `bin:${binary}`, ok: false, detail: "no encontrado" });
        warnings.push(`Falta ${binary}; algunas rutas de respaldo no funcionarán.`);
      }
    }

    checks.push({
      name: "routing",
      ok: hyprOk,
      detail:
        "web=Chromium gestionado/Playwright; atspi=apps nativas por PID+ventana; visual=solo si no hay semántica",
    });

    return {
      ok: hyprOk && atspiOk && browserOk,
      routeDefault: "web para el navegador gestionado · atspi para apps nativas · visual como fallback",
      batchOnly: process.env.LING_UI_BATCH_ONLY === "1",
      checks,
      metrics: this.metrics.snapshot(),
      memory: process.memoryUsage(),
      warnings,
    };
  }
}

import { existsSync } from "node:fs";
import { mkdir } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { chromium, type BrowserContext, type Locator, type Page } from "playwright-core";
import { BridgeError } from "./atspi-client.js";
import type {
  BrowserSnapshotResult,
  BrowserState,
  BrowserTab,
  UiChangeEvent,
  UiElement,
} from "./types.js";

interface ExtractedElement {
  n: number;
  tag: string;
  type: string;
  role: string;
  name: string;
  label?: string;
  value?: string | number | boolean | null;
  checked?: boolean;
  disabled?: boolean;
  visible?: boolean;
  text?: string;
  options?: Array<{ label: string; value: string; selected: boolean }>;
}

interface ExtractResult {
  elements: ExtractedElement[];
  truncated: boolean;
  url: string;
  title: string;
}

interface ExtractArgs {
  nonce: string;
  maxElements: number;
  includeText: boolean;
}

// This function is serialized by Playwright and runs in the page. Keep it
// self-contained and free of references to Node-side helpers.
function extractDom(args: ExtractArgs): ExtractResult {
  const interactiveSelector = [
    "a[href]",
    "button",
    "input:not([type=hidden]):not([type=file])",
    "select",
    "textarea",
    "summary",
    "[contenteditable=true]",
    "[role=button]",
    "[role=link]",
    "[role=checkbox]",
    "[role=radio]",
    "[role=switch]",
    "[role=tab]",
    "[role=menuitem]",
    "[role=option]",
    "[role=combobox]",
    "[role=textbox]",
    "[role=searchbox]",
    "[role=slider]",
    "[role=listbox]",
    "[role=treeitem]",
  ].join(",");

  const textSelector = "h1,h2,h3,h4,h5,h6,p,legend,[role=status],[role=alert]";

  const isVisible = (el: Element): boolean => {
    const style = window.getComputedStyle(el);
    if (style.display === "none" || style.visibility === "hidden") return false;
    if (Number(style.opacity) === 0) return false;
    const rect = el.getBoundingClientRect();
    return rect.width > 0 && rect.height > 0;
  };

  const clean = (value: string | null | undefined, cap = 160): string =>
    (value ?? "").replace(/\s+/g, " ").trim().slice(0, cap);

  const labelOf = (el: Element): string => {
    const labelledBy = el.getAttribute("aria-labelledby");
    if (labelledBy) {
      const text = labelledBy
        .split(/\s+/)
        .map((id) => document.getElementById(id)?.textContent ?? "")
        .join(" ");
      if (clean(text)) return clean(text);
    }
    const aria = el.getAttribute("aria-label");
    if (clean(aria)) return clean(aria);
    if (
      el instanceof HTMLInputElement ||
      el instanceof HTMLSelectElement ||
      el instanceof HTMLTextAreaElement ||
      el instanceof HTMLButtonElement
    ) {
      const labels = el.labels;
      if (labels && labels.length > 0) {
        const text = Array.from(labels)
          .map((label) => label.textContent ?? "")
          .join(" ");
        if (clean(text)) return clean(text);
      }
    }
    const id = el.getAttribute("id");
    if (id) {
      const explicit = document.querySelector(`label[for="${CSS.escape(id)}"]`);
      if (explicit?.textContent && clean(explicit.textContent)) {
        return clean(explicit.textContent);
      }
    }
    return "";
  };

  const nameOf = (el: Element): string => {
    const label = labelOf(el);
    if (label) return label;
    const placeholder = el.getAttribute("placeholder");
    if (clean(placeholder)) return clean(placeholder);
    const title = el.getAttribute("title");
    if (clean(title)) return clean(title);
    if (el instanceof HTMLInputElement && el.type === "submit") {
      if (clean(el.value)) return clean(el.value);
    }
    if (el instanceof HTMLImageElement) {
      if (clean(el.alt)) return clean(el.alt);
    }
    if (el.tagName === "BUTTON" || el.tagName === "A" || el.getAttribute("role") === "button") {
      return clean(el.textContent);
    }
    return "";
  };

  const roleOf = (el: Element): string => {
    const explicit = el.getAttribute("role");
    if (explicit) return explicit.toLowerCase();
    if (el instanceof HTMLAnchorElement) return "link";
    if (el instanceof HTMLButtonElement) return "button";
    if (el instanceof HTMLSelectElement) return "combobox";
    if (el instanceof HTMLTextAreaElement) return "textbox";
    if (el instanceof HTMLInputElement) {
      const type = el.type.toLowerCase();
      if (type === "checkbox") return "checkbox";
      if (type === "radio") return "radio";
      if (type === "range") return "slider";
      if (type === "submit" || type === "button" || type === "reset") return "button";
      return "textbox";
    }
    if (el.tagName === "SUMMARY") return "button";
    if (/^H[1-6]$/.test(el.tagName)) return "heading";
    if (el.tagName === "P") return "paragraph";
    return el.tagName.toLowerCase();
  };

  const valueOf = (el: Element): string | number | boolean | null => {
    if (el instanceof HTMLSelectElement) return el.value;
    if (el instanceof HTMLInputElement) {
      if (el.type === "checkbox" || el.type === "radio") return el.checked;
      if (el.type === "password") return el.value ? "***" : "";
      return el.value;
    }
    if (el instanceof HTMLTextAreaElement) return el.value;
    if (el.getAttribute("contenteditable") === "true") {
      return clean(el.textContent, 500);
    }
    const aria = el.getAttribute("aria-valuenow");
    if (aria !== null) return aria;
    return null;
  };

  const elements: ExtractedElement[] = [];
  const seen = new Set<Element>();
  const candidates = Array.from(document.querySelectorAll(interactiveSelector));
  if (args.includeText) {
    candidates.push(...Array.from(document.querySelectorAll(textSelector)));
  }

  let n = 0;
  for (const el of candidates) {
    if (seen.has(el)) continue;
    seen.add(el);
    if (el.closest('[aria-hidden="true"]')) continue;
    if (!isVisible(el)) continue;
    const rect = el.getBoundingClientRect();
    if (rect.bottom < -2000 || rect.top > window.innerHeight + 6000) continue;
    const role = roleOf(el);
    const name = nameOf(el);
    const textContent = clean(el.textContent, 240);
    if (!name && !textContent && !(el instanceof HTMLInputElement) && !(el instanceof HTMLSelectElement)) {
      continue;
    }
    n += 1;
    const refAttr = `${args.nonce}-${n}`;
    el.setAttribute("data-ling-ref", refAttr);
    const item: ExtractedElement = {
      n,
      tag: el.tagName.toLowerCase(),
      type:
        el instanceof HTMLInputElement
          ? el.type.toLowerCase()
          : el.getAttribute("type") ?? "",
      role,
      name: name || textContent.slice(0, 80),
      label: labelOf(el) || undefined,
      value: valueOf(el),
      disabled:
        el.hasAttribute("disabled") || el.getAttribute("aria-disabled") === "true",
      visible: true,
    };
    if (el instanceof HTMLInputElement && (el.type === "checkbox" || el.type === "radio")) {
      item.checked = el.checked;
    }
    if (el instanceof HTMLSelectElement) {
      item.options = Array.from(el.options)
        .slice(0, 40)
        .map((option) => ({
          label: clean(option.label || option.textContent, 80),
          value: option.value,
          selected: option.selected,
        }));
    }
    if (args.includeText) {
      item.text = textContent || undefined;
    }
    elements.push(item);
    if (elements.length >= args.maxElements) {
      return {
        elements,
        truncated: true,
        url: location.href,
        title: document.title,
      };
    }
  }

  return {
    elements,
    truncated: false,
    url: location.href,
    title: document.title,
  };
}

const DEFAULT_EXECUTABLE = "/usr/bin/chromium";

function candidateExecutables(): string[] {
  return [
    process.env.LING_CHROMIUM ?? "",
    DEFAULT_EXECUTABLE,
    "/usr/bin/google-chrome-stable",
    "/usr/bin/google-chrome",
    "/usr/bin/chrome",
  ].filter(Boolean);
}

export class BrowserManager {
  private context: BrowserContext | null = null;
  private pages = new Map<number, Page>();
  private pageSeq = new Map<Page, number>();
  private seqCounter = 1;
  private selectedSeq: number | null = null;
  private nonceCounter = 0;
  private events: UiChangeEvent[] = [];
  private cursor = 0;
  private lastError = "";
  private starting: Promise<void> | null = null;
  private waiters = new Set<{
    since: number;
    resolve: (event: UiChangeEvent | null) => void;
    timer: NodeJS.Timeout;
  }>();

  constructor(
    private readonly onChange: (reason: string) => void,
    private readonly profileDir =
      process.env.LING_BROWSER_PROFILE ??
      path.join(os.homedir(), ".local/share/opencode-remote/ling-browser"),
  ) {}

  private emit(type: string, detail: string): void {
    this.cursor += 1;
    this.events.push({
      cursor: this.cursor,
      at: Date.now(),
      type: `browser:${type}`,
      detail: detail.slice(0, 300),
    });
    if (this.events.length > 200) this.events.shift();
    const event = this.events[this.events.length - 1];
    for (const waiter of [...this.waiters]) {
      if (event.at > waiter.since) {
        clearTimeout(waiter.timer);
        this.waiters.delete(waiter);
        waiter.resolve(event);
      }
    }
    this.onChange(`${type}:${detail}`);
  }

  async waitForChange(sinceMs: number, timeoutMs: number): Promise<UiChangeEvent | null> {
    const existing = this.events.find((event) => event.at > sinceMs);
    if (existing) return existing;
    if (timeoutMs <= 0) return null;
    return new Promise((resolve) => {
      const waiter = {
        since: sinceMs,
        resolve,
        timer: setTimeout(() => {
          this.waiters.delete(waiter);
          resolve(null);
        }, Math.min(Math.max(timeoutMs, 1), 5000)),
      };
      waiter.timer.unref?.();
      this.waiters.add(waiter);
    });
  }

  changesSince(since: number, limit = 30): UiChangeEvent[] {
    return this.events.filter((event) => event.cursor > since).slice(-limit);
  }

  currentCursor(): number {
    return this.cursor;
  }

  health(): {
    running: boolean;
    tabs: number;
    lastError: string;
    profile: string;
  } {
    return {
      running: this.context !== null,
      tabs: this.context?.pages().length ?? 0,
      lastError: this.lastError,
      profile: this.profileDir,
    };
  }

  private executable(): string {
    for (const candidate of candidateExecutables()) {
      if (candidate && existsSync(candidate)) return candidate;
    }
    throw new BridgeError(
      "browser_unavailable",
      "No se encontró Chromium. Instala chromium o define LING_CHROMIUM.",
    );
  }

  private attach(page: Page): number {
    let seq = this.pageSeq.get(page);
    if (!seq) {
      seq = this.seqCounter++;
      this.pageSeq.set(page, seq);
      this.pages.set(seq, page);
      page.on("framenavigated", (frame) => {
        if (frame === page.mainFrame()) {
          this.emit("navigate", frame.url());
        }
      });
      page.on("load", () => this.emit("load", page.url()));
      page.on("close", () => {
        this.pages.delete(seq as number);
        this.pageSeq.delete(page);
        if (this.selectedSeq === seq) this.selectedSeq = null;
        this.emit("close", `tab ${seq}`);
      });
      page.on("crash", () => this.emit("crash", `tab ${seq}`));
    }
    return seq;
  }

  private contextConnected(): boolean {
    if (!this.context) return false;
    try {
      const browser = this.context.browser();
      return !browser || browser.isConnected();
    } catch {
      return false;
    }
  }

  async ensure(): Promise<BrowserContext> {
    if (this.context) {
      if (this.contextConnected()) return this.context;
      await this.close();
    }
    if (this.starting) {
      await this.starting;
      if (this.context) return this.context;
    }
    this.starting = this.start();
    try {
      await this.starting;
    } finally {
      this.starting = null;
    }
    if (!this.context) {
      throw new BridgeError("browser_unavailable", this.lastError || "No se pudo abrir Chromium");
    }
    return this.context;
  }

  private async start(): Promise<void> {
    this.lastError = "";
    try {
      await mkdir(this.profileDir, { recursive: true, mode: 0o700 });
      const browserEnv = Object.fromEntries(
        Object.entries(process.env).filter(
          (entry): entry is [string, string] => entry[1] !== undefined,
        ),
      );
      const context = await chromium.launchPersistentContext(this.profileDir, {
        executablePath: this.executable(),
        headless: process.env.LING_BROWSER_HEADED !== "1",
        viewport: { width: 1280, height: 800 },
        locale: "es-ES",
        env: { ...browserEnv, ACCESSIBILITY_ENABLED: "1" },
        args: ["--disable-dev-shm-usage", "--force-renderer-accessibility"],
      });
      this.context = context;
      const browser = context.browser();
      browser?.on("disconnected", () => {
        if (this.context === context) {
          this.context = null;
          this.pages.clear();
          this.pageSeq.clear();
          this.selectedSeq = null;
          this.lastError = "navegador desconectado";
          this.emit("disconnect", "browser");
        }
      });
      context.on("close", () => {
        if (this.context !== context) return;
        this.context = null;
        this.pages.clear();
        this.pageSeq.clear();
        this.selectedSeq = null;
        this.lastError = "contexto cerrado";
        this.emit("close", "context");
      });
      context.on("page", (page) => {
        const seq = this.attach(page);
        this.selectedSeq = seq;
        this.emit("newtab", `tab ${seq} ${page.url()}`);
      });
      for (const page of context.pages()) {
        this.attach(page);
      }
      const pages = context.pages();
      if (pages.length > 0) {
        this.selectedSeq = this.attach(pages[pages.length - 1]);
      } else {
        const page = await context.newPage();
        this.selectedSeq = this.attach(page);
      }
    } catch (error: unknown) {
      this.lastError = error instanceof Error ? error.message : String(error);
      this.context = null;
      throw new BridgeError("browser_unavailable", this.lastError);
    }
  }

  private async activePage(): Promise<{ page: Page; seq: number }> {
    const context = await this.ensure();
    if (this.selectedSeq) {
      const page = this.pages.get(this.selectedSeq);
      if (page && !page.isClosed()) return { page, seq: this.selectedSeq };
    }
    const pages = context.pages().filter((page) => !page.isClosed());
    if (pages.length === 0) {
      const page = await context.newPage();
      const seq = this.attach(page);
      this.selectedSeq = seq;
      return { page, seq };
    }
    const page = pages[pages.length - 1];
    const seq = this.attach(page);
    this.selectedSeq = seq;
    return { page, seq };
  }

  async isManagedWindow(window: { class: string; title: string; pid: number }): Promise<boolean> {
    if (!this.context) return false;
    const cls = window.class.toLowerCase();
    if (!/chrom|chrome|brave|edge/.test(cls)) return false;
    try {
      const browser = this.context.browser();
      const withProcess = browser as unknown as {
        process?: () => { pid?: number } | null;
      };
      const pid = withProcess.process?.()?.pid;
      if (pid && window.pid === pid) return true;
      const titles = await Promise.all(
        this.context.pages().map((page) => page.title().catch(() => "")),
      );
      return titles.some(
        (title) =>
          title.length > 0 &&
          (window.title.includes(title) || title.includes(window.title)),
      );
    } catch {
      return false;
    }
  }

  async textIncludes(text: string): Promise<boolean> {
    const { page } = await this.activePage();
    try {
      const body = await page.locator("body").innerText({ timeout: 2000 });
      return body.toLowerCase().includes(text.toLowerCase());
    } catch {
      return false;
    }
  }

  async waitForText(text: string, timeoutMs = 5000): Promise<{ found: boolean; url: string; title: string }> {
    const { page } = await this.activePage();
    try {
      await page
        .getByText(text, { exact: false })
        .first()
        .waitFor({ state: "visible", timeout: Math.min(Math.max(timeoutMs, 100), 10_000) });
      return { found: true, url: page.url(), title: await page.title().catch(() => "") };
    } catch {
      return { found: false, url: page.url(), title: await page.title().catch(() => "") };
    }
  }

  async currentUrl(): Promise<{ url: string; title: string; tab: number }> {
    const { page, seq } = await this.activePage();
    return {
      url: page.url(),
      title: await page.title().catch(() => ""),
      tab: seq,
    };
  }

  async tabs(): Promise<BrowserTab[]> {    const context = await this.ensure();
    const result: BrowserTab[] = [];
    for (const page of context.pages()) {
      if (page.isClosed()) continue;
      const seq = this.attach(page);
      let title = "";
      try {
        title = await page.title();
      } catch {
        title = "";
      }
      result.push({
        index: result.length,
        seq,
        url: page.url(),
        title,
        active: seq === this.selectedSeq,
      });
    }
    return result;
  }

  async navigate(
    url: string,
    newTab = false,
  ): Promise<{ tab: number; tabs: number; url: string; title: string }> {
    let parsed: URL;
    try {
      parsed = new URL(url);
    } catch {
      throw new BridgeError("invalid_url", `URL inválida: ${url}`);
    }
    if (!["http:", "https:", "about:"].includes(parsed.protocol)) {
      throw new BridgeError(
        "blocked_url",
        `Protocolo no permitido: ${parsed.protocol}. Usa http, https o about:blank.`,
      );
    }
    const context = await this.ensure();
    let page: Page;
    let seq: number;
    if (newTab) {
      page = await context.newPage();
      seq = this.attach(page);
      this.selectedSeq = seq;
    } else {
      const active = await this.activePage();
      page = active.page;
      seq = active.seq;
    }
    try {
      await page.goto(url, { waitUntil: "domcontentloaded", timeout: 20_000 });
    } catch (error: unknown) {
      if (!this.contextConnected()) {
        await this.close();
        return this.navigate(url, newTab);
      }
      throw error;
    }
    let title = "";
    try {
      title = await page.title();
    } catch {
      title = "";
    }
    return {
      tab: seq,
      tabs: (await this.tabs()).length,
      url: page.url(),
      title,
    };
  }

  async snapshot(options: {
    maxElements?: number;
    includeText?: boolean;
  } = {}): Promise<BrowserSnapshotResult> {
    const { page, seq } = await this.activePage();
    const nonce = `n${Date.now().toString(36)}${(this.nonceCounter += 1).toString(36)}`;
    const result = await page.evaluate(extractDom, {
      nonce,
      maxElements: Math.min(Math.max(options.maxElements ?? 40, 1), 200),
      includeText: options.includeText ?? false,
    });
    let title = result.title;
    if (!title) {
      try {
        title = await page.title();
      } catch {
        title = "";
      }
    }
    const tabs = await this.tabs();
    return {
      tab: seq,
      tabs: tabs.length,
      url: result.url || page.url(),
      title,
      elements: result.elements.map((element) => ({
        ref: `w:${seq}:${nonce}:${element.n}`,
        role: element.role,
        name: element.name,
        label: element.label,
        value: element.value,
        checked: element.checked,
        disabled: element.disabled,
        text: element.text,
        options: element.options,
      })) as unknown as BrowserSnapshotResult["elements"],
      truncated: result.truncated,
      sid: "web",
    };
  }

  async ariaSnapshot(maxChars = 12_000): Promise<string> {
    const { page } = await this.activePage();
    const snapshot = await page.locator("body").ariaSnapshot();
    return snapshot.length > maxChars
      ? `${snapshot.slice(0, maxChars)}\n… (truncado)`
      : snapshot;
  }

  private parseRef(ref: string): { seq: number; attr: string } {
    const parts = ref.split(":");
    if (parts.length !== 4 || parts[0] !== "w") {
      throw new BridgeError("invalid_ref", `Referencia web inválida: ${ref}`);
    }
    const seq = Number(parts[1]);
    const nonce = parts[2];
    const n = parts[3];
    if (!Number.isInteger(seq) || !nonce || !/^\d+$/.test(n)) {
      throw new BridgeError("invalid_ref", `Referencia web inválida: ${ref}`);
    }
    return { seq, attr: `${nonce}-${n}` };
  }

  private async locatorFor(ref: string): Promise<{ page: Page; locator: Locator; seq: number }> {
    const parsed = this.parseRef(ref);
    const active = await this.activePage();
    if (parsed.seq !== active.seq) {
      throw new BridgeError(
        "stale_ref",
        `La referencia pertenece a la pestaña ${parsed.seq}; la activa es ${active.seq}. Reinspecciona.`,
      );
    }
    const locator = active.page.locator(`[data-ling-ref="${parsed.attr}"]`);
    const count = await locator.count();
    if (count === 0) {
      throw new BridgeError(
        "stale_ref",
        "El elemento ya no existe en el DOM. Reinspecciona la página.",
      );
    }
    if (count > 1) {
      throw new BridgeError(
        "ambiguous_ref",
        `La referencia coincide con ${count} elementos; reinspecciona.`,
      );
    }
    return { page: active.page, locator, seq: active.seq };
  }

  async state(ref: string): Promise<BrowserState> {
    const { locator } = await this.locatorFor(ref);
    const info = await locator.evaluate((el) => {
      const clean = (value: string | null | undefined, cap = 300): string =>
        (value ?? "").replace(/\s+/g, " ").trim().slice(0, cap);
      const labelText = (() => {
        if (
          el instanceof HTMLInputElement ||
          el instanceof HTMLSelectElement ||
          el instanceof HTMLTextAreaElement
        ) {
          return Array.from(el.labels ?? [])
            .map((label) => label.textContent ?? "")
            .join(" ");
        }
        return "";
      })();
      const rect = el.getBoundingClientRect();
      const style = window.getComputedStyle(el);
      const visible =
        rect.width > 0 &&
        rect.height > 0 &&
        style.display !== "none" &&
        style.visibility !== "hidden";
      let value: unknown = null;
      let checked: boolean | undefined;
      if (el instanceof HTMLInputElement) {
        value = el.type === "password" ? (el.value ? "***" : "") : el.value;
        if (el.type === "checkbox" || el.type === "radio") checked = el.checked;
      } else if (el instanceof HTMLSelectElement) {
        value = el.value;
      } else if (el instanceof HTMLTextAreaElement) {
        value = el.value;
      } else {
        value = clean(el.textContent, 500);
      }
      let options: Array<{ label: string; value: string; selected: boolean }> | undefined;
      if (el instanceof HTMLSelectElement) {
        options = Array.from(el.options).map((option) => ({
          label: clean(option.label || option.textContent, 120),
          value: option.value,
          selected: option.selected,
        }));
      }
      const attributes: Record<string, string> = {};
      for (const name of ["id", "name", "type", "role", "href", "placeholder", "aria-label"]) {
        const attr = el.getAttribute(name);
        if (attr) attributes[name] = clean(attr, 200);
      }
      const role = (() => {
        const explicit = el.getAttribute("role");
        if (explicit) return explicit.toLowerCase();
        if (el instanceof HTMLAnchorElement) return "link";
        if (el instanceof HTMLButtonElement) return "button";
        if (el instanceof HTMLSelectElement) return "combobox";
        if (el instanceof HTMLTextAreaElement) return "textbox";
        if (el instanceof HTMLInputElement) {
          const type = el.type.toLowerCase();
          if (type === "checkbox") return "checkbox";
          if (type === "radio") return "radio";
          if (type === "range") return "slider";
          if (type === "submit" || type === "button" || type === "reset") return "button";
          return "textbox";
        }
        return el.tagName.toLowerCase();
      })();
      return {
        role,
        name: clean(
          el.getAttribute("aria-label") ||
            labelText ||
            el.getAttribute("placeholder") ||
            el.textContent,
        ),
        label: clean(labelText) || undefined,
        value,
        checked,
        disabled:
          (el as HTMLInputElement).disabled ||
          el.getAttribute("aria-disabled") === "true",
        visible,
        tag: el.tagName.toLowerCase(),
        type: el.getAttribute("type") ?? "",
        options,
        attributes,
      };
    });
    return { ref, ...info };
  }

  async find(options: {
    name?: string;
    role?: string;
    text?: string;
    value?: string;
    maxResults?: number;
  }): Promise<{ elements: UiElement[]; url: string; title: string; tab: number; tabs: number }> {
    const snapshot = await this.snapshot({
      maxElements: 160,
      includeText: Boolean(options.text),
    });
    const name = options.name?.trim().toLowerCase() ?? "";
    const role = options.role?.trim().toLowerCase() ?? "";
    const text = options.text?.trim().toLowerCase() ?? "";
    const value = options.value?.trim().toLowerCase() ?? "";
    const matches = snapshot.elements.filter((element) => {
      if (role && element.role.toLowerCase() !== role) return false;
      const hay = `${element.name} ${element.label ?? ""} ${element.text ?? ""} ${String(
        element.value ?? "",
      )}`.toLowerCase();
      if (name && !hay.includes(name)) return false;
      if (text && !hay.includes(text)) return false;
      if (value && !hay.includes(value)) return false;
      return Boolean(name || role || text || value);
    });
    return {
      elements: matches.slice(0, Math.max(1, Math.min(options.maxResults ?? 8, 20))) as UiElement[],
      url: snapshot.url,
      title: snapshot.title,
      tab: snapshot.tab,
      tabs: snapshot.tabs,
    };
  }

  async click(ref: string): Promise<{ ok: boolean; action: string; url: string; title: string }> {
    const { page, locator } = await this.locatorFor(ref);
    await locator.scrollIntoViewIfNeeded({ timeout: 3000 });
    await locator.click({ timeout: 5000 });
    await page.waitForTimeout(150);
    try {
      await page.waitForLoadState("domcontentloaded", { timeout: 800 });
    } catch {
      // Navigation may not happen; that's fine.
    }
    let title = "";
    try {
      title = await page.title();
    } catch {
      title = "";
    }
    return { ok: true, action: "click", url: page.url(), title };
  }

  async type(
    ref: string,
    text: string,
    replace: boolean,
  ): Promise<{ ok: boolean; value: string; verified: boolean }> {
    const { locator } = await this.locatorFor(ref);
    const tag = await locator.evaluate((el) => el.tagName.toLowerCase());
    if (tag === "input" || tag === "textarea" || tag === "select") {
      if (replace) {
        await locator.fill(text, { timeout: 5000 });
      } else {
        await locator.click();
        await locator.press("End");
        await locator.pressSequentially(text, { delay: 5 });
      }
      const value = await locator.inputValue();
      return { ok: true, value, verified: value === text };
    }
    await locator.click();
    if (replace) {
      await locator.press("ControlOrMeta+a");
    }
    await locator.pressSequentially(text, { delay: 5 });
    const value = (await locator.textContent()) ?? "";
    return { ok: true, value, verified: value.includes(text) };
  }

  async select(
    ref: string,
    option: string | undefined,
    optionIndex: number | undefined,
  ): Promise<{ ok: boolean; value: string; label: string; verified: boolean }> {
    const { locator } = await this.locatorFor(ref);
    if (optionIndex !== undefined) {
      await locator.selectOption({ index: optionIndex }, { timeout: 5000 });
    } else if (option !== undefined) {
      try {
        await locator.selectOption({ label: option }, { timeout: 5000 });
      } catch {
        await locator.selectOption({ value: option }, { timeout: 5000 });
      }
    } else {
      throw new BridgeError("invalid_option", "Falta option u option_index");
    }
    const value = await locator.inputValue();
    const label = await locator.evaluate((el) => {
      if (el instanceof HTMLSelectElement) {
        return el.options[el.selectedIndex]?.label ?? el.value;
      }
      return el.textContent ?? "";
    });
    const expected = optionIndex !== undefined ? String(optionIndex) : option ?? "";
    return {
      ok: true,
      value,
      label,
      verified:
        optionIndex !== undefined
          ? value !== ""
          : value === expected || label === expected || label.toLowerCase() === expected.toLowerCase(),
    };
  }

  async check(ref: string, checked = true): Promise<{ ok: boolean; checked: boolean }> {
    const { locator } = await this.locatorFor(ref);
    if (checked) {
      await locator.check({ timeout: 5000 });
    } else {
      await locator.uncheck({ timeout: 5000 });
    }
    return { ok: true, checked: await locator.isChecked() };
  }

  async scroll(
    ref: string | undefined,
    direction: string,
    amount: number,
  ): Promise<{ ok: boolean; scrollY: number; scrollX: number }> {
    const { page, locator } = ref
      ? await this.locatorFor(ref)
      : { ...(await this.activePage()), locator: null as Locator | null };
    if (locator) await locator.scrollIntoViewIfNeeded({ timeout: 3000 });
    const delta = Math.max(1, Math.min(amount, 20));
    const vertical = direction === "down" ? 1 : direction === "up" ? -1 : 0;
    const horizontal = direction === "right" ? 1 : direction === "left" ? -1 : 0;
    const result = await page.evaluate(
      ({ dx, dy }) => {
        window.scrollBy(dx, dy);
        return { x: window.scrollX, y: window.scrollY };
      },
      {
        dx: horizontal * Math.round(windowWidth(page) * delta),
        dy: vertical * Math.round(700 * delta),
      },
    );
    return { ok: true, scrollY: result.y, scrollX: result.x };
  }

  async press(ref: string | undefined, key: string): Promise<{ ok: boolean }> {
    if (ref) {
      const { locator } = await this.locatorFor(ref);
      await locator.press(key, { timeout: 5000 });
    } else {
      const { page } = await this.activePage();
      await page.keyboard.press(key);
    }
    return { ok: true };
  }

  async selectTab(index: number): Promise<{ tab: number; url: string; title: string }> {
    const context = await this.ensure();
    const page = context.pages()[index];
    if (!page || page.isClosed()) {
      throw new BridgeError("tab_not_found", `No existe la pestaña ${index}`);
    }
    const seq = this.attach(page);
    this.selectedSeq = seq;
    let title = "";
    try {
      title = await page.title();
    } catch {
      title = "";
    }
    this.emit("selecttab", `tab ${seq}`);
    return { tab: seq, url: page.url(), title };
  }

  async newTab(url?: string): Promise<{ tab: number; tabs: number; url: string; title: string }> {
    if (url) return this.navigate(url, true);
    const context = await this.ensure();
    const page = await context.newPage();
    const seq = this.attach(page);
    this.selectedSeq = seq;
    this.emit("newtab", `tab ${seq}`);
    return { tab: seq, tabs: (await this.tabs()).length, url: page.url(), title: "" };
  }

  async closeTab(index: number): Promise<{ closed: number; tabs: number }> {
    const context = await this.ensure();
    const page = context.pages()[index];
    if (!page) {
      throw new BridgeError("tab_not_found", `No existe la pestaña ${index}`);
    }
    const seq = this.pageSeq.get(page) ?? -1;
    await page.close();
    this.pages.delete(seq);
    this.pageSeq.delete(page);
    if (this.selectedSeq === seq) this.selectedSeq = null;
    return { closed: index, tabs: context.pages().length };
  }

  async close(): Promise<void> {
    const context = this.context;
    this.context = null;
    this.pages.clear();
    this.pageSeq.clear();
    this.selectedSeq = null;
    if (context) {
      await context.close().catch(() => {});
    }
  }
}

function windowWidth(page: Page): number {
  return page.viewportSize()?.width ?? 1280;
}

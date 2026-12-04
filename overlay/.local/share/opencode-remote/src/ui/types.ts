import type { NormalizedWindow } from "../core/types.js";

export type UiRoute = "web" | "atspi" | "hypr" | "visual";

export type UiTarget = "active" | "browser" | "window";

export interface UiElement {
  ref: string;
  role: string;
  name: string;
  label?: string;
  value?: string | number | boolean | null;
  text?: string;
  states?: string[];
  actions?: string[];
  app?: string;
  window?: string;
  pid?: number;
  checked?: boolean;
  disabled?: boolean;
  options?: Array<{ label: string; value: string; selected: boolean }>;
}

export interface UiSnapshot {
  route: UiRoute;
  generation: number;
  window?: NormalizedWindow;
  app?: { name: string; pid: number; window?: string };
  browser?: { tab: number; url: string; title: string; tabs: number };
  elements: UiElement[];
  aria?: string;
  truncated?: boolean;
  cached?: boolean;
  hint?: string;
  ms?: number;
  sid?: string;
}

export interface UiChangeEvent {
  cursor: number;
  at: number;
  type: string;
  detail: string;
}

export interface UiState {
  ref: string;
  role: string;
  name: string;
  label?: string;
  value?: unknown;
  states?: string[];
  actions?: string[];
  text?: string;
  visible?: boolean;
  enabled?: boolean;
  checked?: boolean;
  disabled?: boolean;
  app?: string;
  window?: string;
  pid?: number;
}

export interface UiMetrics {
  startedAt: number;
  calls: number;
  errors: number;
  cacheHits: number;
  atspiScans: number;
  browserScans: number;
  actions: number;
  screenshots: number;
  lastMs: number;
  totalMs: number;
}

export interface UiDoctorCheck {
  name: string;
  ok: boolean;
  detail: string;
}

export interface UiDoctorReport {
  ok: boolean;
  routeDefault: string;
  batchOnly?: boolean;
  checks: UiDoctorCheck[];
  metrics: UiMetrics;
  memory: NodeJS.MemoryUsage;
  warnings: string[];
}

export interface WindowResolution {
  window: NormalizedWindow;
  selector?: string;
}

export interface NativeElementMeta {
  app: string;
  pid: number;
  window: string;
  role: string;
  name: string;
  ref: string;
}

export interface NativeSnapshotResult {
  app: { name: string; pid: number };
  window: string;
  elements: Array<Omit<UiElement, "ref" | "app" | "pid" | "window"> & { ref: string }>;
  truncated?: boolean;
  visited?: number;
  sid: string;
}

export interface NativeFindResult {
  app: { name: string; pid: number };
  window: string;
  matches: Array<Omit<UiElement, "ref" | "app" | "pid" | "window"> & { ref: string }>;
  visited?: number;
  truncated?: boolean;
  sid: string;
}

export interface NativeStateResult {
  element: Omit<UiElement, "ref"> & { ref: string };
  sid: string;
}

export interface NativeActionResult {
  ok: boolean;
  action?: string;
  method?: string;
  before?: unknown;
  after?: unknown;
  verified?: boolean | null;
  focus?: { focused: boolean; tabs: number; method: string };
  element?: {
    ref: string;
    role: string;
    name: string;
    states_before?: string[];
    states_after?: string[];
  };
  sid: string;
}

export interface BrowserSnapshotResult {
  tab: number;
  tabs: number;
  url: string;
  title: string;
  elements: Array<Omit<UiElement, "ref" | "app" | "pid" | "window"> & { ref: string }>;
  truncated?: boolean;
  sid: string;
}

export interface BrowserState {
  ref: string;
  role: string;
  name: string;
  label?: string;
  value?: unknown;
  checked?: boolean;
  disabled?: boolean;
  visible?: boolean;
  tag?: string;
  type?: string;
  options?: Array<{ label: string; value: string; selected: boolean }>;
  attributes?: Record<string, string>;
}

export interface BrowserTab {
  index: number;
  seq: number;
  url: string;
  title: string;
  active: boolean;
}

export interface VisualCapture {
  path: string;
  width: number;
  height: number;
  bytes: number;
  monitor?: string;
  window?: string;
  region?: { x: number; y: number; width: number; height: number };
  ocr?: { text: string; words: Array<{ text: string; x: number; y: number; width: number; height: number; confidence: number }> };
  ocrError?: string;
}

export interface UiActionStep {
  op: string;
  [key: string]: unknown;
}

export interface UiStepResult {
  index: number;
  op: string;
  ok: boolean;
  route?: UiRoute;
  ms?: number;
  error?: { code: string; message: string };
  ref?: string;
  elements?: UiElement[];
  matches?: UiElement[];
  value?: unknown;
  text?: string;
  url?: string;
  title?: string;
  tab?: number;
  tabs?: number;
  verified?: boolean | null;
  app?: string;
  pid?: number;
  window?: string;
  method?: string;
  session?: string;
}

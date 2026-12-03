export interface HyprWorkspaceRef {
  id: number;
  name: string;
}

export interface HyprWindow {
  address: string;
  class?: string;
  title?: string;
  workspace?: HyprWorkspaceRef;
  monitor?: number;
  pid?: number;
  at?: [number, number];
  size?: [number, number];
  floating?: boolean;
  fullscreen?: number;
  mapped?: boolean;
  hidden?: boolean;
  focusHistoryID?: number;
}

export interface NormalizedWindow {
  address: string;
  class: string;
  title: string;
  workspace: {
    id: number;
    name: string;
  };
  monitor: number;
  pid: number;
  x: number;
  y: number;
  width: number;
  height: number;
  floating: boolean;
  fullscreen: number;
}

export interface HyprWorkspace {
  id: number;
  name: string;
  monitor: string;
  monitorID: number;
  windows: number;
  hasfullscreen: boolean;
  lastwindow: string;
  lastwindowtitle: string;
}

export interface HyprMonitor {
  id: number;
  name: string;
  description: string;
  width: number;
  height: number;
  x: number;
  y: number;
  scale: number;
  focused: boolean;
  activeWorkspace: HyprWorkspaceRef;
  specialWorkspace: HyprWorkspaceRef;
}

export interface AppEntry {
  command: string[];
  description?: string;
}

export interface AppConfig {
  apps: Record<string, AppEntry>;
}

export interface DoctorCheck {
  name: string;
  ok: boolean;
  detail: string;
}

export interface DoctorReport {
  ok: boolean;
  checks: DoctorCheck[];
}

export interface ScreenshotResult {
  path: string;
  width: number;
  height: number;
  bytes: number;
  monitor?: string;
}

export interface OpenAppResult {
  name: string;
  pid: number;
  command: string[];
}

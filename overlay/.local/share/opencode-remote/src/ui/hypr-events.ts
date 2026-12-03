import net from "node:net";
import path from "node:path";
import os from "node:os";
import { existsSync } from "node:fs";
import type { UiChangeEvent } from "./types.js";

const RELEVANT = new Set([
  "activewindow",
  "openwindow",
  "closewindow",
  "workspace",
  "focusedmon",
  "movewindow",
  "windowtitle",
  "fullscreen",
  "changefloatingmode",
  "urgent",
  "submap",
  "monitoradded",
  "monitorremoved",
]);

function socketPath(): string {
  const signature = process.env.HYPRLAND_INSTANCE_SIGNATURE ?? "";
  if (!signature) {
    throw new Error("HYPRLAND_INSTANCE_SIGNATURE no está definido");
  }
  const runtime = process.env.XDG_RUNTIME_DIR ?? `/run/user/${process.getuid?.() ?? 0}`;
  const primary = path.join(runtime, "hypr", signature, ".socket2.sock");
  if (existsSync(primary)) return primary;
  const fallback = path.join(os.tmpdir(), "hypr", signature, ".socket2.sock");
  return existsSync(fallback) ? fallback : primary;
}

export class HyprEvents {
  private socket: net.Socket | null = null;
  private stopped = false;
  private reconnectTimer: NodeJS.Timeout | null = null;
  private buffer = "";
  private events: UiChangeEvent[] = [];
  private cursor = 0;
  private waiters = new Set<{
    since: number;
    resolve: (event: UiChangeEvent | null) => void;
    timer: NodeJS.Timeout;
  }>();
  private connected = false;
  private lastError = "";
  private lastEventAt = 0;
  private socketFile = "";

  constructor(
    private readonly onInvalidate: (reason: string) => void,
    private readonly maxEvents = 200,
  ) {}

  start(): void {
    this.stopped = false;
    this.connect();
  }

  stop(): void {
    this.stopped = true;
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    this.socket?.destroy();
    this.socket = null;
    this.connected = false;
    for (const waiter of this.waiters) {
      clearTimeout(waiter.timer);
      waiter.resolve(null);
    }
    this.waiters.clear();
  }

  private connect(): void {
    if (this.stopped) return;
    let file: string;
    try {
      file = socketPath();
    } catch (error: unknown) {
      this.lastError = error instanceof Error ? error.message : String(error);
      this.scheduleReconnect();
      return;
    }
    this.socketFile = file;
    const socket = net.createConnection(file);
    socket.setEncoding("utf8");
    this.socket = socket;

    socket.on("connect", () => {
      this.connected = true;
      this.lastError = "";
    });

    socket.on("data", (chunk: string) => {
      this.buffer += chunk;
      let index = this.buffer.indexOf("\n");
      while (index >= 0) {
        const line = this.buffer.slice(0, index).replace(/\r$/, "");
        this.buffer = this.buffer.slice(index + 1);
        if (line) this.handleLine(line);
        index = this.buffer.indexOf("\n");
      }
    });

    socket.on("error", (error: Error) => {
      this.lastError = error.message;
    });

    socket.on("close", () => {
      this.connected = false;
      this.socket = null;
      this.scheduleReconnect();
    });
  }

  private scheduleReconnect(): void {
    if (this.stopped || this.reconnectTimer) return;
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      this.connect();
    }, 1000);
    this.reconnectTimer.unref?.();
  }

  private handleLine(line: string): void {
    const separator = line.indexOf(">>");
    if (separator < 0) return;
    const type = line.slice(0, separator);
    const detail = line.slice(separator + 2).slice(0, 300);
    if (!RELEVANT.has(type)) return;
    this.cursor += 1;
    const event: UiChangeEvent = {
      cursor: this.cursor,
      at: Date.now(),
      type,
      detail,
    };
    this.events.push(event);
    if (this.events.length > this.maxEvents) {
      this.events.splice(0, this.events.length - this.maxEvents);
    }
    this.lastEventAt = event.at;
    for (const waiter of [...this.waiters]) {
      if (event.cursor > waiter.since) {
        clearTimeout(waiter.timer);
        this.waiters.delete(waiter);
        waiter.resolve(event);
      }
    }
    this.onInvalidate(`${type}:${detail}`);
  }

  changesSince(since: number, limit = 30): UiChangeEvent[] {
    return this.events.filter((event) => event.cursor > since).slice(-limit);
  }

  currentCursor(): number {
    return this.cursor;
  }

  async waitForChange(since: number, timeoutMs: number): Promise<UiChangeEvent | null> {
    const existing = this.changesSince(since, 1)[0];
    if (existing) return existing;
    if (timeoutMs <= 0) return null;
    return new Promise((resolve) => {
      const waiter = {
        since,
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

  status(): {
    connected: boolean;
    socket: string;
    lastError: string;
    lastEventAt: number;
    events: number;
    cursor: number;
  } {
    return {
      connected: this.connected,
      socket: this.socketFile,
      lastError: this.lastError,
      lastEventAt: this.lastEventAt,
      events: this.events.length,
      cursor: this.cursor,
    };
  }
}

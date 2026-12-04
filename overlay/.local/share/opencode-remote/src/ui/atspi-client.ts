import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type {
  NativeActionResult,
  NativeFindResult,
  NativeSnapshotResult,
  NativeStateResult,
} from "./types.js";

export class BridgeError extends Error {
  constructor(
    public readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = "BridgeError";
  }
}

interface BridgeResponse<T> {
  id: number;
  ok: boolean;
  result?: T;
  error?: { code: string; message: string };
}

interface Pending {
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
  timer: NodeJS.Timeout;
}

export interface AtspiPing {
  ok: boolean;
  sid: string;
  python: string;
  atspi: string;
  apps: number;
  wtype: string | null;
}

export class AtspiClient {
  private process: ChildProcessWithoutNullStreams | null = null;
  private pending = new Map<number, Pending>();
  private nextId = 1;
  private stdoutBuffer = "";
  private stderrLines: string[] = [];
  private starting: Promise<void> | null = null;
  private sid = "";
  private intentionalClose = false;

  constructor(
    private readonly scriptPath = path.join(
      path.dirname(fileURLToPath(import.meta.url)),
      "atspi_bridge.py",
    ),
  ) {}

  get sessionId(): string {
    return this.sid;
  }

  get running(): boolean {
    return this.process !== null && this.process.exitCode === null;
  }

  stderrTail(): string[] {
    return [...this.stderrLines];
  }

  private async ensureStarted(): Promise<void> {
    if (this.running) return;
    if (this.starting) return this.starting;
    this.starting = this.start();
    try {
      await this.starting;
    } finally {
      this.starting = null;
    }
  }

  private async start(): Promise<void> {
    this.intentionalClose = false;
    const python = process.env.LING_PYTHON ?? "python3";
    const child = spawn(python, [this.scriptPath], {
      stdio: ["pipe", "pipe", "pipe"],
      env: { ...process.env, PYTHONUNBUFFERED: "1" },
    });
    this.process = child;
    this.stdoutBuffer = "";
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => this.onStdout(chunk));
    child.stderr.on("data", (chunk: string) => {
      for (const line of chunk.split("\n")) {
        const trimmed = line.trim();
        if (!trimmed) continue;
        this.stderrLines.push(trimmed.slice(0, 500));
        if (this.stderrLines.length > 30) this.stderrLines.shift();
      }
    });
    child.on("error", (error: Error) => {
      this.lastError = error.message;
      this.rejectAll(
        new BridgeError("atspi_unavailable", `No se pudo iniciar el puente AT-SPI: ${error.message}`),
      );
    });
    child.on("exit", (code, signal) => {
      this.process = null;
      if (!this.intentionalClose) {
        this.rejectAll(
          new BridgeError(
            "atspi_exited",
            `El puente AT-SPI terminó (code=${code ?? "?"} signal=${signal ?? "?"})`,
          ),
        );
      }
    });
    // A ping validates python/GI/AT-SPI and gives us the session id used in refs.
    const ping = await this.request<AtspiPing>("ping", {}, 8000);
    this.sid = ping.sid;
  }

  private lastError = "";

  private onStdout(chunk: string): void {
    this.stdoutBuffer += chunk;
    let index = this.stdoutBuffer.indexOf("\n");
    while (index >= 0) {
      const line = this.stdoutBuffer.slice(0, index).trim();
      this.stdoutBuffer = this.stdoutBuffer.slice(index + 1);
      if (line) this.handleResponse(line);
      index = this.stdoutBuffer.indexOf("\n");
    }
  }

  private handleResponse(line: string): void {
    let response: BridgeResponse<unknown>;
    try {
      response = JSON.parse(line) as BridgeResponse<unknown>;
    } catch {
      return;
    }
    if (typeof response.id !== "number") return;
    const pending = this.pending.get(response.id);
    if (!pending) return;
    this.pending.delete(response.id);
    clearTimeout(pending.timer);
    if (response.ok) {
      const result = response.result as { sid?: string } | undefined;
      if (result?.sid) this.sid = result.sid;
      pending.resolve(response.result);
    } else {
      pending.reject(
        new BridgeError(
          response.error?.code ?? "atspi_error",
          response.error?.message ?? "Error desconocido del puente AT-SPI",
        ),
      );
    }
  }

  private rejectAll(error: Error): void {
    for (const [id, pending] of this.pending) {
      clearTimeout(pending.timer);
      pending.reject(error);
      this.pending.delete(id);
    }
  }

  async request<T>(
    op: string,
    params: Record<string, unknown> = {},
    timeoutMs = 12000,
  ): Promise<T> {
    await this.ensureStarted();
    const child = this.process;
    if (!child?.stdin.writable) {
      throw new BridgeError("atspi_unavailable", "El puente AT-SPI no está escribible");
    }
    const id = this.nextId++;
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(
          new BridgeError(
            "atspi_timeout",
            `AT-SPI no respondió en ${timeoutMs} ms para ${op}`,
          ),
        );
        // A blocked D-Bus call can leave the Python process wedged. Recycle it
        // so the next operation starts from a known state.
        this.intentionalClose = true;
        child.kill("SIGKILL");
        this.process = null;
      }, timeoutMs);
      this.pending.set(id, {
        resolve: resolve as (value: unknown) => void,
        reject,
        timer,
      });
      child.stdin.write(`${JSON.stringify({ id, op, params })}\n`, (error) => {
        if (!error) return;
        clearTimeout(timer);
        this.pending.delete(id);
        reject(new BridgeError("atspi_write_failed", error.message));
      });
    });
  }

  async ping(): Promise<AtspiPing> {
    return this.request<AtspiPing>("ping", {}, 8000);
  }

  async apps(): Promise<{ apps: Array<{ name: string; pid: number; children: number }>; sid: string }> {
    return this.request("apps");
  }

  async inspect(params: {
    pid?: number;
    app?: string;
    window?: string;
    max_nodes?: number;
    max_depth?: number;
    max_elements?: number;
    include_text?: boolean;
    include_context?: boolean;
    refresh?: boolean;
    scope?: string;
  }): Promise<NativeSnapshotResult> {
    return this.request<NativeSnapshotResult>("inspect", params);
  }

  async find(params: {
    pid?: number;
    app?: string;
    window?: string;
    role?: string;
    name?: string;
    text?: string;
    value?: string;
    max_results?: number;
    max_nodes?: number;
    max_depth?: number;
    scope?: string;
  }): Promise<NativeFindResult> {
    return this.request<NativeFindResult>("find", params, 15000);
  }

  async state(ref: string): Promise<NativeStateResult> {
    return this.request<NativeStateResult>("state", { ref });
  }

  async act(ref: string, action?: string): Promise<NativeActionResult> {
    return this.request<NativeActionResult>("act", { ref, action });
  }

  async focus(ref: string): Promise<{ focused: boolean; tabs: number; method: string; sid: string }> {
    return this.request("focus", { ref });
  }

  async setValue(
    ref: string,
    value: string | number | boolean,
  ): Promise<NativeActionResult> {
    return this.request<NativeActionResult>("set_value", { ref, value });
  }

  async press(ref: string | undefined, keys: string[]): Promise<NativeActionResult> {
    return this.request<NativeActionResult>("press", { ref, keys });
  }

  async type(
    ref: string,
    text: string,
    replace: boolean,
  ): Promise<NativeActionResult> {
    return this.request<NativeActionResult>("type", { ref, text, replace });
  }

  async select(
    ref: string,
    option: string | undefined,
    optionIndex: number | undefined,
  ): Promise<NativeActionResult> {
    return this.request<NativeActionResult>("select", {
      ref,
      option,
      option_index: optionIndex,
    });
  }

  async scroll(
    ref: string | undefined,
    direction: string,
    amount: number,
  ): Promise<NativeActionResult> {
    return this.request<NativeActionResult>("scroll", { ref, direction, amount });
  }

  async navigate(
    url: string,
    newTab = false,
  ): Promise<{ ok: boolean; url: string; new_tab: boolean; sid: string }> {
    return this.request("navigate", { url, new_tab: newTab }, 15000);
  }

  async url(params: {
    pid?: number;
    app?: string;
    window?: string;
  }): Promise<{ url: string; method: string; sid: string }> {
    return this.request("url", params, 10000);
  }

  async close(): Promise<void> {
    this.intentionalClose = true;
    if (!this.process) return;
    try {
      this.process.stdin.write(`${JSON.stringify({ id: 0, op: "shutdown", params: {} })}\n`);
    } catch {
      // ignore
    }
    const child = this.process;
    this.process = null;
    await new Promise<void>((resolve) => {
      const timer = setTimeout(() => {
        child.kill("SIGKILL");
        resolve();
      }, 1000);
      timer.unref?.();
      child.once("exit", () => {
        clearTimeout(timer);
        resolve();
      });
    });
  }

  health(): { running: boolean; sid: string; lastError: string; stderr: string[] } {
    return {
      running: this.running,
      sid: this.sid,
      lastError: this.lastError,
      stderr: this.stderrTail(),
    };
  }
}

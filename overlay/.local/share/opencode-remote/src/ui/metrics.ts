import type { UiMetrics } from "./types.js";

export class Metrics {
  private startedAt = Date.now();
  private calls = 0;
  private errors = 0;
  private cacheHits = 0;
  private atspiScans = 0;
  private browserScans = 0;
  private actions = 0;
  private screenshots = 0;
  private lastMs = 0;
  private totalMs = 0;

  record(ms: number, ok = true): void {
    this.calls += 1;
    this.lastMs = Math.round(ms);
    this.totalMs += ms;
    if (!ok) this.errors += 1;
  }

  cacheHit(): void {
    this.cacheHits += 1;
  }

  atspiScan(): void {
    this.atspiScans += 1;
  }

  browserScan(): void {
    this.browserScans += 1;
  }

  action(): void {
    this.actions += 1;
  }

  screenshot(): void {
    this.screenshots += 1;
  }

  snapshot(): UiMetrics {
    return {
      startedAt: this.startedAt,
      calls: this.calls,
      errors: this.errors,
      cacheHits: this.cacheHits,
      atspiScans: this.atspiScans,
      browserScans: this.browserScans,
      actions: this.actions,
      screenshots: this.screenshots,
      lastMs: this.lastMs,
      totalMs: Math.round(this.totalMs),
    };
  }
}

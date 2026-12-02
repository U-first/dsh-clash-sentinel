/**
 * Background watch scheduler for periodic full evaluation and lightweight health probes.
 * Respects single-flight lock and supports live reconfiguration.
 */

export interface BackgroundSchedulerOptions {
  isBusy: () => boolean;
  onTick: () => Promise<void> | void;
  onHealthTick?: () => Promise<void> | void;
  setIntervalFn?: typeof setInterval;
  clearIntervalFn?: typeof clearInterval;
}

export class BackgroundWatchScheduler {
  private timer: ReturnType<typeof setInterval> | null = null;
  private healthTimer: ReturnType<typeof setInterval> | null = null;
  private enabled = false;
  private intervalSec = 600;
  private healthIntervalSec = 60;
  private readonly setIntervalFn: typeof setInterval;
  private readonly clearIntervalFn: typeof clearInterval;

  constructor(private readonly opts: BackgroundSchedulerOptions) {
    this.setIntervalFn = opts.setIntervalFn ?? setInterval;
    this.clearIntervalFn = opts.clearIntervalFn ?? clearInterval;
  }

  configure(enabled: boolean, intervalSec: number, healthIntervalSec = 60): void {
    const normalizedSec = Math.max(60, Math.min(86_400, Math.round(intervalSec)));
    const normalizedHealthSec = Math.max(15, Math.min(normalizedSec, Math.round(healthIntervalSec)));
    if (
      this.enabled === enabled &&
      this.intervalSec === normalizedSec &&
      this.healthIntervalSec === normalizedHealthSec &&
      (enabled ? this.timer !== null : this.timer === null)
    ) {
      return;
    }
    this.stop();
    this.enabled = enabled;
    this.intervalSec = normalizedSec;
    this.healthIntervalSec = normalizedHealthSec;
    if (!enabled) return;

    this.timer = this.setIntervalFn(() => {
      if (this.opts.isBusy()) return;
      void Promise.resolve(this.opts.onTick()).catch(() => {
        // Tick errors are surfaced via service snapshot/SSE
      });
    }, this.intervalSec * 1000);
    (this.timer as { unref?: () => void })?.unref?.();

    if (this.opts.onHealthTick) {
      this.healthTimer = this.setIntervalFn(() => {
        if (this.opts.isBusy()) return;
        void Promise.resolve(this.opts.onHealthTick?.()).catch(() => {
          // Health tick errors are surfaced via service snapshot/SSE
        });
      }, this.healthIntervalSec * 1000);
      (this.healthTimer as { unref?: () => void })?.unref?.();
    }
  }

  isRunning(): boolean {
    return this.timer !== null;
  }

  getIntervalSec(): number {
    return this.intervalSec;
  }

  getHealthIntervalSec(): number {
    return this.healthIntervalSec;
  }

  stop(): void {
    if (this.timer !== null) {
      this.clearIntervalFn(this.timer);
      this.timer = null;
    }
    if (this.healthTimer !== null) {
      this.clearIntervalFn(this.healthTimer);
      this.healthTimer = null;
    }
    this.enabled = false;
  }
}

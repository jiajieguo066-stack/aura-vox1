import type { Effect } from './risk.ts';

export interface PlannedStep {
  title: string;
  effect?: Effect;
}

/** Anything that carries out intents: a dry run, a local script, a desktop agent. */
export interface AgentAdapter {
  readonly name: string;
  /**
   * `immediate`   the adapter owns the work and can stop it mid-step.
   * `best-effort` the work happens in someone else's process.
   */
  readonly stop: 'immediate' | 'best-effort';
  plan(intent: string, signal: AbortSignal): Promise<PlannedStep[]>;
  execute(step: PlannedStep, signal: AbortSignal): Promise<void>;
  /** Freeze the running step in place. */
  hold?(): void;
  resume?(): void;
  /** Called on every kill, including when no plan is running. */
  kill?(): void;
}

const CLAUSE = /(?:[，,。；;、]\s*)?(?:然后|接着|之后|最后|并且|再(?=[\u4e00-\u9fff])|\band then\b|\bthen\b|\band\b)\s*|[，,。；;]\s*/i;

export function splitIntent(intent: string): string[] {
  return intent
    .split(CLAUSE)
    .map((s) => s.trim().replace(/[.。!！]$/, ''))
    .filter(Boolean);
}

/** Walks through a plan without touching anything. Default, and used by the demo. */
export class DryRunAgent implements AgentAdapter {
  readonly name = 'dry-run';
  readonly stop = 'immediate' as const;
  private readonly stepMs: number;
  private held = false;

  constructor(stepMs = 1_400) {
    this.stepMs = stepMs;
  }

  async plan(intent: string): Promise<PlannedStep[]> {
    return splitIntent(intent).map((title) => ({ title }));
  }

  execute(_step: PlannedStep, signal: AbortSignal): Promise<void> {
    return new Promise((resolve, reject) => {
      let left = this.stepMs;
      let last = performance.now();
      const timer = setInterval(() => {
        const now = performance.now();
        if (!this.held) left -= now - last;
        last = now;
        if (left <= 0) finish(resolve);
      }, 20);
      const onAbort = () => finish(() => reject(signal.reason));
      const finish = (fn: () => void) => {
        clearInterval(timer);
        signal.removeEventListener('abort', onAbort);
        fn();
      };
      if (signal.aborted) onAbort();
      else signal.addEventListener('abort', onAbort);
    });
  }

  hold(): void {
    this.held = true;
  }
  resume(): void {
    this.held = false;
  }
  kill(): void {
    this.held = false;
  }
}

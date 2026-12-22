import type { AgentAdapter, PlannedStep } from './agent.ts';
import { assess, type Tier } from './risk.ts';
import { ASSUMED } from './spec.ts';

export type SessionState = 'idle' | 'planning' | 'running' | 'confirm' | 'held' | 'killed';
/** `aborted` was stopped part-way and may have had effects; `cancelled` never started. */
export type StepStatus = 'pending' | 'running' | 'done' | 'failed' | 'aborted' | 'cancelled';
export type HoldReason = 'press' | 'link-lost' | 'hud';

export interface StepView {
  id: string;
  title: string;
  tier: Tier;
  reason: string;
  status: StepStatus;
}

export interface SessionView {
  state: SessionState;
  epoch: number;
  intent: string | null;
  steps: StepView[];
  holdReason: HoldReason | null;
  error: string | null;
}

export interface SessionOptions {
  agent: AgentAdapter;
  now: () => number;
  changed: () => void;
  audit: (event: string, detail: string) => void;
}

/** What was on screen at the instant of a press. The gesture is judged against this. */
export interface PressContext {
  state: SessionState;
  stepId: string | null;
  /** How long the current confirmation had been visible. */
  confirmAgeMs: number;
  lockedOut: boolean;
}

/** A confirmation must be visible this long before a press can count as consent. */
export const MIN_CONFIRM_VISIBLE_MS = 500;

class Superseded extends Error {}

/**
 * Runs one plan at a time and owns the stop semantics.
 *
 * Every plan gets an epoch. A kill bumps the epoch, so work that finishes
 * late belongs to a dead epoch and can change nothing.
 */
export class AgentSession {
  private readonly o: SessionOptions;
  private phase: 'idle' | 'planning' | 'running' | 'confirm' = 'idle';
  private holdReason: HoldReason | null = null;
  private killed = false;
  private killedAt = -Infinity;
  private epoch = 0;
  private intent: string | null = null;
  private steps: StepView[] = [];
  private error: string | null = null;
  private abort: AbortController | null = null;
  private approvedStep: string | null = null;
  private confirmSince = 0;
  private wakers = new Set<() => void>();

  constructor(options: SessionOptions) {
    this.o = options;
  }

  get state(): SessionState {
    if (this.killed) return 'killed';
    if (this.holdReason) return 'held';
    return this.phase;
  }

  /** True while a plan exists that could still act. */
  get active(): boolean {
    return !this.killed && this.phase !== 'idle';
  }

  view(): SessionView {
    return {
      state: this.state,
      epoch: this.epoch,
      intent: this.intent,
      steps: this.steps.map((s) => ({ ...s })),
      holdReason: this.holdReason,
      error: this.error,
    };
  }

  pressContext(): PressContext {
    return {
      state: this.state,
      stepId: this.currentStep()?.id ?? null,
      confirmAgeMs: this.phase === 'confirm' ? this.o.now() - this.confirmSince : 0,
      lockedOut: this.killed && this.o.now() - this.killedAt < ASSUMED.killLockoutMs,
    };
  }

  /** Resolves when the plan has finished, failed or been killed. */
  async submit(intent: string, source: string): Promise<boolean> {
    const text = intent.trim();
    if (!text || this.killed || this.active) {
      this.o.audit('intent-refused', this.killed ? '急停锁定中' : this.active ? '已有任务在执行' : '空指令');
      return false;
    }
    const epoch = ++this.epoch;
    const abort = (this.abort = new AbortController());
    this.intent = text;
    this.steps = [];
    this.error = null;
    this.phase = 'planning';
    this.o.audit('intent', `${source}：${text}`);
    this.o.changed();
    let current: StepView | undefined;
    try {
      const planned = await this.o.agent.plan(text, abort.signal);
      await this.until(epoch, () => !this.holdReason);
      this.steps = planned.map((p, i) => ({ id: `${epoch}.${i + 1}`, title: p.title, ...assess(p.title, p.effect), status: 'pending' }));
      this.phase = 'running';
      this.o.changed();
      for (let i = 0; i < this.steps.length; i++) {
        current = this.steps[i]!;
        await this.until(epoch, () => !this.holdReason);
        if (current.tier === 2) await this.waitForApproval(epoch, current);
        await this.runStep(epoch, current, planned[i]!, abort.signal);
      }
      await this.until(epoch, () => !this.holdReason);
      this.o.audit('done', text);
    } catch (e) {
      if (e instanceof Superseded || epoch !== this.epoch) return false;
      this.error = e instanceof Error ? e.message : String(e);
      if (current) current.status = 'failed';
      for (const s of this.steps) if (s.status === 'pending') s.status = 'cancelled';
      this.o.audit('failed', this.error);
      this.phase = 'idle';
      if (this.holdReason) this.o.agent.resume?.();
      this.holdReason = null;
      this.o.changed();
      return false;
    }
    this.phase = 'idle';
    this.o.changed();
    return true;
  }

  hold(reason: HoldReason): boolean {
    if (!this.active || this.holdReason) return false;
    this.holdReason = reason;
    // Consent given before a pause does not survive it.
    this.approvedStep = null;
    this.o.agent.hold?.();
    this.o.audit('hold', reason);
    this.notify();
    return true;
  }

  resume(): boolean {
    if (!this.active || !this.holdReason) return false;
    this.holdReason = null;
    if (this.phase === 'confirm') this.confirmSince = this.o.now();
    this.o.agent.resume?.();
    this.o.audit('resume', this.intent ?? '');
    this.notify();
    return true;
  }

  /** Approve exactly the step that was on screen when the key went down. */
  approve(ctx: PressContext): boolean {
    const step = this.currentStep();
    if (this.state !== 'confirm' || ctx.state !== 'confirm' || !step || step.id !== ctx.stepId) return false;
    if (ctx.confirmAgeMs < MIN_CONFIRM_VISIBLE_MS) {
      this.o.audit('approve-ignored', '确认提示出现时间过短');
      return false;
    }
    this.approvedStep = step.id;
    this.o.audit('approve', step.title);
    this.notify();
    return true;
  }

  kill(reason: string): void {
    this.epoch++;
    this.abort?.abort(new Error('killed'));
    this.abort = null;
    this.o.agent.kill?.();
    for (const s of this.steps) {
      if (s.status === 'running') {
        s.status = 'aborted';
        this.o.audit('aborted', s.title);
      } else if (s.status === 'pending') s.status = 'cancelled';
    }
    this.killed = true;
    this.killedAt = this.o.now();
    this.phase = 'idle';
    this.holdReason = null;
    this.approvedStep = null;
    this.o.audit('kill', reason);
    this.notify();
  }

  rearm(ctx: PressContext): boolean {
    if (!this.killed || ctx.state !== 'killed' || ctx.lockedOut) return false;
    this.killed = false;
    this.intent = null;
    this.steps = [];
    this.o.audit('rearm', '已解除急停锁定');
    this.notify();
    return true;
  }

  private currentStep(): StepView | undefined {
    return this.steps.find((s) => s.status === 'pending' || s.status === 'running');
  }

  private async waitForApproval(epoch: number, step: StepView): Promise<void> {
    this.phase = 'confirm';
    this.confirmSince = this.o.now();
    this.o.changed();
    await this.until(epoch, () => !this.holdReason && this.approvedStep === step.id);
    this.approvedStep = null;
    this.phase = 'running';
  }

  private async runStep(epoch: number, view: StepView, step: PlannedStep, signal: AbortSignal): Promise<void> {
    view.status = 'running';
    this.o.changed();
    await this.o.agent.execute(step, signal);
    if (epoch !== this.epoch) throw new Superseded();
    view.status = 'done';
    this.o.audit('step', view.title);
    this.o.changed();
  }

  private async until(epoch: number, ready: () => boolean): Promise<void> {
    for (;;) {
      if (epoch !== this.epoch) throw new Superseded();
      if (ready()) return;
      await new Promise<void>((r) => this.wakers.add(r));
    }
  }

  private notify(): void {
    const wake = [...this.wakers];
    this.wakers.clear();
    for (const w of wake) w();
    this.o.changed();
  }
}

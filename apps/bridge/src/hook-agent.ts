import { spawn, type ChildProcess } from 'node:child_process';
import type { AgentAdapter, PlannedStep } from '@aura/core';

/** Each entry is an argument vector. No shell is involved, so spoken text is never interpreted as one. */
export interface HookConfig {
  name?: string;
  /** Receives the intent on stdin. Exit code 0 means done. */
  run: string[];
  onHold?: string[];
  onResume?: string[];
  onKill?: string[];
}

export function parseHookConfig(raw: unknown): HookConfig {
  const c = raw as Record<string, unknown>;
  const argv = (key: string, required = false) => {
    const v = c?.[key];
    if (v === undefined && !required) return undefined;
    if (!Array.isArray(v) || !v.length || !v.every((x) => typeof x === 'string')) {
      throw new Error(`执行端配置中的 ${key} 必须是非空字符串数组`);
    }
    return v as string[];
  };
  return {
    name: typeof c?.name === 'string' ? c.name : undefined,
    run: argv('run', true)!,
    onHold: argv('onHold'),
    onResume: argv('onResume'),
    onKill: argv('onKill'),
  };
}

/**
 * Drives any external agent through commands the owner configures.
 *
 * The command runs in its own process group, which is suspended on hold and
 * destroyed on kill. That reaches the command and its children, not work it has
 * handed to another application; `onKill` is where to stop that one too.
 */
export class HookAgent implements AgentAdapter {
  readonly name: string;
  readonly stop = 'best-effort' as const;
  private readonly config: HookConfig;
  private child: ChildProcess | null = null;

  constructor(config: HookConfig) {
    this.config = config;
    this.name = config.name ?? 'hook';
  }

  async plan(intent: string): Promise<PlannedStep[]> {
    // An outside agent plans for itself, so the whole intent is one step and is judged as a whole.
    return [{ title: intent }];
  }

  execute(step: PlannedStep, signal: AbortSignal): Promise<void> {
    return new Promise((resolve, reject) => {
      signal.throwIfAborted();
      const [cmd, ...args] = this.config.run;
      const child = spawn(cmd!, args, { detached: true, stdio: ['pipe', 'ignore', 'pipe'] });
      this.child = child;
      let stderr = '';
      child.stderr!.on('data', (d: Buffer) => { stderr = (stderr + d).slice(-400); });
      child.stdin!.on('error', () => {}); // The command may exit without reading its input.
      child.stdin!.end(step.title);
      const onAbort = () => {
        this.signal('SIGKILL');
        reject(signal.reason);
      };
      signal.addEventListener('abort', onAbort, { once: true });
      const settle = () => {
        signal.removeEventListener('abort', onAbort);
        if (this.child === child) this.child = null;
      };
      child.on('error', (e) => { settle(); reject(e); });
      child.on('exit', (code, sig) => {
        settle();
        if (code === 0) resolve();
        else reject(new Error(stderr.trim() || `命令退出：${sig ?? code}`));
      });
    });
  }

  hold(): void {
    this.signal('SIGSTOP');
    this.hook(this.config.onHold);
  }

  resume(): void {
    this.signal('SIGCONT');
    this.hook(this.config.onResume);
  }

  kill(): void {
    this.signal('SIGKILL');
    this.hook(this.config.onKill);
  }

  private signal(sig: NodeJS.Signals): void {
    const pid = this.child?.pid;
    if (!pid) return;
    try {
      process.kill(-pid, sig);
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'ESRCH') throw e;
    }
  }

  private hook(argv: string[] | undefined): void {
    if (!argv) return;
    const [cmd, ...args] = argv;
    spawn(cmd!, args, { stdio: 'ignore' }).on('error', (e) => console.error(`[hook] ${cmd}: ${e.message}`));
  }
}

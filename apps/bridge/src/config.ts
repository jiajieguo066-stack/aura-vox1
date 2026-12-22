import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { DryRunAgent, LocalAnalyzer, type AgentAdapter, type Analyzer, type Transcriber } from '@aura/core';
import { HookAgent, parseHookConfig } from './hook-agent.ts';
import { HttpTranscriber } from './transcriber.ts';

export interface Config {
  host: string;
  port: number;
  dataDir: string;
  token: string;
  agent: AgentAdapter;
  analyzer: Analyzer;
  transcriber: Transcriber | null;
  devOrigins: string[];
}

export async function loadConfig(env: NodeJS.ProcessEnv): Promise<Config> {
  const dataDir = resolve(env.AURA_DATA_DIR || join(homedir(), '.aura-vox1'));
  mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  const port = Number(env.AURA_PORT || 4170);
  if (!Number.isInteger(port) || port < 0 || port > 65_535) throw new Error('AURA_PORT 无效');
  return {
    host: env.AURA_HOST || '127.0.0.1',
    port,
    dataDir,
    token: env.AURA_TOKEN || savedToken(join(dataDir, 'token')),
    agent: env.AURA_AGENT_CONFIG
      ? new HookAgent(parseHookConfig(JSON.parse(readFileSync(env.AURA_AGENT_CONFIG, 'utf8'))))
      : new DryRunAgent(),
    analyzer: await chooseAnalyzer(env),
    transcriber: env.AURA_ASR_URL
      ? new HttpTranscriber({ url: env.AURA_ASR_URL, key: env.AURA_ASR_KEY, model: env.AURA_ASR_MODEL })
      : null,
    devOrigins: env.AURA_DEV_ORIGIN ? [env.AURA_DEV_ORIGIN] : [],
  };
}

async function chooseAnalyzer(env: NodeJS.ProcessEnv): Promise<Analyzer> {
  const choice = env.AURA_ANALYZER || 'local';
  if (choice === 'local') return new LocalAnalyzer();
  if (choice !== 'claude') throw new Error(`AURA_ANALYZER 只能是 local 或 claude，当前为 ${choice}`);
  if (!env.AURA_CLAUDE_MODEL) throw new Error('使用 claude 分析时需要设置 AURA_CLAUDE_MODEL');
  const { ClaudeAnalyzer } = await import('./claude-analyzer.ts');
  return new ClaudeAnalyzer(env.AURA_CLAUDE_MODEL);
}

function savedToken(file: string): string {
  if (existsSync(file)) return readFileSync(file, 'utf8').trim();
  const token = randomBytes(24).toString('base64url');
  writeFileSync(file, token, { mode: 0o600 });
  return token;
}

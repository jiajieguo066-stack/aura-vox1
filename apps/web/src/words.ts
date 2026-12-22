import type { HubState, Mode, RecordingSource, Tier } from '@aura/core';

export const MODE_WORD: Record<Mode, string> = { wear: '佩戴', record: '记录', command: '指挥' };
export const MODE_HINT: Record<Mode, string> = {
  wear: '全天佩戴，不录音，不接收指令',
  record: '按一下开始或结束录音，连按两下做标记',
  command: '按一下说话，再按一下执行，连按两下急停',
};
export const SOURCE_WORD: Record<RecordingSource, string> = {
  live: '耳机', 'offline-sync': '离线取回', phone: '手机', import: '导入', sample: '示例',
};
export const TIER_WORD: Record<Tier, string> = { 0: '只读', 1: '可撤销', 2: '需按键' };

export type Tone = 'calm' | 'live' | 'ask' | 'hold' | 'stop' | 'off';
export interface Headline {
  tone: Tone;
  word: string;
  /** What the one physical key does right now. */
  key: string;
}

export function headline(s: HubState | null): Headline {
  if (!s) return { tone: 'off', word: '桥接未连接', key: '请确认本机的 AURA 桥接服务正在运行' };
  const state = s.session.state;
  if (state === 'killed') return { tone: 'stop', word: '已急停', key: s.link.connected ? '停顿一秒后按一下，解除锁定' : '连接耳机后按一下，解除锁定' };
  if (!s.link.connected) {
    return state === 'held'
      ? { tone: 'hold', word: '链路中断，已冻结', key: '重新连接后按一下继续' }
      : { tone: 'off', word: '耳机未连接', key: '没有急停键时，不会执行任何指令' };
  }
  switch (state) {
    case 'held':
      return { tone: 'hold', word: '已冻结', key: '按一下继续，连按两下终止' };
    case 'confirm':
      return { tone: 'ask', word: '等你按键', key: '按一下耳机同意这一步，连按两下终止' };
    case 'planning':
      return { tone: 'live', word: '正在规划', key: '碰一下立即冻结，连按两下终止' };
    case 'running':
      return { tone: 'live', word: '正在执行', key: '碰一下立即冻结，连按两下终止' };
  }
  if (s.listening) return { tone: 'live', word: '在听你说', key: '说完按一下执行，连按两下取消' };
  if (s.recording) return { tone: 'live', word: '正在录音', key: '按一下结束，连按两下做标记' };
  return { tone: 'calm', word: s.mode === 'command' ? '待命' : `${MODE_WORD[s.mode]}模式`, key: s.mode === 'wear' ? '长按切换模式' : `${MODE_HINT[s.mode]}，长按切换模式` };
}

export function voiceWord(s: HubState): string {
  switch (s.gate.decision) {
    case 'wearer': return '佩戴者在说话';
    case 'bystander': return '旁人在说话，已忽略';
    case 'stranger': return '不是已录入的声音，已忽略';
    case 'pending': return s.gate.enrolled ? '正在辨认声音' : '听到佩戴者，尚未录入声纹';
    case 'silence': return '安静';
  }
}

export const clock = (ms: number) => {
  const s = Math.floor(ms / 1000);
  const mm = String(Math.floor(s / 60) % 60).padStart(2, '0');
  const ss = String(s % 60).padStart(2, '0');
  return s >= 3600 ? `${Math.floor(s / 3600)}:${mm}:${ss}` : `${mm}:${ss}`;
};

export function dayWord(at: number, now = Date.now()): string {
  const day = (t: number) => new Date(t).setHours(0, 0, 0, 0);
  const diff = Math.round((day(now) - day(at)) / 86_400_000);
  if (diff === 0) return '今天';
  if (diff === 1) return '昨天';
  return new Date(at).toLocaleDateString('zh-CN', { month: 'long', day: 'numeric', weekday: 'short' });
}
export const timeWord = (at: number) => new Date(at).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', hour12: false });
export const dueWord = (iso: string) => {
  const [, m, d] = iso.split('-').map(Number);
  return `${m} 月 ${d} 日前`;
};

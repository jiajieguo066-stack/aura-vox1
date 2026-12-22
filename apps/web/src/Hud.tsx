import { useState, type FormEvent } from 'react';
import type { AuraClient } from './client.ts';
import { useHub } from './use-hub.ts';
import { headline, MODE_WORD, TIER_WORD, timeWord, voiceWord } from './words.ts';

const STEP_WORD = { pending: '等待', running: '进行中', done: '完成', failed: '失败', aborted: '中途中断', cancelled: '未执行' } as const;

export function Hud({ client }: { client: AuraClient }) {
  const s = useHub(client);
  const [text, setText] = useState('');
  const h = headline(s);
  const active = s !== null && ['planning', 'running', 'confirm', 'held'].includes(s.session.state);
  const canType = s !== null && s.link.connected && !active && s.session.state !== 'killed';

  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (!canType || !text.trim()) return;
    client.send({ type: 'intent', text });
    setText('');
  };

  return (
    <section className={`hud ${h.tone}`} aria-label="桌面 HUD">
      <header>
        <h2 aria-live="polite">{h.word}</h2>
        {s && <span>{MODE_WORD[s.mode]}</span>}
      </header>
      <p className="key">{h.key}</p>

      {s?.link.connected && (
        <div className="voice">
          <meter min={0} max={1} value={s.gate.level} aria-label="麦克风音量" />
          <span>{voiceWord(s)}</span>
        </div>
      )}

      {s?.session.intent && (
        <div className="plan">
          <p className="intent">{s.session.intent}</p>
          <ol>
            {s.session.steps.map((x) => (
              <li key={x.id} className={x.status} title={x.reason}>
                <span>{x.title}</span>
                <em className={`tier${x.tier}`}>{TIER_WORD[x.tier]}</em>
                <small>{s.session.state === 'confirm' && x.status === 'pending' && x === s.session.steps.find((y) => y.status === 'pending') ? '等你按键' : STEP_WORD[x.status]}</small>
              </li>
            ))}
          </ol>
          {s.session.error && <p className="error" role="alert">{s.session.error}</p>}
        </div>
      )}

      <form onSubmit={submit}>
        <input
          id="hud-intent" aria-label="键入指令" value={text} disabled={!canType} maxLength={2000} autoComplete="off"
          onChange={(e) => setText(e.target.value)} placeholder={canType ? '也可以在这里键入指令' : active ? '当前任务结束后可输入' : '暂不可输入'}
        />
        <button disabled={!canType || !text.trim()}>执行</button>
      </form>
      <div className="stops">
        <button type="button" disabled={!active || s?.session.state === 'held'} onClick={() => client.send({ type: 'hold' })}>冻结</button>
        <button type="button" className="kill" disabled={!s || s.session.state === 'killed'} onClick={() => client.send({ type: 'kill' })}>急停</button>
      </div>

      {s && (
        <details>
          <summary>操作记录</summary>
          <ul>
            {s.audit.map((a, i) => <li key={`${a.at}-${s.audit.length - i}`}><time>{timeWord(a.at)}</time> {AUDIT_WORD[a.event] ?? a.event} <span>{AUDIT_DETAIL[a.detail] ?? a.detail}</span></li>)}
          </ul>
          <p>执行端：{s.agent.name}（{s.agent.stop === 'immediate' ? '可立即停止' : '外部程序，急停只能尽力而为'}）</p>
        </details>
      )}
    </section>
  );
}

const AUDIT_WORD: Record<string, string> = {
  link: '链路', mode: '模式', intent: '指令', 'intent-refused': '拒绝执行', hold: '冻结', resume: '继续', approve: '按键同意',
  'approve-ignored': '忽略按键', kill: '急停', rearm: '解锁', step: '完成步骤', aborted: '中途中断', done: '任务完成', failed: '任务失败', voice: '语音',
  record: '录音', mark: '标记', sync: '同步', enrol: '声纹', delete: '删除录音',
};
const AUDIT_DETAIL: Record<string, string> = { press: '耳机按键', 'link-lost': '链路中断', hud: 'HUD 按钮', wear: '佩戴', record: '记录', command: '指挥' };

import { useEffect, useRef, useState, type ReactNode } from 'react';
import { BRIEF, MODES, recordingHours, type Recording } from '@aura/core';
import type { AuraClient } from './client.ts';
import { useHub } from './use-hub.ts';
import { clock, dayWord, dueWord, MODE_HINT, MODE_WORD, SOURCE_WORD, timeWord } from './words.ts';

type Tab = 'recordings' | 'actions' | 'device';

export function Memory({ client, microphone }: { client: AuraClient; microphone: boolean }) {
  const s = useHub(client);
  const [tab, setTab] = useState<Tab>('recordings');
  const [query, setQuery] = useState('');
  const [rows, setRows] = useState<Recording[] | null>(null);
  const [openId, setOpenId] = useState<string | null>(null);
  const [importing, setImporting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const revision = s?.libraryRevision;
  useEffect(() => {
    if (revision === undefined) return;
    let stale = false;
    client.list(tab === 'recordings' ? query.trim() : '').then(
      (r) => { if (!stale) setRows(r); },
      (e: Error) => { if (!stale) setError(e.message); },
    );
    return () => { stale = true; };
  }, [client, revision, query, tab]);

  /** Runs a request and shows its failure instead of dropping it. */
  const attempt = async <T,>(work: Promise<T>): Promise<T | undefined> => {
    setError(null);
    try {
      return await work;
    } catch (e) {
      setError((e as Error).message);
      return undefined;
    }
  };

  const open = rows?.find((r) => r.id === openId);
  const alert = error && <p className="error" role="alert">{error}</p>;

  if (open) {
    return (
      <section className="memory" aria-label="记忆 App">
        {alert}
        <Detail key={open.id} r={open} client={client} attempt={attempt} close={() => setOpenId(null)} />
      </section>
    );
  }
  return (
    <section className="memory" aria-label="记忆 App">
      <nav>
        {([['recordings', '录音'], ['actions', '待办'], ['device', '设备']] as const).map(([k, w]) => (
          <button key={k} type="button" aria-current={tab === k ? 'page' : undefined} onClick={() => setTab(k)}>{w}</button>
        ))}
      </nav>
      {alert}
      {tab === 'recordings' && (
        <>
          <input id="search" type="search" aria-label="搜索录音" placeholder="搜索说过的话" value={query} onChange={(e) => setQuery(e.target.value)} />
          <List rows={rows} searching={query.trim() !== ''} open={setOpenId} liveId={s?.recording?.id} liveMs={s?.recording?.durationMs} />
          {importing
            ? <Paste label="粘贴文字稿，每行一句，可带时间和姓名" action="生成纪要" cancel={() => setImporting(false)} submit={async (t) => {
                const r = await attempt(client.importText(t));
                if (r) { setImporting(false); setOpenId(r.id); }
              }} />
            : <Capture client={client} microphone={microphone} attempt={attempt} importText={() => setImporting(true)} />}
        </>
      )}
      {tab === 'actions' && <Actions rows={rows} client={client} attempt={attempt} open={setOpenId} />}
      {tab === 'device' && <Device client={client} />}
    </section>
  );
}

type Attempt = <T>(work: Promise<T>) => Promise<T | undefined>;

function List({ rows, searching, open, liveId, liveMs }: { rows: Recording[] | null; searching: boolean; open: (id: string) => void; liveId?: string; liveMs?: number }) {
  if (!rows) return <p className="empty">正在读取…</p>;
  if (!rows.length) return <p className="empty">{searching ? '没有找到说过这些话的录音' : '还没有录音。把耳机切到记录模式，按一下开始。'}</p>;
  let day = '';
  return (
    <ul className="list">
      {rows.map((r) => {
        const d = dayWord(r.startedAt);
        const head = d !== day;
        day = d;
        const live = r.id === liveId;
        const todo = r.analysis?.actions.filter((a) => !a.done).length ?? 0;
        return (
          <li key={r.id}>
            {head && <h3>{d}</h3>}
            <button type="button" onClick={() => open(r.id)} disabled={live}>
              <strong>{live ? '正在录音' : r.analysis?.title ?? (r.status === 'transcribing' ? '正在识别…' : '待补充文字稿')}</strong>
              <span>{timeWord(r.startedAt)}　{clock(live ? liveMs ?? 0 : r.durationMs)}　{SOURCE_WORD[r.source]}{todo > 0 && <b>{todo} 项待办</b>}</span>
            </button>
          </li>
        );
      })}
    </ul>
  );
}

function Capture({ client, microphone, attempt, importText }: { client: AuraClient; microphone: boolean; attempt: Attempt; importText: () => void }) {
  const s = useHub(client);
  const recorder = useRef<{ media: MediaRecorder; startedAt: number } | null>(null);
  const [phone, setPhone] = useState(false);
  useEffect(() => () => recorder.current?.media.stop(), []);

  const startPhone = async () => {
    const stream = await attempt(navigator.mediaDevices?.getUserMedia({ audio: true }) ?? Promise.reject(new Error('此页面无法使用麦克风，请通过 https 或本机地址打开')));
    if (!stream) return;
    const media = new MediaRecorder(stream);
    const parts: Blob[] = [];
    const startedAt = Date.now();
    media.ondataavailable = (e) => { if (e.data.size) parts.push(e.data); };
    media.onstop = () => {
      stream.getTracks().forEach((t) => t.stop());
      recorder.current = null;
      setPhone(false);
      void attempt(client.uploadAudio(new Blob(parts, { type: media.mimeType }), startedAt, Date.now() - startedAt));
    };
    // Regular slices mean a long recording is not lost if the last chunk fails.
    media.start(5_000);
    recorder.current = { media, startedAt };
    setPhone(true);
  };

  const headset = s?.recording != null;
  return (
    <div className="capture">
      {headset
        ? <button type="button" className="rec on" onClick={() => client.send({ type: 'record', on: false })}>结束录音</button>
        : phone
          ? <button type="button" className="rec on" onClick={() => recorder.current?.media.stop()}>结束手机录音</button>
          : s?.link.connected
            ? <button type="button" className="rec" onClick={() => client.send({ type: 'record', on: true })}>用耳机录音</button>
            : <button type="button" className="rec" disabled={!microphone || !s} onClick={() => void startPhone()}>用手机录音</button>}
      <button type="button" onClick={importText}>导入文字稿</button>
    </div>
  );
}

function Paste({ label, action, submit, cancel }: { label: string; action: string; submit: (text: string) => Promise<void>; cancel?: () => void }) {
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  return (
    <form className="paste" onSubmit={(e) => { e.preventDefault(); setBusy(true); void submit(text).finally(() => setBusy(false)); }}>
      <label htmlFor="paste-text">{label}</label>
      <textarea id="paste-text" rows={5} value={text} onChange={(e) => setText(e.target.value)} placeholder={'[00:12] 林工：下周三之前给出报价。'} />
      <div>
        <button className="primary" disabled={busy || !text.trim()}>{busy ? '正在整理…' : action}</button>
        {cancel && <button type="button" onClick={cancel}>取消</button>}
      </div>
    </form>
  );
}

function ActionRow({ r, index, client, attempt }: { r: Recording; index: number; client: AuraClient; attempt: Attempt }) {
  const a = r.analysis!.actions[index]!;
  return (
    <label className={a.done ? 'todo done' : 'todo'}>
      <input type="checkbox" id={`todo-${r.id}-${index}`} checked={a.done} onChange={(e) => void attempt(client.setAction(r.id, index, e.target.checked))} />
      <span>{a.text}{(a.owner || a.due) && <small>{[a.owner, a.due && dueWord(a.due)].filter(Boolean).join('　')}</small>}</span>
    </label>
  );
}

function Actions({ rows, client, attempt, open }: { rows: Recording[] | null; client: AuraClient; attempt: Attempt; open: (id: string) => void }) {
  const withActions = rows?.filter((r) => r.analysis?.actions.length) ?? [];
  if (!withActions.length) return <p className="empty">录音里提到的待办会汇总到这里。</p>;
  return (
    <div className="actions">
      {withActions.map((r) => (
        <section key={r.id}>
          <button type="button" className="from" onClick={() => open(r.id)}>{r.analysis!.title}</button>
          {r.analysis!.actions.map((_, i) => <ActionRow key={i} r={r} index={i} client={client} attempt={attempt} />)}
        </section>
      ))}
    </div>
  );
}

function Detail({ r, client, attempt, close }: { r: Recording; client: AuraClient; attempt: Attempt; close: () => void }) {
  const [src, setSrc] = useState<string | null>(null);
  const [asking, setAsking] = useState(false);
  const player = useRef<HTMLAudioElement>(null);
  useEffect(() => () => { if (src) URL.revokeObjectURL(src); }, [src]);
  const a = r.analysis;
  const seek = (ms: number) => {
    if (!player.current) return;
    player.current.currentTime = ms / 1000;
    void player.current.play();
  };
  const block = (title: string, items: ReactNode[]) => items.length > 0 && <><h3>{title}</h3><ul>{items.map((x, i) => <li key={i}>{x}</li>)}</ul></>;
  return (
    <article>
      <button type="button" className="back" onClick={close}>返回</button>
      <h2>{a?.title ?? '待补充文字稿'}</h2>
      <p className="meta">{dayWord(r.startedAt)} {timeWord(r.startedAt)}　{clock(r.durationMs)}　{SOURCE_WORD[r.source]}</p>
      {r.note && <p className="note">{r.note}</p>}
      {r.audioType && (src
        ? <audio ref={player} controls autoPlay src={src} />
        : <button type="button" onClick={async () => { const b = await attempt(client.audio(r.id)); if (b) setSrc(URL.createObjectURL(b)); }}>播放录音</button>)}
      {a && (
        <>
          {block('要点', a.summary)}
          {block('决定', a.decisions)}
          {a.actions.length > 0 && <><h3>待办</h3>{a.actions.map((_, i) => <ActionRow key={i} r={r} index={i} client={client} attempt={attempt} />)}</>}
          {block('待回答', a.questions)}
        </>
      )}
      {r.status === 'needs-transcript' && <Paste label="粘贴这段录音的文字稿" action="生成纪要" submit={async (t) => { await attempt(client.addTranscript(r.id, t)); }} />}
      {r.segments.length > 0 && (
        <>
          <h3>全文</h3>
          <ol className="transcript">
            {r.segments.map((x, i) => (
              <li key={i} className={r.marks.some((m) => m >= x.startMs && m < x.endMs) ? 'marked' : undefined}>
                {src ? <button type="button" onClick={() => seek(x.startMs)}>{clock(x.startMs)}</button> : <time>{clock(x.startMs)}</time>}
                <p>{x.speaker && <b>{x.speaker}</b>}{x.text}</p>
              </li>
            ))}
          </ol>
        </>
      )}
      <div className="remove">
        {asking
          ? <><span>删除后无法恢复</span><button type="button" className="danger" onClick={() => void attempt(client.remove(r.id)).then(close)}>删除录音和文字</button><button type="button" onClick={() => setAsking(false)}>保留</button></>
          : <button type="button" onClick={() => setAsking(true)}>删除</button>}
      </div>
    </article>
  );
}

function Device({ client }: { client: AuraClient }) {
  const s = useHub(client);
  if (!s) return <p className="empty">桥接服务未连接</p>;
  const d = s.device;
  const free = BRIEF.flashBytes - (d?.flashUsed ?? 0);
  const busy = ['planning', 'running', 'confirm', 'held'].includes(s.session.state);
  return (
    <div className="device">
      <dl>
        <div><dt>电量</dt><dd>{d ? `${d.battery}%` : '未知'}</dd></div>
        <div><dt>离线可录</dt><dd>{d ? `${Math.floor(recordingHours(free))} 小时` : '未知'}</dd></div>
      </dl>
      <p>{s.link.connected ? (d?.docked ? '耳机已放入会议仓' : '耳机已连接') : '耳机未连接'}{s.syncing.length > 0 && `，正在取回 ${s.syncing.length} 段离线录音`}</p>
      <h3>模式</h3>
      <div className="modes" role="group" aria-label="模式">
        {MODES.map((m) => <button key={m} type="button" aria-pressed={s.mode === m} disabled={!s.link.connected || busy} onClick={() => client.send({ type: 'mode', mode: m })}>{MODE_WORD[m]}</button>)}
      </div>
      <p>{MODE_HINT[s.mode]}</p>
      <h3>声纹</h3>
      <p>{s.gate.enrolling ? '请佩戴耳机，用正常音量连续说话五秒以上。' : s.gate.enrolled ? '已录入，只保存在本机。它用来减少误触发，不是身份认证。' : '尚未录入，语音指令不可用。'}</p>
      <button type="button" disabled={!s.link.connected} onClick={() => client.send({ type: 'enrol', on: !s.gate.enrolling })}>{s.gate.enrolling ? '说完了' : s.gate.enrolled ? '重新录入' : '录入声纹'}</button>
      <h3>数据去向</h3>
      <p>录音和文字保存在本机。语音识别：{s.transcriber ?? '未配置'}。纪要：{s.analyzer === 'local' ? '本地规则，不联网' : `${s.analyzer}，文字稿会发送到该服务`}。</p>
    </div>
  );
}

export interface Segment {
  startMs: number;
  endMs: number;
  speaker: string;
  text: string;
}

export interface ActionItem {
  text: string;
  owner: string | null;
  /** ISO date, when the sentence names one. */
  due: string | null;
  done: boolean;
}

export interface Analysis {
  title: string;
  summary: string[];
  decisions: string[];
  actions: ActionItem[];
  questions: string[];
  keywords: string[];
  engine: string;
}

export interface Analyzer {
  readonly name: string;
  analyze(segments: Segment[], recordedAt: number): Promise<Analysis>;
}

const DECISION = /(决定|定了|确定(?:下来|了|用|为)|就这么(?:定|办)|达成一致|拍板|结论是|同意|\bdecided\b|\bagreed\b|\bwe(?:'ll| will) go with\b)/i;
const ACTION = /(负责|跟进|我来|你来|需要(?:在|把|去|完成|提交|准备)|请你|麻烦你|记得|务必|之前(?:给|完成|交|发|搞定)|前(?:给|完成|交|发|搞定|出)|待办|\baction item\b|\btodo\b|\bwill (?:send|do|finish|prepare|follow)\b|\bneeds? to\b|\bplease\b)/i;
const QUESTION = /([？?]$|吗[。.]?$|呢[。.]?$)/;
const FILLER = /^(嗯+|啊+|呃+|哦+|好的?|对+|是的?|行|那个|那就|那么|就是|okay|ok|yeah|yes|um+|uh+)[，,。.!！\s]*/i;
const STOP = new Set(
  '我们 你们 他们 这个 那个 一个 一下 就是 然后 因为 所以 如果 但是 可以 需要 没有 什么 怎么 现在 已经 还是 或者 以及 进行 的话 大家 时候 应该 可能 觉得 知道 这样 那么 而且 不是 自己 其实 问题 之前 之后 负责 今天 明天 下周 本周 the and for that this with you are was have will from they our not but can what about just'.split(' '),
);

/** Rule-based analysis that never leaves the machine. Works on Chinese and English. */
export class LocalAnalyzer implements Analyzer {
  readonly name = 'local';

  async analyze(segments: Segment[], recordedAt: number): Promise<Analysis> {
    const sentences = segments.flatMap((s) =>
      splitSentences(s.text).map((text) => ({ text: stripFiller(text), speaker: s.speaker })),
    ).filter((s) => s.text.length >= 2);
    const freq = new Map<string, number>();
    for (const s of sentences) for (const w of new Set(words(s.text))) freq.set(w, (freq.get(w) ?? 0) + 1);
    const keywords = [...freq].sort((a, b) => b[1] - a[1] || b[0].length - a[0].length).slice(0, 6).map(([w]) => w);

    const decisions = unique(sentences.filter((s) => DECISION.test(s.text) && !QUESTION.test(s.text)).map((s) => s.text));
    const actions = sentences
      .filter((s) => ACTION.test(s.text) && !QUESTION.test(s.text))
      .map((s) => ({ text: s.text, owner: findOwner(s.text, s.speaker), due: findDue(s.text, recordedAt), done: false }));
    const questions = unique(sentences.filter((s) => QUESTION.test(s.text) && s.text.length > 4).map((s) => s.text));

    const scored = sentences.map((s, i) => {
      const w = words(s.text);
      const tf = w.reduce((n, x) => n + (freq.get(x) ?? 0), 0) / Math.sqrt(w.length + 1);
      const cue = DECISION.test(s.text) ? 3 : ACTION.test(s.text) ? 1.5 : /\d/.test(s.text) ? 1 : 0;
      return { text: s.text, i, score: w.length < 3 || QUESTION.test(s.text) ? 0 : tf + cue };
    });
    const keep = Math.min(5, Math.max(1, Math.ceil(sentences.length / 5)));
    const summary = unique(
      scored.filter((s) => s.score > 0).sort((a, b) => b.score - a.score).slice(0, keep).sort((a, b) => a.i - b.i).map((s) => s.text),
    );
    const title = clip(decisions[0] ?? summary[0] ?? sentences[0]?.text ?? '空白录音', 24);
    return { title, summary, decisions, actions, questions, keywords, engine: this.name };
  }
}

export function splitSentences(text: string): string[] {
  return (text.match(/[^。！？!?；;\n]+(?:[。！？!?；;]|\.(?=\s|$))?/g) ?? []).map((s) => s.trim()).filter(Boolean);
}

function stripFiller(s: string): string {
  let out = s;
  for (let prev = ''; prev !== out && out.length > 4; ) {
    prev = out;
    const next = out.replace(FILLER, '');
    if (next.length < 2) break;
    out = next;
  }
  return out;
}

const segmenter = new Intl.Segmenter('zh', { granularity: 'word' });
function words(s: string): string[] {
  return [...segmenter.segment(s)]
    .filter((w) => w.isWordLike)
    .map((w) => w.segment.toLowerCase())
    .filter((w) => w.length >= 2 && !STOP.has(w) && !/^\d+$/.test(w));
}

const unique = (xs: string[]) => [...new Set(xs)];
const clip = (s: string, n: number) => {
  const t = s.replace(/[。.!！;；]$/, '');
  return t.length > n ? `${t.slice(0, n)}…` : t;
};

function findOwner(text: string, speaker: string): string | null {
  const named = text.match(/(?:由|请|让|麻烦|@)\s*([\u4e00-\u9fff]{2,3}|[A-Z][a-z]+)(?=来|去|负责|跟进|准备|在|把|\s)/)?.[1]
    ?? text.match(/^([\u4e00-\u9fff]{2,3}|[A-Z][a-z]+)(?=负责|来跟进|跟进| will )/)?.[1];
  if (named && !/^[我你他她它咱]|^(大家|这个|那个|谁)/.test(named)) return named;
  return /我来|我负责|我会|我去|\bI(?:'ll| will)\b/.test(text) ? speaker : null;
}

const DAY = 86_400_000;
export function findDue(text: string, recordedAt: number): string | null {
  const base = new Date(recordedAt);
  const at = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  const plus = (days: number) => at(new Date(base.getFullYear(), base.getMonth(), base.getDate() + days));
  const md = text.match(/(\d{1,2})\s*月\s*(\d{1,2})\s*[日号]/);
  if (md) {
    const month = Number(md[1]) - 1;
    const day = Number(md[2]);
    let d = new Date(base.getFullYear(), month, day);
    if (d.getMonth() !== month || d.getDate() !== day) return null;
    if (d.getTime() < recordedAt - DAY) d = new Date(base.getFullYear() + 1, month, day);
    return at(d);
  }
  const wd = text.match(/(下下|下|这|本)?(?:个)?(?:周|星期|礼拜)([一二三四五六日天])/);
  if (wd) {
    const target = '一二三四五六日'.indexOf(wd[2] === '天' ? '日' : wd[2]!);
    const today = (base.getDay() + 6) % 7;
    const weeks = wd[1] === '下下' ? 2 : wd[1] === '下' ? 1 : 0;
    let delta = target - today + weeks * 7;
    if (!wd[1] && delta < 0) delta += 7;
    return plus(delta);
  }
  if (/大后天/.test(text)) return plus(3);
  if (/后天/.test(text)) return plus(2);
  if (/明天|明早|明晚|\btomorrow\b/i.test(text)) return plus(1);
  if (/今天|今晚|\btoday\b/i.test(text)) return plus(0);
  const inDays = text.match(/([一两二三四五六七八九十]|\d+)\s*天(?:之)?内/);
  if (inDays) return plus('零一二三四五六七八九十'.indexOf(inDays[1] === '两' ? '二' : inDays[1]!) >= 0 ? '零一二三四五六七八九十'.indexOf(inDays[1] === '两' ? '二' : inDays[1]!) : Number(inDays[1]));
  return null;
}

/** Spans in which the voice gate heard the wearer, relative to the recording start. */
export interface WearerSpan {
  startMs: number;
  endMs: number;
}

/** Name unlabelled speakers from the bone-conduction timeline: the wearer, or someone else. */
export function labelSpeakers(segments: Segment[], spans: readonly WearerSpan[]): Segment[] {
  return segments.map((s) => {
    if (s.speaker) return s;
    let overlap = 0;
    for (const w of spans) overlap += Math.max(0, Math.min(s.endMs, w.endMs) - Math.max(s.startMs, w.startMs));
    return { ...s, speaker: overlap > (s.endMs - s.startMs) / 2 ? '我' : '他人' };
  });
}

/**
 * Accepts pasted transcripts. Recognises `[00:12] 张三：…`, `00:12 张三: …`,
 * `张三：…` and plain lines; untimed lines get an estimated length.
 */
export function parseTranscript(raw: string): Segment[] {
  const out: Segment[] = [];
  let clock = 0;
  for (const line of raw.split(/\r?\n/)) {
    const m = line.trim().match(/^(?:\[?(?:(\d+):)?(\d{1,2}):(\d{2})(?:[.,]\d+)?\]?\s*)?(?:([^：:\s]{1,12})\s*[：:]\s*)?(.+)$/);
    if (!m?.[5]) continue;
    if (m[2] !== undefined) clock = (Number(m[1] ?? 0) * 3600 + Number(m[2]) * 60 + Number(m[3])) * 1000;
    const text = m[5].trim();
    const length = Math.max(1_200, text.length * 220);
    const prev = out.at(-1);
    if (prev && m[2] !== undefined) prev.endMs = Math.max(prev.startMs, Math.min(prev.endMs, clock));
    out.push({ startMs: clock, endMs: clock + length, speaker: m[4] ?? '', text });
    clock += length;
  }
  return out;
}

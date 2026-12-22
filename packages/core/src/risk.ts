/**
 * Risk tiers decide what an agent may do without a physical press.
 *
 *   0  read only                      runs
 *   1  reversible change              runs, shown on the HUD
 *   2  irreversible or leaves the machine, or unknown: waits for a press
 */
export type Tier = 0 | 1 | 2;
export type Effect = 'read' | 'write' | 'external' | 'destructive';

export interface Assessment {
  tier: Tier;
  reason: string;
}

const DANGER_ZH =
  /删除|删掉|清空|抹掉|格式化|卸载|覆盖|发送|发给|发到|发出|群发|发邮件|发消息|回复|转发|提交|支付|付款|付钱|转账|汇款|购买|下单|订购|续费|发布|分享|授权|签署|签字|合并|部署|重置|关机|注销/;
const DANGER_EN =
  /\b(delete|remove|erase|wipe|format|uninstall|overwrite|send|email|reply|forward|submit|pay|transfer|wire|buy|purchase|order|subscribe|publish|post|share|grant|authori[sz]e|sign|merge|deploy|push|reset|shut ?down|drop|rm)\b/i;
const READ_ZH = /^(请|帮我|麻烦)*(打开|查看|看看|看一下|搜索|查找|查一下|查询|找到|找一下|读|朗读|列出|显示|切换到|滚动|截图|总结)/;
const READ_EN = /^(please\s+)?(open|show|view|look|search|find|read|list|display|switch|scroll|screenshot|summari[sz]e)\b/i;

const EFFECT_TIER: Record<Effect, Tier> = { read: 0, write: 1, external: 2, destructive: 2 };

/**
 * An agent's own declaration can raise the tier but never lower what the text
 * shows, and an undeclared step nobody recognises is treated as tier 2.
 */
export function assess(title: string, effect?: Effect): Assessment {
  const danger = title.match(DANGER_ZH)?.[0] ?? title.match(DANGER_EN)?.[0];
  if (danger) return { tier: 2, reason: `含高风险动作「${danger}」` };
  if (effect) {
    const tier = EFFECT_TIER[effect];
    return { tier, reason: tier === 2 ? '执行端声明为不可逆或对外操作' : tier === 1 ? '可撤销的修改' : '只读' };
  }
  const text = title.trim();
  if (READ_ZH.test(text) || READ_EN.test(text)) return { tier: 1, reason: '识别为浏览类操作' };
  return { tier: 2, reason: '无法判定影响，按最高风险处理' };
}

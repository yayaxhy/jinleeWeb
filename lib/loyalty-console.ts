import type { RewardSwitches } from './loyalty-spend';

// JSON contract shared by the admin workspace and its server. No private ledger
// data or operator-only messages are imported by the customer shop.
export const tabs = [
  '积分基础设置',
  '活动管理',
  '打赏积分',
  '积分商城',
  '个人返利',
  '用户积分管理',
  '经营分析',
  '操作记录',
  '积分抵扣',
] as const;
export const kinds = ['BASE', 'WEEKLY', 'DATED', 'GIFT', 'PROMO', 'LIMIT', 'RATE', 'REDEEM', 'SUPER'] as const;
export type RuleKind = (typeof kinds)[number];
export const modules: Record<RuleKind, number> = {
  BASE: 0,
  WEEKLY: 1,
  DATED: 1,
  GIFT: 2,
  PROMO: 3,
  LIMIT: 3,
  RATE: 4,
  REDEEM: 8,
  SUPER: 8,
};
export const statuses = ['草稿', '待生效', '生效中', '已结束', '已取消'] as const;
export const actionLabels = {
  SAVE: '保存草稿',
  DELETE: '删除草稿',
  PUBLISH: '预约发布',
  NOW: '立刻生效',
  HIDE: '从列表移除',
  CANCEL: '取消安排',
  STOP: '提前结束',
  RESTORE: '恢复为草稿',
  OWNER: '更改归属',
  PRODUCT: '商品变更',
  RATE: '修改返利比例',
  ADD: '补发积分',
  DEBIT: '扣除积分',
  CORRECT: '更正积分',
};
export type Action = keyof typeof actionLabels;
export const sources: Record<string, string> = {
  ORDER: '点单',
  GIFT: '打赏',
  CATCH_UP: '活动补分',
  DISCOUNT: '用券调整',
  REVERSAL: '撤销',
  SHOP: '商城兑换',
  REDEMPTION: '积分抵扣',
  REDEMPTION_ADJUSTMENT: '积分调整',
  VOICE: '语音奖励',
  CHAT: '聊天奖励',
  VIP: 'VIP 升级',
  FARM: '农场兑换',
  UPGRADE: '积分升级',
  MANUAL_ADD: '人工补发',
  MANUAL_DEBIT: '人工扣除',
  MANUAL_CORRECT: '人工更正',
  OTHER: '其他调整',
};
export const weekdays = ['周一', '周二', '周三', '周四', '周五', '周六', '周日'];
export const cycles = { NONE: '不限购', DAY: '每天', WEEK: '每周', MONTH: '每月' };
export type Cycle = keyof typeof cycles;
export const rewardLabels = {
  voice: '语音奖励',
  chat: '聊天奖励',
  vip: 'VIP 升级赠分',
  lottery: '抽奖消费赠分',
  scratch: '刮刮乐消费赠分',
  blockStack: '积木游戏消费赠分',
  redEnvelope: '发红包赠分',
  farm: '农场金币兑换积分',
} satisfies Record<keyof RewardSwitches, string>;
export const rewardKeys = Object.keys(rewardLabels) as (keyof RewardSwitches)[];
export const redemptionScopes = { ALL: '所有点单及打赏', ORDER: '点单', GIFT: '打赏' } as const;
export type Settings = {
  enabled?: boolean;
  rate?: number;
  minimum?: number;
  hours?: number;
  monthly?: boolean;
  scope?: keyof typeof redemptionScopes;
  tiers?: [number, string][];
  startTime?: string;
  endTime?: string;
  base?: number;
  rewards?: RewardSwitches;
  vip?: number[];
  ordinary?: number;
  regular?: number;
  days?: number[];
  gate?: string;
  order?: number;
  special?: number;
  percent?: string;
  itemIds?: string[];
  discount?: string;
  cycle?: Cycle;
  cap?: number;
};
export type Rule = {
  id: number;
  revision: number;
  status: string;
  kind: RuleKind;
  series: string;
  name: string;
  settings: Settings;
  startsOn: string;
  effectiveAt?: string | null;
  validFrom?: string | null;
  validUntilIso?: string | null;
  supersededAt?: string | null;
  endsOn: string | null;
  lastDay: string | null;
  stopBefore: string | null;
  basedOn: number | null;
};
export type Product = {
  id: string;
  name: string;
  regular: string;
  price: string | null;
  intro: boolean;
  active: boolean;
};
export type Configuration = { day: string; rules: Rule[]; products: Product[] };
export type OwnerInfo = {
  dlmId: string;
  discordUserId: string | null;
  displayName: string;
  points: string;
  stamp: string;
  merged: boolean;
};
export type Result = {
  id: string;
  ok: boolean;
  message: string;
  duplicate?: boolean;
  ruleId?: number;
  balance?: string;
  delta?: string;
};
export const messages = {
  error: '暂时无法完成操作，请稍后重试。',
  loading: '正在加载…',
  loadFailed: '暂时无法加载，请刷新后重试。',
  forbidden: '你没有权限执行这项操作。',
  expired: '登录状态已失效，请重新登录。',
  changed: '内容已更新，本次未执行。请刷新后重新核对。',
  saveFailed: '保存失败，当前规则没有变化，请稍后重试。',
  future: '今天的安排请选立刻生效，预约发布请选以后的日期。',
  expiredEnd: '结束日期已过，请修改后再发布。',
  dateOrder: '结束日期不能早于开始日期。',
  redemptionTime: '请检查活动的开始时间和结束时间。',
  redemptionTiers: '请按从小到大的顺序填写所需积分和抵扣金额，不能重复。',
  reason: '操作原因请填写 1 到 200 个字。',
  stale: '账户信息已变化，本次未执行。请重新核对后再提交。',
  missing: '没有找到这个账户，请检查 DLM ID 或 Discord ID。',
  multiple: '匹配到多个账户，请选择 ID 类型后重新查询。',
  merged: '原账户已合并，请在当前主账户重新核对。',
  points: '积分数量必须大于 0，最多四位小数。',
  adjustFailed: '这次调整没有完成，积分未变。请核对后重试。',
  debit: '可扣积分不足，本次没有扣分。',
  correction: '这笔记录无法再次更正，请查看原记录。',
  amount: '金额不能小于 0，最多四位小数。',
  select: '请至少选择一件商品。',
  draft: '请先选择要比较的草稿。',
  conflict: '这次提交的内容和上次不同，本次未执行。请核对记录后再提交。',
  repeat: '这次操作已经完成，请查看原记录。',
  unknown: '还不能确认是否成功，请先查询结果，暂时不要重复提交。',
  unavailable: '请先核对礼物价格和券规则。',
  balance: '该商品不支持积分兑换余额。',
  crown: '一日冠六折券不能上架。',
  bound: '这件礼物已绑定老板，请联系鸭鸭处理归属后再修改。',
};
export function isoDay(day: string) {
  return (
    /^\d{4}-\d{2}-\d{2}$/.test(day) &&
    day >= '1970-01-01' &&
    day <= '9999-12-30' &&
    Number.isFinite(Date.parse(day)) &&
    new Date(day).toISOString().slice(0, 10) === day
  );
}
export function shiftDay(day: string, offset: number) {
  return new Date(Date.parse(day) + offset * 86400000).toISOString().slice(0, 10);
}
export function dateText(day?: string | null) {
  if (!day) return '—';
  const [y, m, d] = day.split('-');
  return `${y}年${Number(m)}月${Number(d)}日`;
}
const local = new Intl.DateTimeFormat('sv-SE', {
  timeZone: 'Europe/Berlin',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  hourCycle: 'h23',
});
export function berlinTime(instant: string | Date) {
  const at = new Date(instant);
  const wall = local.format(at);
  const repeated = [-1, 1].some((n) => local.format(at.getTime() + n * 3600000) === wall);
  const offset = repeated
    ? ' UTC+' + Math.round((Date.parse(wall.replace(' ', 'T') + 'Z') - at.getTime()) / 3600000)
    : '';
  return dateText(wall.slice(0, 10)) + ' ' + wall.slice(-8) + offset;
}
export function ruleStatus(r: Rule, day: string) {
  if (r.status === 'DRAFT') return statuses[0];
  if (r.status === 'CANCELLED') return statuses[4];
  if (r.kind === 'SUPER' && r.validFrom) {
    const now = Date.now();
    if (now < Date.parse(r.validFrom)) return statuses[1];
    if (r.validUntilIso && now >= Date.parse(r.validUntilIso)) return statuses[3];
    return statuses[2];
  }
  return day < r.startsOn ? statuses[1] : r.lastDay && day > r.lastDay ? statuses[3] : statuses[2];
}
// Only compare versions from the same series. Unrelated edits must not block a release.
export function seriesStamp(rules: Pick<Rule, 'series' | 'status' | 'id' | 'revision'>[], series: string) {
  return rules
    .filter((r) => r.status === 'PUBLISHED' && r.series === series)
    .map((r) => r.id + '.' + r.revision)
    .sort()
    .join('|');
}
export function compact(value: number | string) {
  const n = Number(value);
  return Number.isFinite(n) ? String(Number(n.toFixed(4))) : '—';
}
export const ruleNames = { BASE: '积分基础设置', GIFT: '打赏积分', RATE: '个人返利比例', LIMIT: '每人限购', REDEEM: '日常积分抵扣' };
export const newRequestId = () => crypto.randomUUID();

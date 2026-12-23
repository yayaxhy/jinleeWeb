import { Prisma } from '@prisma/client';
import {
  calendarTx,
  businessDay,
  policyForDay,
  spendEntitlement,
  type CalendarRule,
  type Spend,
} from './loyalty-spend';
import { messages as m, isoDay, berlinTime } from './loyalty-console';
import { lookupAccount } from './loyalty-accounts';
import { listRules, draftCalendar } from './loyalty-rules';
import { loadShopTermsTx } from './loyalty-shop';
import { shopViewTx } from './pointShop';
import { decimal, object, requireValue, text, type Input, type Tx } from './loyalty-actions';

const D = Prisma.Decimal;
const money = (v: unknown) => decimal(v, 4, '999999999999999.9999', m.amount);
const truncate = (d: Prisma.Decimal) => d.toDecimalPlaces(4, D.ROUND_DOWN);
const format = (d: Prisma.Decimal) => d.toDecimalPlaces(4).toFixed();
type Period = {
  version: number;
  startsOn: string;
  effectiveAt: Date | null;
  percent: Prisma.Decimal;
  paid: Prisma.Decimal;
  promotional: Prisma.Decimal;
  payout: Prisma.Decimal;
  referrals: Prisma.Decimal;
  discount: Prisma.Decimal;
  positive: Prisma.Decimal;
  cashback: Prisma.Decimal;
  loss: Prisma.Decimal;
  basis: Prisma.Decimal;
  earned: Prisma.Decimal;
  missing: bigint;
};
const periodKeys = [
  'paid',
  'promotional',
  'payout',
  'referrals',
  'discount',
  'positive',
  'cashback',
  'loss',
  'basis',
  'earned',
] as const;
async function periods(tx: Tx, dlmId: string, omit: string | null = null) {
  const rows = await tx.$queryRaw<
    Period[]
  >`SELECT p.*,r."effectiveAt" FROM loyalty_budget_periods(${dlmId},${omit}) p
    JOIN loyalty_calendar r ON r.id=p.version ORDER BY r."validFrom"`;
  requireValue(rows.length, m.error);
  const totals = Object.fromEntries(
    periodKeys.map((key) => [key, rows.reduce((a, r) => a.add(r[key]), new D(0))]),
  ) as Record<(typeof periodKeys)[number], Prisma.Decimal>;
  return { rows, totals, net: totals.earned.sub(totals.loss) };
}
export async function contribution(tx: Tx, dlmId: string) {
  const { rows, totals } = await periods(tx, dlmId);
  const terms = await loadShopTermsTx(tx, dlmId);
  return {
    ...(Object.fromEntries(periodKeys.map((key) => [key, format(totals[key])])) as Record<
      (typeof periodKeys)[number],
      string
    >),
    missing: rows.reduce((n, r) => n + Number(r.missing), 0),
    held: format(terms.held!),
    remaining: format(terms.remaining),
    debt: format(D.max(0, terms.grossRemaining!.negated())),
    rates: rows.map((r) => ({
      version: r.version,
      startsOn: r.startsOn,
      effectiveAt: r.effectiveAt?.toISOString() ?? null,
      percent: r.percent.toFixed(),
      basis: format(r.basis),
      earned: format(r.earned),
    })),
  };
}
export async function previewShop(tx: Tx, input: Input, day: string) {
  const owner = await lookupAccount(tx, input.dlmId, 'DLM');
  const draft = input.ruleId !== undefined && input.ruleId !== null;
  const on = draft ? text(input.day) : day;
  requireValue(isoDay(on), '请选择预览日期。');
  const calendar = draft
    ? await draftCalendar(tx, await listRules(tx), input.ruleId, input.revision)
    : await calendarTx(tx, on);
  const view = await shopViewTx(tx, owner, { day: on, calendar });
  return {
    day: on,
    owner,
    points: view.points.toFixed(),
    items: view.items.map((i) => ({
      id: i.id,
      name: i.name,
      imageUrl: i.imageUrl,
      description: i.description,
      price: i.pointsCost.toFixed(),
      max: i.maxQuantity,
      stock: i.stock,
    })),
    hidden: view.hidden,
  };
}

export type TrialRow = {
  type: 'ORDER' | 'GIFT' | 'OWN';
  paid: string;
  bonus: string;
  time: string;
  vip: number;
  coupon: boolean;
  reversed: boolean;
};
type Fact = TrialRow & { redeemedPaid?: string; group: string; source?: string; number?: number | null };
function validateSpend(value: unknown): Fact {
  const r = object(value);
  const type = r.type;
  requireValue(type === 'ORDER' || type === 'GIFT' || type === 'OWN', '请选择来源。');
  const paid = money(r.paid),
    bonus = money(r.bonus);
  requireValue(bonus.lte(paid), '赠送部分不能超过支付金额。');
  const time = text(r.time);
  requireValue(/^([01]\d|2[0-3]):[0-5]\d(:[0-5]\d)?$/.test(time), '请填写消费时间。');
  requireValue(
    typeof r.vip === 'number' && Number.isInteger(r.vip) && r.vip >= 0 && r.vip <= 12,
    '请选择VIP 等级。',
  );
  return {
    type,
    paid: paid.toFixed(),
    bonus: bonus.toFixed(),
    time,
    vip: r.vip,
    coupon: r.coupon === true,
    reversed: r.reversed === true,
    group: 'manual',
  };
}

async function originalSpends(tx: Tx, dlmId: string, day: string): Promise<Fact[]> {
  type Payment = {
    source: string;
    number: number | null;
    time: Date;
    vip: number | null;
    paid: Prisma.Decimal | null;
    redeemedPaid: Prisma.Decimal | null;
    bonus: Prisma.Decimal | null;
    group: string;
    own: boolean;
    coupon: boolean;
    reversed: boolean;
  };
  const rows = await tx.$queryRaw<Payment[]>`
    SELECT s."redeemedPaid",s."sourceKey" AS source,o."displayNo" AS number,CASE WHEN t."Transid" IS NOT NULL THEN coalesce(o."createdAt",g."createdAt") END AS time,s."vipLevel" AS vip,
      s."eligiblePaid"+coalesce(g."giverFromBonus",a."hostFromBonus"-coalesce(c."bonusBalanceDelta",0)) AS paid,
      coalesce(g."giverFromBonus",a."hostFromBonus"-coalesce(c."bonusBalanceDelta",0)) AS bonus,
      s."sourceOwner" AS "group",s."weekendEligible" AS own,s.coupon,s.reversed
    FROM "LoyaltySpend" s
    LEFT JOIN gift_audit g ON s."sourceKey" LIKE 'gift:%' AND g.id=substr(s."sourceKey",6)
    LEFT JOIN order_audit a ON s."sourceKey" LIKE 'order:%' AND a."orderId"=substr(s."sourceKey",7)
    LEFT JOIN "Transaction" t ON t."Transid"=coalesce(a."paymentTransactionId",g."paymentTransactionId")
    LEFT JOIN "Order" o ON o.id=a."orderId"
    LEFT JOIN order_discount_audit c ON c."orderId"=a."orderId"
    WHERE s."dlmId"=${dlmId} AND s."businessDay"=${day}
    ORDER BY s."createdAt",time,s."sourceKey"`;
  requireValue(rows.length, '这一天没有可代入的交易。');
  return rows.map((r) => {
    requireValue(r.vip != null, '该笔记录缺少VIP 等级，无法准确试算。');
    requireValue(r.time && r.paid && r.bonus, '该笔记录缺少原始记录，无法准确试算。');
    return {
      type: r.source.startsWith('order:') ? 'ORDER' : r.own ? 'OWN' : 'GIFT',
      time: berlinTime(r.time).split('日 ')[1],
      paid: r.paid.toFixed(),
      bonus: r.bonus.toFixed(),
      vip: r.vip,
      group: r.group,
      source: r.source,
      number: r.number,
      redeemedPaid: r.redeemedPaid?.toFixed(),
      coupon: r.coupon,
      reversed: r.reversed,
    };
  });
}

export function simulateSpend(rows: Fact[], day: string, calendar: CalendarRule[]) {
  const { policy, vip } = policyForDay(calendar, day);
  let sum = new D(0);
  type CatchUp = { index: number; amount: string };
  const groups = new Map<string, { paid: Prisma.Decimal; pending: CatchUp[] }>();
  const steps = rows.map((r, i) => {
    const group = groups.get(r.group) ?? { paid: new D(0), pending: [] };
    groups.set(r.group, group);
    const eligiblePaid = new D(r.paid).sub(r.bonus);
    const counted = !r.reversed && r.type !== 'GIFT' && eligiblePaid.gt(0);
    if (counted) group.paid = group.paid.add(eligiblePaid);
    const spend: Spend = {
      sourceKey: (r.type === 'ORDER' ? 'order:' : 'gift:') + i,
      businessDay: day,
      eligiblePaid,
      redeemedPaid: r.redeemedPaid == null ? null : new D(r.redeemedPaid),
      policy,
      vipRate: new D(vip[r.vip]).div(100),
      coupon: r.coupon,
      weekendEligible: r.type !== 'GIFT',
      awarded: new D(0),
      reversed: r.reversed,
    };
    const { base, multiple, vip: bonus, awarded } = spendEntitlement(spend, group.paid);
    const reached = !!policy.eventId && group.paid.gte(policy.gate);
    const allocations = reached ? group.pending.splice(0) : [];
    const catchUp = allocations.reduce((total, line) => total.plus(line.amount), new D(0));
    if (!reached && policy.eventId && r.type === 'ORDER' && !r.coupon && !r.reversed) {
      const difference = spendEntitlement(spend, new D(policy.gate)).awarded.sub(awarded);
      if (difference.gt(0)) group.pending.push({ index: i, amount: difference.toFixed() });
    }
    const increase = awarded.add(catchUp);
    sum = sum.add(increase);
    return {
      base: format(base),
      multiple,
      vip: format(bonus),
      earned: format(awarded),
      catchUp: format(catchUp),
      allocations,
      total: format(increase),
      counted,
      reached,
      paid: group.paid.toFixed(),
      gap: D.max(0, new D(policy.gate).sub(group.paid)).toFixed(),
    };
  });
  return { gate: policy.eventId ? policy.gate : null, total: sum.toFixed(), steps };
}
export async function pointTrial(tx: Tx, input: Input) {
  const day = text(input.day);
  requireValue(isoDay(day), '请选择消费日期。');
  const rules = await listRules(tx);
  const draft = rules.find(
    (r) => r.id === input.ruleId && r.status === 'DRAFT' && ['BASE', 'GIFT', 'WEEKLY', 'DATED'].includes(r.kind),
  );
  requireValue(draft, m.draft);
  requireValue(draft.revision === input.revision);
  const current = await calendarTx(tx, day);
  // Today's and historical payments can be replayed under a draft before
  // publication. For a future simulation, respect the actual date range,
  // weekday selection, precedence and conflicts exactly as when publishing.
  const future = day > businessDay(new Date());
  let trial: CalendarRule[];
  if (future) {
    trial = await draftCalendar(tx, rules, draft.id, draft.revision);
  } else {
    trial = current.filter(
      (r) =>
        r.series !== draft.series &&
        !(draft.kind === 'DATED' && r.kind === 'DATED') &&
        !(draft.kind === 'WEEKLY' && r.kind === 'WEEKLY'),
    );
    trial.push({
      ...draft,
      validFrom: undefined,
      startsOn: day,
      lastDay: day,
      endsOn: day,
      settings:
        draft.kind === 'WEEKLY' ? { ...draft.settings, days: [new Date(day).getUTCDay() || 7] } : draft.settings,
    });
  }
  let rows: Fact[];
  if (input.existing === true) {
    const owner = await lookupAccount(tx, input.dlmId, 'DLM');
    rows = await originalSpends(tx, owner.dlmId, day);
  } else {
    requireValue(Array.isArray(input.rows) && input.rows.length, '请先添加一笔消费。');
    rows = input.rows.map(validateSpend).sort((a, b) => a.time.localeCompare(b.time));
  }
  const before = simulateSpend(rows, day, current),
    after = simulateSpend(rows, day, trial);
  return { rows, before, after, difference: new D(after.total).sub(before.total).toFixed() };
}

type FinancialFact = {
  source: string;
  posted: Date;
  paid: Prisma.Decimal;
  discount: Prisma.Decimal;
  payout: Prisma.Decimal;
  boss: Prisma.Decimal;
  worker: Prisma.Decimal;
  complete: boolean;
  issue: 'payout' | 'boss' | 'worker' | 'original' | 'payment' | null;
  number: number | null;
  gift: string | null;
};
export async function voucherSources(tx: Tx, dlmId: string, day: string) {
  requireValue(isoDay(day), '请选择消费日期。');
  const rows = await tx.$queryRaw<FinancialFact[]>`
    SELECT f.*,o."displayNo" AS number,g."giftName" AS gift
    FROM loyalty_finance f
    LEFT JOIN "Order" o ON f.source='order:'||o.id
    LEFT JOIN gift_audit g ON f.source='gift:'||g.id
    WHERE f.owner=${dlmId} AND f.posted>=(${day}::date::timestamp AT TIME ZONE 'Europe/Berlin' AT TIME ZONE 'UTC')
      AND f.posted<((${day}::date+1)::timestamp AT TIME ZONE 'Europe/Berlin' AT TIME ZONE 'UTC')
      AND NOT EXISTS (SELECT 1 FROM "PointRedemption" r WHERE r."sourceKey"=f.source)
    ORDER BY f.posted DESC,f.source`;
  requireValue(rows.length, '这一天没有可代入的交易。');
  return rows.map((r) => ({
    source: r.source,
    posted: r.posted.toISOString(),
    number: r.number,
    gift: r.gift,
    paid: r.paid?.toFixed() ?? null,
    complete: !!r.complete,
  }));
}
function voucherResult(
  gross: Prisma.Decimal,
  paid: Prisma.Decimal,
  payout: Prisma.Decimal,
  boss: Prisma.Decimal,
  worker: Prisma.Decimal,
) {
  const margin = paid.sub(payout).sub(boss).sub(worker);
  const loss = D.max(0, margin.negated());
  return {
    gross: format(gross),
    paid: format(paid),
    payout: format(payout),
    boss: format(boss),
    worker: format(worker),
    discount: format(gross.sub(paid)),
    margin: format(margin),
    loss: format(loss),
  };
}
export function manualVoucher(input: Input, rate: Prisma.Decimal) {
  const gross = money(input.gross),
    paid = money(input.paid);
  requireValue(paid.lte(gross), '券后支付不能超过原价。');
  const payout =
    input.estimate === true
      ? gross
          .mul(decimal(input.commission, 2, '100', '分成比例请填 0 到 100，最多两位小数。'))
          .div(100)
          .toDecimalPlaces(4)
      : money(input.payout);
  const result = voucherResult(gross, paid, payout, money(input.boss), money(input.worker));
  const margin = new D(result.margin);
  const change = margin.lt(0) ? margin : margin.mul(rate).div(100);
  return { ...result, change: truncate(change).toFixed(), released: null };
}
export async function voucherTrial(tx: Tx, input: Input) {
  if (input.existing !== true) {
    const rates = (await calendarTx(tx, businessDay(new Date()))).filter((r) => r.kind === 'RATE');
    requireValue(rates.length === 1, m.error);
    const percent = decimal(object(rates[0].settings).percent, 2, '100', m.error);
    return manualVoucher(input, percent);
  }
  const { dlmId } = await lookupAccount(tx, input.dlmId, 'DLM');
  const source = text(input.source);
  requireValue(!await tx.loyaltySpend.findFirst({ where: { sourceKey: source, dlmId, redeemedPaid: { not: null } } }),
    '该笔交易已使用积分抵扣，无法使用优惠券。');
  const [row] = await tx.$queryRaw<
    FinancialFact[]
  >`SELECT * FROM loyalty_finance WHERE owner=${dlmId} AND source=${source}`;
  requireValue(row, '该笔记录缺少原始记录，无法准确试算。');
  const fields = {
    payout: '陪玩实收',
    boss: '老板方推荐返利',
    worker: '陪玩方推荐返利',
    original: '原始记录',
    payment: '券后支付',
  };
  requireValue(row.complete, '该笔记录缺少' + fields[row.issue ?? 'original'] + '，无法准确试算。');
  const [current, omitted, terms] = await Promise.all([
    periods(tx, dlmId),
    periods(tx, dlmId, source),
    loadShopTermsTx(tx, dlmId),
  ]);
  const used = await tx.pointShopGrant.findMany({
    where: {
      dlmId,
      deliveryType: 'COUPON',
      deliveryStatus: 'DELIVERED',
      couponStatus: 'USED',
      consumeOrderId: source.startsWith('order:') ? source.slice(6) : 'GIFT:' + source.slice(5),
    },
    select: { subsidyHold: true },
  });
  const released = used.reduce((a, g) => a.plus(g.subsidyHold), new D(0));
  // Reprice all rate windows on either side of the transaction. The voucher
  // is held only in the counterfactual where it has not been used.
  const prior = D.max(0, truncate(omitted.net.sub(terms.held!).sub(released)));
  const after = D.max(0, truncate(current.net.sub(terms.held!)));
  return {
    ...voucherResult(row.paid.add(row.discount), row.paid, row.payout, row.boss, row.worker),
    change: after.sub(prior).toFixed(),
    released: used.length ? format(released) : null,
  };
}

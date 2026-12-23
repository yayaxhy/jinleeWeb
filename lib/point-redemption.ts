// Identical in Bot and Web. Neither surface accepts client-supplied cash,
// exchange rates, campaign IDs, expiry times, reward adjustments or owners.
import { createHash, randomUUID } from 'node:crypto';
import { Prisma, type PrismaClient } from '@prisma/client';

const D = Prisma.Decimal;
type Money = Prisma.Decimal;
type Tx = Prisma.TransactionClient;
export type RedemptionActor = { dlmId: string; discordUserId: string | null; sessionVersion?: number };
export type RedemptionBase = { rate: number; minimum: number; hours: number; enabled: boolean };
type Campaign = { id: number; tiers: [number, string][] };
type Funds = { gross: Money; income: Money; bonus: Money; recharge: Money };
type Pricing = Funds & {
  balance: Money; usable: Money; awarded: Money; base: number;
  settings: RedemptionBase; campaigns: Campaign[];
};
export type RedemptionChoice = {
  points: string; amount: string; paid: string; adjustment: string; after: string; maximum: boolean;
};
export type RedemptionQuote = {
  transactionId: string; version: string; kind: 'gift' | 'order'; expiresAt: string; gross: string;
  balance: string; usable: string; special: boolean; uplift: string; choices: RedemptionChoice[];
};
export const redemptionErrors = {
  insufficient: '当前可用积分不足，请重新选择抵扣金额。',
  coupon: '该笔交易已使用优惠券，无法使用积分抵扣。',
  used: '该笔交易已使用积分抵扣，无法再次抵扣。',
  expired: '已超过24小时，无法使用积分抵扣。',
  reversed: '该笔交易已撤销，无法使用积分抵扣。',
  changed: '积分已发生变化，请重新确认。',
} as const;
export class RedemptionError extends Error {
  constructor(readonly code: keyof typeof redemptionErrors, hours?: number) {
    super(code === 'expired' && hours ? redemptionErrors.expired.replace('24', String(hours)) : redemptionErrors[code]);
  }
}
const invalid = (): never => { throw new Error('redemption_facts_invalid'); };
export function refundSplit(funds: Funds, amount: Money) {
  const { gross, income, bonus, recharge } = funds;
  if (![gross, income, bonus, recharge, amount].every(m => m.isFinite() && m.gte(0) && m.dp() <= 4) ||
    !income.add(bonus).add(recharge).eq(gross) || amount.gt(gross)) return invalid();
  const rechargeDelta = D.min(amount, recharge);
  const bonusDelta = D.min(amount.sub(rechargeDelta), bonus);
  const incomeDelta = amount.sub(rechargeDelta).sub(bonusDelta);
  const remainingEligible = gross.sub(amount).sub(bonus.sub(bonusDelta));
  return { rechargeDelta, bonusDelta, incomeDelta, remainingEligible };
}

// At a tier the fixed uplift becomes available for the rest of this one
// purchase. Beyond the tier each extra point has only its ordinary value.
export function priceRedemption(f: Pricing) {
  const { rate, minimum } = f.settings;
  if (![minimum, rate, f.base].every(v => Number.isSafeInteger(v) && v > 0) ||
    f.usable.lt(0) || f.usable.gt(D.max(0, f.balance)) || f.awarded.lt(0)) return invalid();
  const steps = new Set<number>([minimum]);
  const bonuses: { start: number; extra: Money; campaignId: number | null }[] =
    [{ start: minimum, extra: new D(0), campaignId: null }];
  let uplift = new D(0);
  for (const campaign of f.campaigns) {
    for (const [points, cash] of campaign.tiers) {
      if (!Number.isSafeInteger(points) || points <= 0 || !new D(cash).isFinite() || new D(cash).lte(0)) return invalid();
      if (points < minimum) continue;
      const extra = new D(cash).mul(rate).sub(points);
      steps.add(points);
      if (extra.lte(0)) continue;
      bonuses.push({ start: points, extra, campaignId: campaign.id });
      uplift = D.max(uplift, extra.mul(100).div(points));
    }
  }
  if (!f.campaigns.length) {
    for (const value of [1000, 5000, 10000, 20000, 30000, 40000, 50000, 60000, 70000, 80000, 90000, 100000])
      if (value >= minimum) steps.add(value);
  }
  // An earlier tier can beat a later one on an overlapping campaign.
  // Keep only improvements and binary-search the best unlocked bonus.
  const best = [bonuses[0]];
  for (const tier of bonuses.sort((a, b) => a.start - b.start)) {
    if (tier.extra.gt(best[best.length - 1].extra)) best.push(tier);
  }
  const at = (points: Money) => {
    let lo = 0, hi = best.length;
    while (hi - lo > 1) {
      const mid = Math.floor((lo + hi) / 2);
      if (points.gte(best[mid].start)) lo = mid;
      else hi = mid;
    }
    const tier = best[lo];
    const value = points.add(tier.extra).div(rate);
    // Preserve the exact final fraction of a bill, otherwise round down to
    // cents. Do not consume points for a sub-cent remainder of a partial quote.
    const amount = value.gte(f.gross) ? f.gross : value.toDP(2, D.ROUND_DOWN);
    const funding = refundSplit(f, amount);
    const adjusted = funding.remainingEligible.mul(f.base).toDP(4, D.ROUND_HALF_UP);
    const adjustment = adjusted.sub(f.awarded);
    if (adjustment.gt(0)) return invalid();
    return { amount, adjustment, after: f.balance.sub(points).add(adjustment),
      campaignId: tier.campaignId };
  };
  const choices: (RedemptionChoice & { campaignId: number | null })[] = [];
  const append = (points: Money, maximum: boolean) => {
    if (points.lt(minimum) || points.gt(f.usable)) return;
    const { amount, adjustment, after, campaignId } = at(points);
    if (amount.lte(0) || after.lt(0)) return;
    const last = choices.at(-1);
    if (last && amount.lte(last.amount)) {
      if (maximum) last.maximum = true;
      return;
    }
    choices.push({ points: points.toFixed(), amount: amount.toFixed(), adjustment: adjustment.toFixed(),
      paid: f.gross.sub(amount).toFixed(), after: after.toFixed(), maximum, campaignId });
  };
  // Never charge past the cheapest way to cover a bill, including at a
  // discontinuous jump such as 40,000 -> 55.00. A lower budget can also
  // become binding after the corresponding reward is reduced.
  const costFor = (amount: Money) => {
    const regular = amount.mul(rate).toDP(4, D.ROUND_UP);
    let cost = D.max(minimum, regular);
    for (const tier of best) {
      if (cost.lte(tier.start)) break;
      cost = D.min(cost, D.max(tier.start, regular.sub(tier.extra)));
    }
    return cost;
  };
  const limit = D.min(f.usable, costFor(f.gross));
  if (limit.gte(minimum) && f.gross.mul(rate).gte(minimum) && at(new D(minimum)).after.gte(0)) {
    let low = new D(minimum).mul(10000);
    let high = limit.mul(10000).floor();
    if (at(limit).after.gte(0)) low = high;
    while (low.lt(high)) {
      const middle = low.add(high).add(1).div(2).floor();
      if (at(middle.div(10000)).after.gte(0)) low = middle;
      else high = middle.sub(1);
    }
    const maxAmount = at(low.div(10000)).amount;
    const maxPoints = costFor(maxAmount);
    for (const step of [...steps].sort((a, b) => a - b)) if (maxPoints.gte(step)) append(new D(step), false);
    append(maxPoints, true);
  }
  return { choices, uplift: uplift.toDP(2, D.ROUND_DOWN).toFixed() };
}

type QuoteRequest = { transactionId: string; confirm?: { version: string; index: number } };
type QuoteResult = { quote: RedemptionQuote; redeemed?: undefined } | { redeemed: string; quote?: undefined };
export const validReceipt = (id: unknown): id is string =>
  typeof id === 'string' && /^[a-zA-Z0-9_-]{1,64}$/.test(id);

async function paymentTx(tx: Tx, actor: RedemptionActor, transactionId: string) {
  const item = await tx.individualTransaction.findUnique({
    where: { transactionId }, select: { dlmId: true, balanceBefore: true, balanceAfter: true, amountChange: true },
  });
  if (!item || item.dlmId !== actor.dlmId) throw new RedemptionError('changed');
  const window = await tx.redemptionWindow.findUnique({ where: { transactionId } });
  if (!window) {
    const gift = await tx.giftAudit.findUnique({ where: { individualTransactionId: transactionId }, select: { id: true } });
    const spend = gift && await tx.loyaltySpend.findUnique({ where: { sourceKey: 'gift:' + gift.id } });
    if (spend?.dlmId === actor.dlmId && spend.coupon) throw new RedemptionError('coupon');
    throw new RedemptionError('expired');
  }
  const { sourceKey } = window;
  const order = sourceKey.startsWith('order:');
  const id = sourceKey.slice(order ? 6 : 5);
  // Match the discount/reversal gates and serialize Bot and Web before
  // reading any changing balance, entitlement, or payment evidence.
  if (order) await tx.$queryRaw`SELECT 1 FROM "Order" WHERE id=${id} FOR UPDATE`;
  else await tx.$queryRaw`SELECT 1 FROM gift_audit WHERE id=${id} FOR UPDATE`;
  await tx.$queryRaw`SELECT 1 FROM "DlmUser" WHERE "dlmId"=${actor.dlmId} FOR UPDATE`;
  const owner = await tx.dlmUser.findUnique({
    where: { dlmId: actor.dlmId }, select: {
      sessionVersion: true, discordUserId: true, loyaltyPoints: true, totalBalance: true,
      income: true, bonusBalance: true, recharge: true, totalSpent: true,
    },
  });
  const spend = await tx.loyaltySpend.findUnique({ where: { sourceKey } });
  if (!owner?.discordUserId || !spend || spend.dlmId !== actor.dlmId || actor.discordUserId !== owner.discordUserId ||
    (actor.sessionVersion != null && actor.sessionVersion !== owner.sessionVersion)) throw new RedemptionError('changed');
  if (spend.reversed) throw new RedemptionError('reversed');
  if (spend.coupon) throw new RedemptionError('coupon');
  if (spend.redeemedPaid != null || await tx.pointRedemption.findUnique({ where: { sourceKey } }))
    throw new RedemptionError('used');
  const settings = window.settings as unknown as RedemptionBase;
  const campaigns = window.campaigns as unknown as Campaign[];
  const [clock] = await tx.$queryRaw<{ now: Date }[]>`SELECT clock_timestamp() AT TIME ZONE 'UTC' AS now`;
  if (clock.now >= window.expiresAt) throw new RedemptionError('expired', settings.hours);
  if (clock.now < window.settledAt || (!settings.enabled && !campaigns.length)) throw new RedemptionError('changed');
  const a = order ? await tx.orderAudit.findUnique({ where: { orderId: id } }) : null;
  const g = order ? null : await tx.giftAudit.findUnique({ where: { id } });
  const audit = a ?? g;
  if (!audit || (a ? a.hostIndividualTransactionId : g?.individualTransactionId) !== transactionId) return invalid();
  const payment = await tx.transaction.findUnique({ where: { Transid: audit.paymentTransactionId } });
  if (!payment || payment.fromDlmId !== actor.dlmId || !payment.amount.eq(audit.gross) ||
    !payment.netAmount.eq(audit.netAmount) || !audit.netAmount.add(audit.feeAmount).eq(audit.gross) ||
    !item.balanceBefore.sub(item.balanceAfter).eq(audit.gross) || !item.amountChange.eq(audit.gross) ||
    audit.gross.lte(0) || !spend.initialPaid?.eq(spend.eligiblePaid)) return invalid();
  if (a && await tx.orderDiscountAudit.findUnique({ where: { orderId: id } })) throw new RedemptionError('coupon');
  if (g && (!g.payable.eq(g.gross) || [g.couponIds, g.voucherIds].some(v => Array.isArray(v) && v.length)))
    throw new RedemptionError('coupon');
  const funds = { gross: audit.gross, income: a?.hostFromIncome ?? g!.giverFromIncome,
    bonus: a?.hostFromBonus ?? g!.giverFromBonus, recharge: a?.hostFromRecharge ?? g!.giverFromRecharge };
  if (!spend.eligiblePaid.eq(funds.gross.sub(funds.bonus))) return invalid();
  const [lots] = await tx.$queryRaw<{ total: Money; usable: Money; last: bigint }[]>`
    SELECT coalesce(sum(remaining),0) AS total,
      coalesce(sum(remaining) FILTER (WHERE "sourceKey" IS DISTINCT FROM ${sourceKey}),0) AS usable,
      (SELECT max(id) FROM "LoyaltyLedger" WHERE "dlmId"=${actor.dlmId}) AS last
    FROM "PointLot" WHERE "dlmId"=${actor.dlmId} AND remaining>0`;
  if (!lots.total.eq(D.max(0, owner.loyaltyPoints))) return invalid();
  const policy = spend.policy as { base: number };
  const prices = priceRedemption({ ...funds, settings, campaigns, balance: owner.loyaltyPoints,
    usable: lots.usable, awarded: spend.awarded, base: policy.base });
  const quote = {
    transactionId, kind: order ? 'order' as const : 'gift' as const, expiresAt: window.expiresAt.toISOString(),
    gross: funds.gross.toFixed(), balance: owner.loyaltyPoints.toFixed(), usable: lots.usable.toFixed(),
    special: campaigns.length > 0, uplift: prices.uplift,
    choices: prices.choices.map(({ points, amount, paid, after, maximum, adjustment }) =>
      ({ points, amount, paid, after, maximum, adjustment })),
  };
  const version = createHash('sha256').update(JSON.stringify([actor.dlmId, sourceKey, owner.sessionVersion,
    String(lots.last), spend.awarded, prices.choices, quote])).digest('base64url').slice(0, 22);
  return { quote: { ...quote, version }, prices, owner, funds, spend, window, audit,
    counterparty: a?.workerId ?? g!.receiverId };
}

async function applyRedemptionTx(tx: Tx, actor: RedemptionActor, input: QuoteRequest): Promise<QuoteResult> {
  const { transactionId, confirm } = input;
  const { quote, prices, owner, funds, spend, window, audit, counterparty } =
    await paymentTx(tx, actor, transactionId);
  if (!confirm) return { quote };
  if (confirm.version !== quote.version) throw new RedemptionError('changed');
  const choice = Number.isSafeInteger(confirm.index) ? prices.choices[confirm.index] : undefined;
  if (!choice) throw new RedemptionError('insufficient');
  const { sourceKey } = spend;
  const { dlmId } = actor;
  const amount = new D(choice.amount);
  const { incomeDelta, bonusDelta, rechargeDelta, remainingEligible } = refundSplit(funds, amount);
  const adjustment = new D(choice.adjustment);
  const points = new D(choice.points);
  const [gate] = await tx.$queryRaw<{ now: Date }[]>`
    SELECT clock_timestamp() AT TIME ZONE 'UTC' AS now FROM "RedemptionWindow"
    WHERE "sourceKey"=${sourceKey} FOR UPDATE`;
  if (!gate || gate.now >= window.expiresAt) throw new RedemptionError('expired', (window.settings as { hours: number }).hours);
  const holds = await tx.referralHold.findMany({ where: { sourceKey } });
  if (holds.some(h => h.status !== 'PENDING') || audit.bossReferralAmount?.gt(0) || audit.workerReferralAmount?.gt(0))
    return invalid();
  const saved = holds.reduce((sum, h) => sum.add(h.amount), new D(0));
  const cancelled = await tx.referralHold.updateMany({ where: { sourceKey, status: 'PENDING' }, data: { status: 'REDEEMED' } });
  if (cancelled.count !== holds.length) return invalid();
  const claimed = await tx.loyaltySpend.updateMany({
    where: { sourceKey, dlmId, coupon: false, reversed: false, redeemedPaid: null, awarded: spend.awarded },
    data: { awarded: spend.awarded.add(adjustment), redeemedPaid: remainingEligible },
  });
  if (claimed.count !== 1) throw new RedemptionError('changed');

  // Execute the explicit purchase first so the excluded lot is never spent,
  // even when a later adjustment must be covered from unrelated credits.
  await tx.$executeRaw`SELECT set_config('bot.skip_recharge_notify','true',true),
    set_config('dlm.loyalty_source',${sourceKey},true),set_config('dlm.loyalty_reason','REDEMPTION',true)`;
  const debit = await tx.dlmUser.updateMany({
    where: { dlmId, loyaltyPoints: owner.loyaltyPoints, sessionVersion: owner.sessionVersion },
    data: { loyaltyPoints: { decrement: points } },
  });
  if (debit.count !== 1) throw new RedemptionError('changed');
  if (!adjustment.isZero()) {
    await tx.$executeRaw`SELECT set_config('dlm.loyalty_source',${sourceKey},true),
      set_config('dlm.loyalty_reason','REDEMPTION_ADJUSTMENT',true)`;
  }
  const after = await tx.dlmUser.update({
    where: { dlmId }, data: {
      ...(!adjustment.isZero() ? { loyaltyPoints: { increment: adjustment } } : {}),
      income: { increment: incomeDelta }, bonusBalance: { increment: bonusDelta }, recharge: { increment: rechargeDelta },
    }, select: { income: true, bonusBalance: true, recharge: true, totalBalance: true, totalSpent: true, loyaltyPoints: true },
  });
  if (!after.loyaltyPoints.eq(choice.after) || after.loyaltyPoints.lt(0) ||
    !after.income.sub(owner.income).eq(incomeDelta) || !after.recharge.sub(owner.recharge).eq(rechargeDelta) ||
    !after.bonusBalance.sub(owner.bonusBalance).eq(bonusDelta) || !after.totalSpent.eq(owner.totalSpent) ||
    !after.totalBalance.sub(owner.totalBalance).eq(amount)) return invalid();
  const refund = await tx.individualTransaction.create({
    data: { transactionId: 'IT' + randomUUID().replaceAll('-', '').toUpperCase(), dlmId, discordId: owner.discordUserId,
      thirdPartydiscordId: counterparty, typeOfTransaction: '积分调整', amountChange: amount,
      timeCreatedAt: gate.now, balanceBefore: owner.totalBalance, balanceAfter: after.totalBalance },
  });
  if (!refund.deltaAmount?.eq(amount)) return invalid();
  await tx.pointRedemption.create({ data: { sourceKey, ownerAtPayment: dlmId, campaignId: choice.campaignId,
    refundTransactionId: refund.transactionId, gross: funds.gross, amount, payout: audit.netAmount, points,
    rewardAdjustment: adjustment, incomeDelta, bonusDelta, rechargeDelta, savedReferrals: saved, createdAt: gate.now } });
  return { redeemed: amount.toFixed() };
}

export async function redeemPoints(client: Pick<PrismaClient, '$transaction'>, actor: RedemptionActor,
  input: QuoteRequest): Promise<QuoteResult> {
  if (!validReceipt(input.transactionId) || !actor.dlmId) throw new RedemptionError('changed');
  for (let attempt = 0; ; attempt++) {
    try {
      return await client.$transaction(tx => applyRedemptionTx(tx, actor, input), {
        isolationLevel: Prisma.TransactionIsolationLevel.Serializable, timeout: 12000,
      });
    } catch (e) {
      // Only replay known, database-aborted conflicts. Never replay an
      // ambiguous commit, and never accept a stale quote after locking.
      const dbError = e as { code?: string; meta?: { code?: string } } | null;
      const retryable = dbError?.code === 'P2034' ||
        (dbError?.code === 'P2010' && ['40001', '40P01'].includes(String(dbError.meta?.code)));
      if (!retryable || attempt >= 3) throw e;
    }
  }
}

export function formatRedemptionMoney(value: string) {
  const fraction = value.split('.')[1]?.length ?? 0;
  return '¥' + new D(value).toFixed(Math.max(2, fraction));
}
export function redemptionSuccess(value: string) {
  return `抵扣成功，已返还 ${formatRedemptionMoney(value)} 至你的账户。`;
}

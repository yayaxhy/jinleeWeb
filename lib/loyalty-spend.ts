import { Prisma, type LoyaltySpend, type LoyaltyRule } from '@prisma/client';

// Keep this policy identical to jinleeWeb/lib/loyalty-spend.ts. The caller
// already owns the DLM wallet lock for settlement, discount and reversal.
const D = Prisma.Decimal;
const berlinDate = new Intl.DateTimeFormat('sv-SE', {
  timeZone: 'Europe/Berlin',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
});
export const businessDay = (at: Date) => berlinDate.format(at);
export type SpendOrigin = {
  sourceKey: string;
  at: Date;
  coupon: boolean;
  weekendEligible: boolean;
};

export type CalendarRule = Pick<
  LoyaltyRule,
  'id' | 'name' | 'series' | 'kind' | 'settings' | 'startsOn' | 'endsOn' | 'stopBefore' | 'revision'
> & { lastDay: string | null; validFrom?: Date; validUntil?: Date | null };
export const rewardSources = ['voice', 'chat', 'vip', 'lottery', 'scratch', 'blockStack', 'redEnvelope', 'farm'] as const;
export type RewardSource = (typeof rewardSources)[number];
export type RewardSwitches = Record<RewardSource, boolean>;

// Older BASE versions predate these switches. Never mutate an old version to
// introduce defaults: the absence of a switch historically means enabled.
export function readRewardSwitches(settings: Prisma.JsonValue): RewardSwitches {
  const values = (settings as { rewards?: Partial<RewardSwitches> })?.rewards;
  if (values !== undefined && (!values || typeof values !== 'object' || Array.isArray(values)))
    throw new Error('loyalty_sources_invalid');
  return Object.fromEntries(rewardSources.map((key) => {
    const value = values?.[key];
    if (value !== undefined && typeof value !== 'boolean') throw new Error('loyalty_sources_invalid');
    return [key, value ?? true];
  })) as RewardSwitches;
}

export async function rewardSwitchesTx(tx: Prisma.TransactionClient, at?: Date) {
  const [version, other] = await tx.$queryRaw<{ settings: Prisma.JsonValue }[]>`
    WITH t AS (SELECT coalesce(${at ?? null}::timestamptz, statement_timestamp()) AT TIME ZONE 'UTC' AS instant)
    SELECT settings FROM loyalty_calendar, t WHERE kind='BASE' AND "validFrom" <= instant
      AND ("validUntil" IS NULL OR instant < "validUntil")`;
  if (!version || other) throw new Error('loyalty_version_missing');
  return readRewardSwitches(version.settings);
}
export type SpendPolicy = {
  baseId: number;
  giftId: number;
  base: number;
  ordinary: number;
  regular: number;
  eventId: number | null;
  gate: string;
  order: number;
  special: number;
};

export function weekdayOf(day: string) {
  return new Date(day + 'T12:00:00Z').getUTCDay() || 7;
}

export async function calendarTx(tx: Prisma.TransactionClient, day?: string) {
  if (!day) return tx.$queryRaw<CalendarRule[]>`SELECT * FROM loyalty_calendar ORDER BY id`;
  return tx.$queryRaw<CalendarRule[]>`SELECT * FROM loyalty_calendar WHERE "startsOn"<=${day}
    AND ("lastDay" IS NULL OR "lastDay">=${day}) ORDER BY id`;
}

function one<T>(rows: T[]) {
  if (rows.length !== 1) throw new Error('loyalty_version_missing');
  return rows[0];
}

export function readPolicy(value: Prisma.JsonValue): SpendPolicy {
  const policy = value as SpendPolicy;
  if (
    !policy ||
    ![policy.baseId, policy.giftId, policy.eventId === null ? 1 : policy.eventId].every(
      (n) => Number.isInteger(n) && n > 0,
    ) ||
    ![policy.base, policy.ordinary, policy.regular, policy.order, policy.special].every(
      (n) => Number.isInteger(n) && n >= 1 && n <= 99,
    ) ||
    !Object.hasOwn(policy, 'eventId') ||
    policy.eventId === undefined ||
    typeof policy.gate !== 'string' ||
    !/^\d{1,5}(?:\.\d{1,2})?$/.test(policy.gate)
  ) {
    throw new Error('loyalty_policy_invalid');
  }
  return policy;
}

export function activeRules(calendar: CalendarRule[], day: string) {
  return calendar.filter((r) => r.startsOn <= day && (!r.lastDay || r.lastDay >= day));
}

// Resolve a complete version before creating any points or recording the receipt.
// A dated campaign replaces the weekly campaign as a whole.
export function policyForDay(calendar: CalendarRule[], day: string) {
  return policyForActive(activeRules(calendar, day), day);
}

function policyForActive(active: CalendarRule[], day: string) {
  const base = one(active.filter((r) => r.kind === 'BASE'));
  const gift = one(active.filter((r) => r.kind === 'GIFT'));
  const dated = active.filter((r) => r.kind === 'DATED');
  const weekly = active.filter(
    (r) => r.kind === 'WEEKLY' && (r.settings as { days: number[] }).days.includes(weekdayOf(day)),
  );
  const event = dated.length ? one(dated) : weekly.length ? one(weekly) : null;
  const b = base.settings as { base: number; vip: number[] };
  const g = gift.settings as { ordinary: number; regular: number };
  const e = event?.settings as { gate: string; order: number; special: number } | undefined;
  const vip = b.vip;
  if (
    !Array.isArray(vip) ||
    vip.length !== 13 ||
    vip[0] !== 0 ||
    vip.some((n, i) => !Number.isInteger(n) || n > 100 || (i > 0 && n < vip[i - 1]))
  )
    throw new Error('loyalty_vip_invalid');
  const policy = readPolicy({
    baseId: base.id,
    giftId: gift.id,
    base: b.base,
    ordinary: g.ordinary,
    regular: g.regular,
    eventId: event?.id ?? null,
    gate: e ? e.gate : '0',
    order: e ? e.order : 1,
    special: e ? e.special : g.regular,
  });
  return { policy, vip, event };
}

export type Spend = Pick<
  LoyaltySpend,
  | 'sourceKey'
  | 'businessDay'
  | 'eligiblePaid'
  | 'vipRate'
  | 'coupon'
  | 'weekendEligible'
  | 'awarded'
  | 'reversed'
  | 'policy'
> & { redeemedPaid?: Prisma.Decimal | null };

export function spendEntitlement(row: Spend, total: Prisma.Decimal, dailyOnly = false) {
  const p = readPolicy(row.policy);
  const active = !dailyOnly && p.eventId !== null;
  // Points redemption reprices only this bill. The original eligiblePaid
  // still counts towards other receipts' daily threshold, even at 100%.
  const redeemed = row.redeemedPaid != null;
  const base = row.reversed ? new D(0) : (row.redeemedPaid ?? row.eligiblePaid).mul(p.base);
  let multiple = 1;
  if (!row.coupon && !redeemed) {
    if (row.sourceKey.startsWith('gift:'))
      multiple = row.weekendEligible ? (active ? p.special : p.regular) : p.ordinary;
    else if (active && row.weekendEligible && total.gte(p.gate)) multiple = p.order;
  }
  const vip = redeemed ? new D(0) : base.mul(row.vipRate);
  const awarded = base.mul(multiple).add(vip).toDecimalPlaces(4, D.ROUND_HALF_UP);
  return {
    sourceKey: row.sourceKey,
    base,
    multiple,
    vip: vip.toDecimalPlaces(4, D.ROUND_HALF_UP),
    awarded,
    change: awarded.sub(row.awarded),
  };
}

export function dayEntitlements(rows: Spend[]) {
  let total = new D(0);
  for (const row of rows) {
    if (row.eligiblePaid.isNegative() || !row.eligiblePaid.isFinite()) throw new Error('invalid_loyalty_spend');
    if (!row.reversed && row.weekendEligible) total = total.plus(row.eligiblePaid);
  }
  return rows.map((row) => spendEntitlement(row, total));
}

export function receiptPoints(
  spend: Pick<LoyaltySpend, 'policy' | 'initialPaid' | 'vipRate' | 'firstAward' | 'firstCatchUp'>,
) {
  if (spend.firstAward == null || spend.firstCatchUp == null || spend.initialPaid == null) return null;
  const base = spend.initialPaid.mul(readPolicy(spend.policy).base);
  return {
    base,
    vip: base.mul(spend.vipRate).toDecimalPlaces(4, D.ROUND_HALF_UP),
    awarded: spend.firstAward,
    catchUp: spend.firstCatchUp,
  };
}

// Store the corrected entitlement per source. Only the difference moves the wallet.
async function reconcileDayTx(
  tx: Prisma.TransactionClient,
  dlmId: string,
  day: string,
  sourceOwner: string,
  include?: string,
) {
  const rows = await tx.loyaltySpend.findMany({
    where: {
      dlmId,
      sourceOwner,
      businessDay: day,
      OR: [{ reversed: false }, ...(include ? [{ sourceKey: include }] : [])],
    },
    orderBy: { sourceKey: 'asc' },
  });
  let delta = new D(0);
  const changes: { sourceKey: string; change: Prisma.Decimal }[] = [];
  for (const { sourceKey, awarded, change } of dayEntitlements(rows)) {
    if (change.isZero()) continue;
    await tx.loyaltySpend.update({ where: { sourceKey }, data: { awarded } });
    changes.push({ sourceKey, change });
    delta = delta.add(change);
  }
  return { delta, changes };
}

export async function registerSpendTx(
  tx: Prisma.TransactionClient,
  dlmId: string,
  origin: SpendOrigin,
  eligiblePaid: Prisma.Decimal,
  vipLevel: number,
) {
  const day = businessDay(origin.at);
  // Date-only previews show the last version that day. A receipt belongs to
  // its exact interval, even if it is processed after another publication.
  const versions = await tx.$queryRaw<CalendarRule[]>`SELECT * FROM loyalty_calendar
    WHERE "validFrom" <= (${origin.at}::timestamptz AT TIME ZONE 'UTC')
      AND ("validUntil" IS NULL OR "validUntil" > (${origin.at}::timestamptz AT TIME ZONE 'UTC')) ORDER BY id`;
  const { policy, vip } = policyForActive(versions, day);
  if (!Number.isInteger(vipLevel) || vipLevel < 0 || vipLevel > 12) throw new Error('invalid_loyalty_tier');
  const vipRate = new D(vip[vipLevel]).div(100);
  // A duplicate key must abort the entire financial transaction.
  await tx.loyaltySpend.create({
    data: {
      policy,
      vipLevel,
      initialPaid: eligiblePaid,
      dlmId,
      sourceOwner: dlmId,
      sourceKey: origin.sourceKey,
      businessDay: day,
      eligiblePaid,
      vipRate,
      weekendEligible: origin.weekendEligible,
      coupon: origin.coupon,
      awarded: 0,
    },
  });
  const { delta, changes } = await reconcileDayTx(tx, dlmId, day, dlmId);
  const current = changes.find((row) => row.sourceKey === origin.sourceKey)?.change ?? new D(0);
  const catchUp = delta.minus(current);
  await tx.loyaltySpend.update({
    where: { sourceKey: origin.sourceKey },
    data: { firstAward: current, firstCatchUp: catchUp },
  });
  return { delta, current, catchUp, catchUpEntries: changes.filter((row) => row.sourceKey !== origin.sourceKey) };
}

export async function tagPointsTx(tx: Prisma.TransactionClient, reason: string, sourceKey = '') {
  await tx.$executeRaw`SELECT set_config('dlm.loyalty_reason', ${reason}, true), set_config('dlm.loyalty_source', ${sourceKey}, true)`;
}

type Owner = { dlmId: string; discordUserId?: string | null };

export async function discountSpendPointsTx(
  tx: Prisma.TransactionClient,
  owner: Owner,
  sourceKey: string,
  reduction: Prisma.Decimal,
) {
  const row = await tx.loyaltySpend.findUnique({ where: { sourceKey } });
  if (row?.dlmId === owner.dlmId && row.redeemedPaid != null) throw new Error('points_already_redeemed');
  // Only split-wallet settlements reach this path. Missing facts must roll back the coupon.
  if (
    !row ||
    row.dlmId !== owner.dlmId ||
    row.coupon ||
    row.reversed ||
    reduction.lt(0) ||
    row.eligiblePaid.lt(reduction)
  ) {
    throw new Error('loyalty_discount_mismatch');
  }
  await tx.loyaltySpend.update({
    where: { sourceKey },
    data: { coupon: true, eligiblePaid: row.eligiblePaid.minus(reduction) },
  });
  const { delta, changes } = await reconcileDayTx(tx, owner.dlmId, row.businessDay, row.sourceOwner);
  if (!changes.length) return;
  if (delta.lt(0)) {
    const wallet = await tx.dlmUser.findUniqueOrThrow({
      where: { dlmId: owner.dlmId }, select: { loyaltyPoints: true },
    });
    if (wallet.loyaltyPoints.add(delta).lt(0)) throw new Error('coupon_points_spent');
  }
  // A lost daily threshold can remove awards from multiple orders. Retire
  // the corresponding lots individually under the same wallet lock.
  for (const entry of changes.sort((a, b) => b.change.cmp(a.change))) {
    await tagPointsTx(tx, 'DISCOUNT', entry.sourceKey);
    await tx.dlmUser.update({
      where: { dlmId: owner.dlmId },
      data: { loyaltyPoints: { increment: entry.change } },
      select: { dlmId: true },
    });
  }
}

// Several opening entries can belong to the same wallet after an account
// merge. Only the entry attached to the original receipt determines its debit.
export async function legacyAwardDebitTx(
  tx: Prisma.TransactionClient,
  dlmId: string,
  sourceKey: string,
  original: Prisma.Decimal,
) {
  if (original.isZero()) return original;
  const receipt = await tx.legacyLoyaltySource.findUnique({
    where: { sourceKey },
    select: { opening: { select: { dlmId: true, reason: true, sourceKey: true } } },
  });
  const opening = receipt?.opening;
  if (!opening || opening.dlmId !== dlmId || opening.reason !== 'UPGRADE') {
    throw new Error('legacy_award_owner_mismatch');
  }
  return opening.sourceKey === 'inactive' ? new D(0) : original;
}

export async function reverseSpendPointsTx(
  tx: Prisma.TransactionClient,
  owner: Owner,
  sourceKey: string,
  original: Prisma.Decimal,
  breakdown?: { sourceKey: string; change: Prisma.Decimal }[],
) {
  const row = await tx.loyaltySpend.findUnique({ where: { sourceKey } });
  let debit = original;
  if (row) {
    if (row.reversed || row.dlmId !== owner.dlmId) throw new Error('loyalty_reversal_mismatch');
    await tx.loyaltySpend.update({ where: { sourceKey }, data: { reversed: true } });
    const { delta, changes } = await reconcileDayTx(tx, owner.dlmId, row.businessDay, row.sourceOwner, sourceKey);
    debit = delta.negated();
    // When a reversal removes another receipt's catch-up, the aggregate
    // alone would burn unrelated old lots and leave stale excluded points.
    if (breakdown) breakdown.push(...changes);
  } else {
    debit = await legacyAwardDebitTx(tx, owner.dlmId, sourceKey, original);
  }
  if (!breakdown && !debit.isZero()) await tagPointsTx(tx, 'REVERSAL', sourceKey);
  return debit;
}

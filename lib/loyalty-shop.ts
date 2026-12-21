import { activeRules, businessDay, calendarTx, weekdayOf, type CalendarRule } from './loyalty-spend';
import { shiftDay, type Settings } from './loyalty-console';
import { Prisma, type PointShopItem } from '@prisma/client';
import { parseCustomVoucherRule } from './custom-voucher';
import { COUPON_VOUCHER_META, GIFT_NAME_BY_PRIZE_NAME } from './voucherCatalog';

const D = Prisma.Decimal;
type Listing = { id?: string; allowAllUsers?: boolean } & Pick<
  PointShopItem,
  'sku' | 'name' | 'createdAt' | 'deliveryType' | 'pointsCost' | 'couponType' | 'voucherRule'
>;
export type ShopTerms = {
  launchedAt: Date;
  introEndsAt: Date;
  now: Date;
  remaining: Prisma.Decimal;
  giftPrices: Map<string, Prisma.Decimal>;
  maxReferral: Prisma.Decimal;
  discounts?: Map<string, Prisma.Decimal>;
  limits?: Map<string, number>;
  grossRemaining?: Prisma.Decimal;
  held?: Prisma.Decimal;
};
const discountCaps: Record<string, [string, number]> = {
  DISCOUNT_90: ['0.1', 20],
  DISCOUNT_80: ['0.2', 100],
  DISCOUNT_70: ['0.3', 150],
  DISCOUNT_90_LOTTERY: ['0.1', 50],
};
const crownRates: Record<string, string> = {
  一日冠95折券: '0.95',
  一日冠92折券: '0.92',
  一日冠9折券: '0.9',
  一日冠75折券: '0.75',
  三日冠92折券: '0.92',
  三日冠9折券: '0.9',
  一周冠92折券: '0.92',
  一周冠9折券: '0.9',
  月冠名92折券: '0.92',
  月冠名9折券: '0.9',
};

type ActiveVoucher = Pick<Listing, 'couponType' | 'voucherRule' | 'sku' | 'name'> & {
  quantity: number;
  held: string;
};

export type ShopPreview = { day: string; calendar: CalendarRule[] };

async function shopSchedule(
  tx: Prisma.TransactionClient,
  dlmId: string | null,
  day: string,
  calendar: CalendarRule[],
) {
  const discounts = new Map<string, Prisma.Decimal>();
  const limits = new Map<string, number>();
  const start = new Map<string, string>();
  for (const rule of activeRules(calendar, day)) {
    if (rule.kind !== 'LIMIT' && rule.kind !== 'PROMO') continue;
    const s = rule.settings as Settings;
    if (!s.itemIds?.length) throw new Error('loyalty_shop_targets_missing');
    for (const id of s.itemIds) {
      if (rule.kind === 'PROMO') {
        const discount = new D(s.discount!);
        if (discounts.has(id) || !discount.gte('0.1') || !discount.lte('9.9'))
          throw new Error('loyalty_discount_invalid');
        discounts.set(id, discount);
      } else if (s.cycle !== 'NONE') {
        if (limits.has(id) || !s.cap || !Number.isInteger(s.cap) || s.cap < 1 || s.cap > 99)
          throw new Error('loyalty_limit_invalid');
        limits.set(id, s.cap);
        start.set(
          id,
          s.cycle === 'WEEK'
            ? shiftDay(day, 1 - weekdayOf(day))
            : s.cycle === 'MONTH'
              ? day.slice(0, 8) + '01'
              : day,
        );
      }
    }
  }
  if (dlmId && start.size) {
    // Count successful redemptions, never the mutable state of each voucher.
    const since = [...start.values()].sort()[0];
    const purchases = await tx.$queryRaw<{ id: string; day: string; qty: bigint }[]>`
      SELECT i."itemId" AS id,(o."createdAt" AT TIME ZONE 'UTC' AT TIME ZONE 'Europe/Berlin')::date::text AS day,
        sum(i.quantity) AS qty
      FROM "PointShopOrder" o JOIN "PointShopOrderItem" i ON i."orderId"=o.id
      WHERE o."dlmId"=${dlmId} AND o.status='SUCCESS' AND i."itemId" IN (${Prisma.join([...start.keys()])})
        AND o."createdAt">=(${since}::date::timestamp AT TIME ZONE 'Europe/Berlin' AT TIME ZONE 'UTC')
        AND o."createdAt"<((${day}::date+1)::timestamp AT TIME ZONE 'Europe/Berlin' AT TIME ZONE 'UTC')
      GROUP BY 1,2`;
    for (const p of purchases)
      if (p.day >= start.get(p.id)!) limits.set(p.id, Math.max(0, limits.get(p.id)! - Number(p.qty)));
  }
  return { discounts, limits };
}

export async function loadShopTermsTx(
  tx: Prisma.TransactionClient,
  dlmId: string | null,
  preview?: ShopPreview,
): Promise<ShopTerms> {
  const [program, gifts] = await Promise.all([
    tx.$queryRaw<Array<Omit<ShopTerms, 'giftPrices'> & { vouchers: ActiveVoucher[] }>>`
      SELECT "launchedAt", "introEndsAt", CASE WHEN ${preview?.day ?? null}::date IS DISTINCT FROM (statement_timestamp() AT TIME ZONE 'Europe/Berlin')::date
              AND ${preview?.day ?? null}::date IS NOT NULL
          THEN ${preview?.day ?? null}::date::timestamp AT TIME ZONE 'Europe/Berlin' AT TIME ZONE 'UTC'
          ELSE statement_timestamp() AT TIME ZONE 'UTC' END AS now,
        CASE WHEN ${dlmId}::text IS NULL THEN 0 ELSE personal_loyalty_budget(${dlmId}) END AS remaining,
        greatest(0.01, coalesce((SELECT max("payoutRate") FROM "Referral" WHERE enabled),0)) AS "maxReferral",
        coalesce((SELECT jsonb_agg(jsonb_build_object(
                  'couponType', "couponType", 'voucherRule', "voucherRuleSnapshot", 'sku', "itemSku",
                  'name', "itemName", 'quantity', quantity, 'held', "subsidyHold"::text))
                  FROM "PointShopGrant"
                  WHERE "dlmId"=${dlmId} AND "status"='ACTIVE' AND "deliveryStatus"='DELIVERED'
                    AND "deliveryType"='COUPON' AND NOT "budgetExempt"
                    AND ("expiresAt" IS NULL OR "expiresAt">statement_timestamp() AT TIME ZONE 'UTC')), '[]'::jsonb) AS vouchers
      FROM "LoyaltyProgram" WHERE id=1`,
    tx.gift.findMany({ where: { active: true, price: { gt: 0 } }, select: { GiftName: true, price: true } }),
  ]);
  if (program[0]?.remaining == null) throw new Error('loyalty_program_not_initialized');
  const { vouchers, ...rates } = program[0];
  const day = preview?.day ?? businessDay(rates.now);
  const schedule = await shopSchedule(tx, dlmId, day, preview?.calendar ?? (await calendarTx(tx, day)));
  const terms: ShopTerms = {
    ...rates,
    ...schedule,
    held: new D(0),
    giftPrices: new Map(gifts.map((g) => [g.GiftName, g.price!])),
  };
  // SQL already reserves each issued amount. Reserve just the difference for
  // legacy grants, a higher gift price or a higher referral rate since issuance.
  for (const voucher of vouchers) {
    const current = reserveCost(voucher, terms, false);
    const extra = current ? D.max(0, current.mul(voucher.quantity).minus(voucher.held)) : new D(0);
    terms.held = terms.held!.plus(voucher.held).plus(extra);
    terms.remaining = terms.remaining.minus(extra);
  }
  terms.grossRemaining = terms.remaining;
  terms.remaining = D.max(0, terms.remaining);
  return terms;
}

export function isBlockedCrown(item: Pick<Listing, 'sku' | 'name' | 'voucherRule' | 'couponType'>) {
  const rule = parseCustomVoucherRule(item.voucherRule);
  const name = (item.couponType && COUPON_VOUCHER_META[item.couponType]?.prizeName) || item.name;
  return (
    item.sku.trim().toUpperCase() === 'PS_CROWN_DAY_60_VOUCHER' ||
    [name, item.name].some((text) => /日冠(六|6(?:\.0+)?)折/.test(text.normalize('NFKC').replace(/\s/g, ''))) ||
    (rule?.kind === 'GIFT' && rule.giftName === '一日冠' && new D(rule.payRate).eq('0.6'))
  );
}

// Reserved only while the grant is active. The beneficiary is unknown at
// checkout, so conservatively cover a full payout plus both referral legs.
// Actual consumption replaces this hold with the audited shortfall.
function reserveCost(
  item: Pick<Listing, 'couponType' | 'name' | 'sku' | 'voucherRule'>,
  terms: ShopTerms,
  listing: boolean,
) {
  const custom = parseCustomVoucherRule(item.voucherRule);
  if (item.voucherRule !== null && !custom) return null;
  const name = (item.couponType ? COUPON_VOUCHER_META[item.couponType]?.prizeName : null) ?? item.name.trim();
  const gift = custom?.kind === 'GIFT' ? custom.giftName : GIFT_NAME_BY_PRIZE_NAME[name];
  const rate = new D(custom?.payRate ?? crownRates[name] ?? '0');
  if (listing && isBlockedCrown(item)) return null;
  let hold = new D(0);
  if (custom?.kind === 'ORDER_DISCOUNT') {
    const cap = new D(custom.maxDiscountAmount);
    hold = cap.plus(cap.div(new D(1).sub(rate)).mul(terms.maxReferral).mul(2));
  } else if (gift) {
    const price = terms.giftPrices.get(gift);
    if (!price?.gt(0)) return null;
    hold = price.mul(new D(1).plus(terms.maxReferral.mul(2)).minus(rate));
  } else if (item.couponType && COUPON_VOUCHER_META[item.couponType]?.isDiscount) {
    const config = discountCaps[item.couponType];
    if (!config) return null;
    const [discount, cap] = config;
    hold = new D(cap).plus(new D(cap).div(discount).mul(terms.maxReferral).mul(2));
  }
  return hold.toDecimalPlaces(4, D.ROUND_CEIL);
}

export function quoteListing(item: Listing, terms: ShopTerms) {
  if (item.deliveryType === 'BALANCE' || item.pointsCost.lte(0)) return null;
  // Old gift certificates can be fulfilled by their known prize names. Other
  // coupon rows require a supported type or an explicit effect to be delivered.
  if (
    item.deliveryType === 'COUPON' &&
    !item.couponType &&
    item.voucherRule == null &&
    item.sku.trim().toUpperCase() !== 'BLOCK_STACK_VOUCHER' &&
    !Object.hasOwn(GIFT_NAME_BY_PRIZE_NAME, item.name.trim())
  )
    return null;
  // An exemption changes the reservation, never the voucher's validity.
  const cost = reserveCost(item, terms, true);
  if (!cost) return null;
  const budgetExempt = item.allowAllUsers === true;
  const hold = budgetExempt ? new D(0) : cost;
  const intro =
    item.createdAt < terms.launchedAt && terms.now >= terms.launchedAt && terms.now < terms.introEndsAt;
  const promotion = item.id && terms.discounts?.get(item.id);
  const factor = D.min(intro ? 5 : 10, promotion || 10);
  const price = D.max('0.0001', item.pointsCost.mul(factor).div(10).toDecimalPlaces(4, D.ROUND_HALF_UP));
  const limit = (item.id && terms.limits?.get(item.id)) ?? 99;
  return { hold, budgetExempt, price, intro: intro && factor.eq(5), limit: Number(limit) };
}

export function maxQuantity(remaining: Prisma.Decimal, hold: Prisma.Decimal) {
  if (hold.isZero()) return 99;
  return D.max(0, D.min(99, remaining.div(hold).floor())).toNumber();
}

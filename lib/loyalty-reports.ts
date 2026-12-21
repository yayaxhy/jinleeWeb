import { Prisma, type LoyaltyLedger } from '@prisma/client';
import { type Input, type Tx, text, requireValue } from './loyalty-actions';
import { isoDay, sources, messages as m } from './loyalty-console';
import { sourceDetails } from './loyalty-history';
import { businessDay, readPolicy, spendEntitlement } from './loyalty-spend';
import { loadShopTermsTx } from './loyalty-shop';
import { lookupAccount } from './loyalty-accounts';

const D = Prisma.Decimal;
const size = 20;
const print = (x: Prisma.Decimal) => x.toDecimalPlaces(4).toFixed();
const pageOf = (v: unknown) =>
  typeof v === 'number' && Number.isSafeInteger(v) && v >= 1 && v < 100000000 ? v : 1;
const filterReasons = (value: unknown) => {
  const reason = text(value);
  if (!reason) return Prisma.empty;
  requireValue(Object.hasOwn(sources, reason));
  return reason === 'OTHER'
    ? Prisma.sql`AND l.reason NOT IN (${Prisma.join(Object.keys(sources).filter((k) => k !== 'OTHER'))})`
    : Prisma.sql`AND l.reason=${reason}`;
};
async function bounds(tx: Tx, input: Input, defaultMonth = false) {
  const today = businessDay(new Date());
  const from = text(input.from) || (defaultMonth ? today.slice(0, 8) + '01' : '1970-01-01');
  const to = text(input.to) || today;
  requireValue(isoDay(from) && isoDay(to) && to >= from, m.dateOrder);
  const [r] = await tx.$queryRaw<{ lo: Date; hi: Date }[]>`SELECT
    ${from}::date::timestamp AT TIME ZONE 'Europe/Berlin' AT TIME ZONE 'UTC' AS lo,
    (${to}::date+1)::timestamp AT TIME ZONE 'Europe/Berlin' AT TIME ZONE 'UTC' AS hi`;
  return { ...r, from, to };
}
export async function auditPage(tx: Tx, input: Input) {
  const { lo, hi } = await bounds(tx, input);
  const page = pageOf(input.page);
  const rows = await tx.loyaltyOperation.findMany({
    where: {
      createdAt: { gte: lo, lt: hi },
      module: text(input.module) || undefined,
      action: text(input.filterAction) || undefined,
      status: text(input.status) || undefined,
      id: text(input.record) || undefined,
    },
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    skip: (page - 1) * size,
    take: size + 1,
    select: {
      id: true,
      createdAt: true,
      actor: true,
      module: true,
      action: true,
      subject: true,
      reason: true,
      before: true,
      after: true,
      related: true,
      corrects: true,
      status: true,
    },
  });
  return {
    page,
    more: rows.length > size,
    rows: rows.slice(0, size).map((row) => ({ ...row, createdAt: row.createdAt.toISOString() })),
  };
}
export async function ledgerPage(tx: Tx, input: Input) {
  const owner = await lookupAccount(tx, input.dlmId, 'DLM');
  const { dlmId } = owner;
  const { lo, hi } = await bounds(tx, input);
  const page = pageOf(input.page);
  const number = text(input.number).replace(/^#/, '');
  const order = number
    ? /^\d{1,10}$/.test(number) && +number <= 2147483647
      ? Prisma.sql`AND EXISTS (SELECT 1 FROM "Order" o WHERE o."displayNo"=${Number(number)} AND l."sourceKey"='order:'||o.id)`
      : Prisma.sql`AND FALSE`
    : Prisma.empty;
  // Filter after the running balance so hidden reasons, older pages and
  // pre-merge histories still add up to the master wallet.
  const records = await tx.$queryRaw<LoyaltyLedger[]>`
    WITH history AS (
      SELECT id,"dlmId","recordedOwner","postingFacts",reason,"sourceKey",delta,"createdAt",
        ${new D(owner.points)}::numeric-coalesce(sum(delta) OVER (ORDER BY id DESC ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING),0) AS "balanceAfter"
      FROM "LoyaltyLedger" WHERE "dlmId"=${dlmId}
    )
    SELECT * FROM history l WHERE l."createdAt">=${lo} AND l."createdAt"<${hi}
       ${order} ${filterReasons(input.source)}
    ORDER BY l.id DESC LIMIT ${size + 1} OFFSET ${(page - 1) * size}`;
  const rows = records.slice(0, size);
  const keys = rows.flatMap((r) => (r.sourceKey ? [r.sourceKey] : []));
  const [details, spends, operations, corrections] = await Promise.all([
    sourceDetails(
      tx,
      dlmId,
      rows.filter((r) => !r.reason.startsWith('MANUAL_')),
    ),
    tx.loyaltySpend.findMany({ where: { dlmId, sourceKey: { in: keys } } }),
    tx.loyaltyOperation.findMany({
      where: { id: { in: keys }, action: { in: ['ADD', 'DEBIT', 'CORRECT'] }, status: 'SUCCESS' },
      select: { id: true, reason: true, actor: true, action: true, corrects: true },
    }),
    tx.loyaltyOperation.findMany({ where: { corrects: { in: keys } }, select: { corrects: true, id: true } }),
  ]);
  type Posting = { paid: string; total: string; coupon: boolean; reversed: boolean; awarded: string };
  return {
    owner,
    page,
    more: records.length > size,
    rows: rows.map((row) => {
      const s = spends.find((x) => x.sourceKey === row.sourceKey);
      const policy = s ? readPolicy(s.policy) : null;
      const facts = row.postingFacts as Posting | null;
      const formula =
        s && facts
          ? spendEntitlement(
              { ...s, coupon: facts.coupon, reversed: facts.reversed, eligiblePaid: new D(facts.paid) },
              new D(facts.total),
            )
          : null;
      const manual = row.reason.startsWith('MANUAL_') ? operations.find((o) => o.id === row.sourceKey) : undefined;
      const correction = corrections.find((c) => c.corrects === row.sourceKey);
      return {
        id: String(row.id),
        time: row.createdAt.toISOString(),
        reason: row.reason,
        source: row.sourceKey,
        delta: row.delta.toFixed(),
        balance: row.balanceAfter.toFixed(),
        original: s?.sourceOwner ?? row.recordedOwner,
        detail: row.sourceKey ? (details.get(row.sourceKey) ?? null) : null,
        manual: manual ? { ...manual, corrected: correction?.id ?? null } : null,
        calculation:
          s && policy
            ? {
                policy,
                day: s.businessDay,
                coupon: facts?.coupon,
                reversed: facts?.reversed,
                eligible: facts ? new D(facts.paid).toFixed() : null,
                total: facts ? new D(facts.total).toFixed() : null,
                base: formula?.base.toFixed() ?? null,
                multiple: formula?.multiple ?? null,
                rate: s.vipRate.mul(100).toFixed(),
                level: s.vipLevel,
                vip: formula?.vip.toFixed() ?? null,
                awarded: facts ? new D(facts.awarded).toFixed() : null,
                first: s.firstAward?.toFixed() ?? null,
                catchUp: s.firstCatchUp?.toFixed() ?? null,
              }
            : null,
      };
    }),
  };
}

export async function giftList(tx: Tx) {
  const rows = await tx.gift.findMany({
    where: { OR: [{ giftImage: { category: '老板' } }, { loyaltyOwners: { some: {} } }] },
    select: {
      GiftName: true,
      loyaltyOwners: {
        select: { dlmId: true, owner: { select: { member: { select: { serverDisplayName: true } } } } },
      },
    },
    orderBy: { GiftName: 'asc' },
  });
  return rows.map((g) => ({
    name: g.GiftName,
    dlmId: g.loyaltyOwners[0]?.dlmId ?? null,
    nickname: g.loyaltyOwners[0]?.owner.member?.serverDisplayName?.trim() || null,
  }));
}

export async function analysis(tx: Tx, input: Input) {
  const { lo, hi, from, to } = await bounds(tx, input, true);
  const dlmId = text(input.dlmId) ? (await lookupAccount(tx, input.dlmId, 'DLM')).dlmId : null;
  const event = text(input.eventId);
  requireValue(!event || /^\d+$/.test(event));
  const source = text(input.source);
  const campaign = event ? Prisma.sql`AND s.policy->>'eventId'=${event}` : Prisma.empty;
  const byType = !source
    ? Prisma.empty
    : source === 'ORDER' || source === 'GIFT'
      ? Prisma.sql`AND s."sourceKey" LIKE ${source.toLowerCase() + ':%'}`
      : Prisma.sql`AND FALSE`;
  const reason = filterReasons(source);
  const wallet = dlmId ? Prisma.sql`AND l."dlmId"=${dlmId}` : Prisma.empty;
  // Gross issuance is read from the original posting, independently of
  // subsequent discounts. Catch-up postings are entirely incremental.
  const [points] = await tx.$queryRaw<Array<Record<string, Prisma.Decimal>>>`
    WITH selected AS (
      SELECT l.*,s.policy,s."weekendEligible" AS eligible,s."initialPaid",s."vipRate",coalesce((l."postingFacts"->>'coupon')::boolean,s.coupon) AS coupon,
        coalesce(s."initialPaid",s."eligiblePaid")*(s.policy->>'base')::numeric AS base
      FROM "LoyaltyLedger" l LEFT JOIN "LoyaltySpend" s ON s."sourceKey"=l."sourceKey" AND s."dlmId"=l."dlmId"
      WHERE l."createdAt">=${lo} AND l."createdAt"<${hi} ${wallet} ${reason} ${campaign}
    )
    SELECT count(*)::numeric AS entries,
      coalesce(sum(delta) FILTER (WHERE reason IN ('ORDER','GIFT','CATCH_UP','VOICE','CHAT','VIP','SPEND') AND delta>0),0) AS issued,
      coalesce(sum(CASE WHEN reason='CATCH_UP' THEN delta
        WHEN reason IN ('ORDER','GIFT') AND policy->>'eventId' IS NOT NULL AND eligible
        THEN greatest(0,delta-round(base*((CASE WHEN reason='GIFT' AND NOT coupon THEN (policy->>'regular')::numeric ELSE 1 END)+"vipRate"),4))
        ELSE 0 END),0) AS extra,
      coalesce(sum(delta) FILTER (WHERE reason IN ('DISCOUNT','REVERSAL')),0) AS adjustments,
      coalesce(-sum(delta) FILTER (WHERE reason='SHOP'),0) AS spent,
      coalesce(sum(delta) FILTER (WHERE reason IN ('MANUAL_ADD','MANUAL_DEBIT','MANUAL_CORRECT')),0) AS manual,
      coalesce(sum(delta) FILTER (WHERE reason NOT IN ('ORDER','GIFT','CATCH_UP','VOICE','CHAT','VIP','SPEND','SHOP','DISCOUNT','REVERSAL','MANUAL_ADD','MANUAL_DEBIT','MANUAL_CORRECT')
        OR (reason IN ('ORDER','GIFT','VOICE','CHAT','VIP','SPEND') AND delta<=0)),0) AS other
    FROM selected`;
  // The two balance snapshots describe the selected wallets at the bounds,
  // including imported balances, regardless of the posting filter.
  const [balances] = await tx.$queryRaw<{ opening: Prisma.Decimal; closing: Prisma.Decimal }[]>`
    WITH wallets AS (SELECT coalesce(sum("loyaltyPoints"),0) AS amount FROM "DlmUser"
       WHERE ${dlmId}::text IS NULL OR "dlmId"=${dlmId}),
    changes AS (SELECT coalesce(sum(l.delta),0) AS since,coalesce(sum(l.delta) FILTER (WHERE l."createdAt">=${hi}),0) AS later
       FROM "LoyaltyLedger" l WHERE l."createdAt">=${lo} ${wallet})
    SELECT amount-since AS opening,amount-later AS closing FROM wallets,changes`;
  const [redemptions] = await tx.$queryRaw<Array<Record<string, bigint>>>`
    WITH orders AS (
      SELECT id,"dlmId","totalItems" FROM "PointShopOrder"
      WHERE "createdAt">=${lo} AND "createdAt"<${hi} AND status='SUCCESS'
        AND (${dlmId}::text IS NULL OR "dlmId"=${dlmId})
        AND ${!event && (!source || source === 'SHOP')}
    ), grants AS (
      SELECT CASE WHEN g.status='USED' THEN 'used' WHEN g.status='EXPIRED'
        OR g."expiresAt"<=statement_timestamp() AT TIME ZONE 'UTC' THEN 'expired' ELSE 'active' END AS state,g.quantity
      FROM "PointShopGrant" g JOIN orders o ON g."orderId"=o.id
      WHERE g."deliveryType"='COUPON' AND g."deliveryStatus"='DELIVERED'
    )
    SELECT (SELECT count(DISTINCT "dlmId") FROM orders) AS people,
       (SELECT coalesce(sum("totalItems"),0) FROM orders) AS items,
       coalesce(sum(quantity) FILTER (WHERE state='used'),0) AS used,
       coalesce(sum(quantity) FILTER (WHERE state='expired'),0) AS expired,
       coalesce(sum(quantity) FILTER (WHERE state='active'),0) AS active FROM grants`;
  const [finance] = await tx.$queryRaw<Array<Record<string, Prisma.Decimal>>>`
    SELECT count(*)::numeric AS entries,count(*) FILTER (WHERE f.complete IS NOT TRUE)::numeric AS missing,
      coalesce(sum(f.paid) FILTER (WHERE f.complete),0) AS paid,
      coalesce(sum(f.discount) FILTER (WHERE f.complete),0) AS discount,
      coalesce(sum(f.payout) FILTER (WHERE f.complete),0) AS payout,
      coalesce(sum(f.promotional) FILTER (WHERE f.complete),0) AS promotional,
      coalesce(sum(f.referrals) FILTER (WHERE f.complete),0) AS referrals,
      coalesce(sum(greatest(0,f.margin)) FILTER (WHERE f.complete),0) AS positive,
      coalesce(sum(greatest(0,-f.margin)) FILTER (WHERE f.complete),0) AS loss,
      coalesce(sum(f.margin) FILTER (WHERE f.complete),0) AS margin
    FROM loyalty_finance f LEFT JOIN "LoyaltySpend" s ON s."sourceKey"=f.source
    WHERE f.posted>=${lo} AND f.posted<${hi} AND (${dlmId}::text IS NULL OR f.owner=${dlmId}) ${campaign}
      ${!source ? Prisma.empty : ['ORDER', 'GIFT'].includes(source) ? Prisma.sql`AND f.source LIKE ${source.toLowerCase() + ':%'}` : Prisma.sql`AND FALSE`}`;
  // Compute eligibility across the whole original account-day before applying
  // a source filter. An order can be unlocked by an eligible gift and vice versa.
  const [effect] = await tx.$queryRaw<Array<Record<string, Prisma.Decimal>>>`
    WITH all_spend AS (
      SELECT s.*,sum(CASE WHEN s."weekendEligible" THEN s."eligiblePaid" ELSE 0 END)
          OVER (PARTITION BY s."sourceOwner",s."businessDay") AS day_total
      FROM "LoyaltySpend" s WHERE NOT s.reversed AND s."businessDay" BETWEEN ${from} AND ${to}
        AND (${dlmId}::text IS NULL OR s."dlmId"=${dlmId}) AND s.policy->>'eventId' IS NOT NULL ${campaign}
    ), compared AS (
      SELECT *,s."weekendEligible" AND s."eligiblePaid">0 AS counted,
        round(s."eligiblePaid"*(s.policy->>'base')::numeric*(s."vipRate"+CASE
          WHEN s.coupon OR s."sourceKey" LIKE 'order:%' THEN 1
          WHEN s."weekendEligible" THEN (s.policy->>'regular')::numeric
          ELSE (s.policy->>'ordinary')::numeric END),4) AS daily
      FROM all_spend s WHERE true ${byType}
    ) SELECT count(DISTINCT "dlmId") FILTER (WHERE counted)::numeric AS people,
      count(DISTINCT "dlmId") FILTER (WHERE counted AND day_total>=(policy->>'gate')::numeric)::numeric AS reached,
      coalesce(sum("eligiblePaid") FILTER (WHERE counted),0) AS paid,coalesce(sum(awarded),0) AS actual,
      coalesce(sum(daily),0) AS daily,coalesce(sum(awarded-daily),0) AS difference FROM compared`;
  const strings = (row: Record<string, Prisma.Decimal>) =>
    Object.fromEntries(Object.entries(row).map(([k, v]) => [k, print(v)]));
  // Do not pool allowances or compute a historical total from today's rate.
  const current = dlmId ? await loadShopTermsTx(tx, dlmId) : null;
  return {
    from,
    to,
    available: current ? { at: current.now.toISOString(), amount: current.remaining.toFixed() } : null,
    empty: points.entries.isZero() && finance.entries.isZero() && !redemptions.items && effect.people.isZero(),
    points: strings({ ...points, ...balances }),
    shop: Object.fromEntries(Object.entries(redemptions).map(([k, v]) => [k, String(v)])),
    finance: strings(finance),
    effect: {
      ...strings(effect),
      rate: effect.people.gt(0)
        ? effect.reached.mul(100).div(effect.people).toDecimalPlaces(2).toFixed() + '%'
        : '—',
    } as Record<string, string>,
  };
}

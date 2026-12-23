import { Prisma } from '@prisma/client';
import { prisma } from '@/lib/prisma';
import { newEntityReportStart } from '@/lib/operating-entity-cutover';

type Range = { start: Date; end: Date; excludeDlmIds?: string[]; excludeDiscordIds?: string[] };
type Row = {
  refunded: Prisma.Decimal; reversed: Prisma.Decimal; refundCount: bigint; reversalCount: bigint;
  orderNet: Prisma.Decimal; giftNet: Prisma.Decimal;
  originalGross: Prisma.Decimal; originalPayout: Prisma.Decimal; cancelledGross: Prisma.Decimal; cancelledPayout: Prisma.Decimal;
};

// The commission entry remains gross. A points refund is its own wallet
// expense, offset only on reversal. It never becomes a recharge or a coupon.
// The order reverter zeroes the live gross/net fields. Restore the original
// values in their own period and recognize a cancellation on its actual date.
export async function redemptionCashFlows(params: Range, db: Pick<Prisma.TransactionClient,'$queryRaw'> = prisma) {
  const lo = newEntityReportStart(params.start);
  const hi = params.end;
  const owners = params.excludeDlmIds?.filter(Boolean) ?? [];
  const members = params.excludeDiscordIds?.filter(Boolean) ?? [];
  const excludeOwner = owners.length
    ? Prisma.sql` AND s."dlmId" NOT IN (${Prisma.join(owners)}) AND r."ownerAtPayment" NOT IN (${Prisma.join(owners)})`
    : Prisma.empty;
  const excludeMember = members.length
    ? Prisma.sql` AND coalesce(t."discordId",'') NOT IN (${Prisma.join(members)})` : Prisma.empty;
  const [r] = await db.$queryRaw<Row[]>`
    WITH events AS (
      SELECT r.amount,r.gross,r.payout,r."sourceKey" LIKE 'order:%' AS is_order,
        r."createdAt">=${lo} AND r."createdAt"<${hi} AS issued,
        r."reversedAt">=${lo} AND r."reversedAt"<${hi} AS cancelled,
        w."settledAt">=${lo} AND w."settledAt"<${hi} AND r."reversedAt" IS NOT NULL AS original,
        (TRUE ${excludeOwner} ${excludeMember}) AS expense
      FROM "PointRedemption" r JOIN "RedemptionWindow" w USING ("sourceKey")
      JOIN "LoyaltySpend" s USING ("sourceKey")
      JOIN "IndividualTransaction" t ON t."transactionId"=r."refundTransactionId"
      WHERE (r."createdAt">=${lo} AND r."createdAt"<${hi}) OR
        (r."reversedAt">=${lo} AND r."reversedAt"<${hi}) OR
        (r."reversedAt" IS NOT NULL AND w."settledAt">=${lo} AND w."settledAt"<${hi})
    )
    SELECT coalesce(sum(amount) FILTER (WHERE expense AND issued),0) AS refunded,
      coalesce(sum(-amount) FILTER (WHERE expense AND cancelled),0) AS reversed,
      count(*) FILTER (WHERE expense AND issued) AS "refundCount",
      count(*) FILTER (WHERE expense AND cancelled) AS "reversalCount",
      coalesce(sum(amount) FILTER (WHERE is_order AND issued),0) -
        coalesce(sum(amount) FILTER (WHERE is_order AND cancelled),0) AS "orderNet",
      coalesce(sum(amount) FILTER (WHERE NOT is_order AND issued),0) -
        coalesce(sum(amount) FILTER (WHERE NOT is_order AND cancelled),0) AS "giftNet",
      coalesce(sum(gross) FILTER (WHERE is_order AND original),0) AS "originalGross",
      coalesce(sum(payout) FILTER (WHERE is_order AND original),0) AS "originalPayout",
      coalesce(sum(gross) FILTER (WHERE is_order AND cancelled),0) AS "cancelledGross",
      coalesce(sum(payout) FILTER (WHERE is_order AND cancelled),0) AS "cancelledPayout"
    FROM events`;
  return {
    ...r, refundCount: Number(r.refundCount), reversalCount: Number(r.reversalCount),
    count: Number(r.refundCount + r.reversalCount), expense: r.refunded.add(r.reversed),
    flowGrossCorrection: r.originalGross.sub(r.cancelledGross),
    flowPayoutCorrection: r.originalPayout.sub(r.cancelledPayout),
    reversedCommission: r.cancelledGross.sub(r.cancelledPayout),
  };
}

type RedemptionFlows = Awaited<ReturnType<typeof redemptionCashFlows>>;

export function redemptionExpenseRows(flows: RedemptionFlows) {
  return [
    { reason: '积分抵扣', amount: flows.refunded, count: flows.refundCount },
    { reason: '积分抵扣撤销', amount: flows.reversed, count: flows.reversalCount },
  ];
}

export function redemptionExportRows(flows: RedemptionFlows) {
  const section = '支出记录(Expense + 邀请)';
  return redemptionExpenseRows(flows).flatMap(({ reason, amount, count }) => [
    { section, key: reason, value: amount.toString() },
    { section, key: reason + '笔数', value: count },
  ]);
}

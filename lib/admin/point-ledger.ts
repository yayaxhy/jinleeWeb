import { Prisma, type LoyaltyLedger } from '@prisma/client';
import { isoDay, messages, sources } from '@/lib/loyalty-console';
import { NEW_ENTITY_OPERATIONS_STARTED_AT } from '@/lib/operating-entity-cutover';

const pageSize = 20;

export const pointSources: Record<string, string> = {
  ...sources,
  REDEMPTION_ADJUSTMENT: '抵扣后奖励调整',
  REDEMPTION_REVERSAL: '撤销抵扣返还',
  SPEND: '消费赠分',
};

export function pointSource(reason: string) {
  if (reason === 'REDEMPTION_REFUND') return pointSources.REDEMPTION_REVERSAL;
  return Object.hasOwn(pointSources, reason) ? pointSources[reason] : pointSources.OTHER;
}

export function pointFilters(params: Record<string, string | string[] | undefined>) {
  const read = (key: string) => {
    const value = params[key];
    return (Array.isArray(value) ? value[0] : value)?.trim() ?? '';
  };
  const page = Number(read('page'));
  return {
    user: read('user'),
    number: read('number'),
    from: read('from'),
    to: read('to'),
    source: read('source'),
    direction: read('direction'),
    receipt: read('receipt'),
    page: Number.isSafeInteger(page) && page > 0 ? page : 1,
  };
}
export type PointFilters = ReturnType<typeof pointFilters>;

export function filterError({ from, to, source, direction, number, user, receipt }: PointFilters) {
  const id = number.replace(/^#/, '');
  if (number && (!/^\d{1,10}$/.test(id) || +id < 1 || +id > 2147483647)) {
    return '请填写有效的点单号或打赏号。';
  }
  if ((from && !isoDay(from)) || (to && !isoDay(to)) ||
      (source && !Object.hasOwn(pointSources, source)) || !['', 'in', 'out'].includes(direction) ||
      user.length > 128 || receipt.length > 128 || user.includes('\0') || receipt.includes('\0')) {
    return messages.loadFailed;
  }
  return from && to && to < from ? messages.dateOrder : null;
}

function ledgerConditions(f: PointFilters) {
  const clauses = [Prisma.sql`l."createdAt" > ${NEW_ENTITY_OPERATIONS_STARTED_AT.toISOString()}::timestamp`];
  if (f.receipt) {
    clauses.push(Prisma.sql`(l."sourceKey", l."dlmId") IN (
      SELECT r."sourceKey", s."dlmId" FROM "PointRedemption" r
      JOIN "LoyaltySpend" s ON s."sourceKey" = r."sourceKey"
      JOIN "IndividualTransaction" w ON w."transactionId" = r."refundTransactionId" AND w."dlmId" = s."dlmId"
      WHERE r."refundTransactionId" = ${f.receipt} AND r.amount > 0
        AND coalesce(w."deltaAmount", w."balanceAfter" - w."balanceBefore") = r.amount)`);
  }
  if (f.user) {
    // A current ID wins over retired bindings and nicknames containing that ID.
    clauses.push(Prisma.sql`l."dlmId" IN (
      WITH live AS (
        SELECT u."dlmId" FROM "DlmUser" u WHERE u."dlmId" = ${f.user} OR u."discordUserId" = ${f.user}
      ), owners AS (
        SELECT * FROM live
        UNION ALL
        SELECT "currentDlmId" FROM "AccountOwnership"
        WHERE "identityKind" IN ('DLM', 'DISCORD') AND "identityKey" = ${f.user}
          AND NOT EXISTS (SELECT 1 FROM live)
      )
      SELECT * FROM owners
      UNION ALL
      SELECT u."dlmId" FROM "DlmUser" u
      LEFT JOIN "Member" m ON m."dlmId" = u."dlmId" AND m."discordUserId" = u."discordUserId"
      WHERE NOT EXISTS (SELECT 1 FROM owners) AND (
           strpos(lower(m."serverDisplayName"), lower(${f.user})) > 0
        OR strpos(lower(u."discordDisplayName"), lower(${f.user})) > 0
        OR strpos(lower(u."wechatDisplayName"), lower(${f.user})) > 0))`);
  }
  if (f.number) {
    const n = Number(f.number.replace(/^#/, ''));
    clauses.push(Prisma.sql`l."sourceKey" IN (
      SELECT 'order:' || o.id FROM "Order" o WHERE o."displayNo" = ${n}
      UNION ALL SELECT 'gift:' || g.id FROM gift_audit g WHERE g."orderId" = ${n})`);
  }
  if (f.from) clauses.push(Prisma.sql`l."createdAt" >=
    (${f.from}::date::timestamp AT TIME ZONE 'Europe/Berlin' AT TIME ZONE 'UTC')`);
  if (f.to) clauses.push(Prisma.sql`l."createdAt" <
    ((${f.to}::date + 1)::timestamp AT TIME ZONE 'Europe/Berlin' AT TIME ZONE 'UTC')`);
  if (f.direction === 'in') clauses.push(Prisma.sql`l.delta > 0`);
  if (f.direction === 'out') clauses.push(Prisma.sql`l.delta < 0`);
  if (f.source === 'OTHER') {
    const known = Object.keys(pointSources).filter((key) => key !== 'OTHER');
    clauses.push(Prisma.sql`l.reason NOT IN (${Prisma.join([...known, 'REDEMPTION_REFUND'])})`);
  } else if (f.source === 'REDEMPTION_REVERSAL') {
    clauses.push(Prisma.sql`l.reason IN ('REDEMPTION_REVERSAL', 'REDEMPTION_REFUND')`);
  } else if (f.source) {
    clauses.push(Prisma.sql`l.reason = ${f.source}`);
  }
  return Prisma.join(clauses, ' AND ');
}

type Totals = { count: bigint; added: Prisma.Decimal; deducted: Prisma.Decimal; net: Prisma.Decimal };
export type PointEntry = Pick<LoyaltyLedger,
  'id' | 'dlmId' | 'recordedOwner' | 'reason' | 'createdAt' | 'delta' | 'balanceAfter'
> & {
  nickname: string | null;
  discordId: string | null;
  orderNo: number | null;
  giftNo: number | null;
  gift: string | null;
  quantity: Prisma.Decimal | null;
  recipient: string | null;
  gross: Prisma.Decimal | null;
  points: Prisma.Decimal | null;
  amount: Prisma.Decimal | null;
  adjustment: Prisma.Decimal | null;
  reversed: boolean;
  actor: string | null;
  operationReason: string | null;
  items: { item: string; quantity: number }[] | null;
};

export async function readPointLedger(tx: Prisma.TransactionClient, filters: PointFilters) {
  if (filterError(filters)) throw new Error('Invalid point ledger filters');
  await tx.$executeRaw`SET TRANSACTION READ ONLY`;
  const conditions = ledgerConditions(filters);
  const [totals] = await tx.$queryRaw<Totals[]>`
    SELECT count(*) AS count, coalesce(sum(l.delta) FILTER (WHERE l.delta > 0), 0) AS added,
      -coalesce(sum(l.delta) FILTER (WHERE l.delta < 0), 0) AS deducted, coalesce(sum(l.delta), 0) AS net
    FROM "LoyaltyLedger" l WHERE ${conditions}`;
  const pages = Math.max(1, Math.ceil(Number(totals.count) / pageSize));
  const page = Math.min(filters.page, pages);
  if (!totals.count) return { totals, page, pages, rows: [] as PointEntry[] };

  // Page first. Derive balances from all newer entries on the canonical account,
  // including those excluded by filters, as in the existing per-user ledger.
  const rows = await tx.$queryRaw<PointEntry[]>`
    WITH selected AS (
      SELECT l.id, l."dlmId", l."recordedOwner", l."sourceKey", l.reason, l.delta, l."balanceAfter", l."createdAt"
      FROM "LoyaltyLedger" l WHERE ${conditions}
      ORDER BY l."createdAt" DESC, l.id DESC LIMIT ${pageSize} OFFSET ${(page - 1) * pageSize}
    )
    SELECT l.id, l."dlmId", l."recordedOwner", l.reason, l.delta, l."createdAt",
      coalesce(u."loyaltyPoints" - coalesce((
        SELECT sum(n.delta) FROM "LoyaltyLedger" n WHERE n."dlmId" = l."dlmId" AND n.id > l.id
      ), 0), l."balanceAfter") AS "balanceAfter",
      u."discordUserId" AS "discordId",
      coalesce(nullif(m."serverDisplayName", ''), nullif(u."discordDisplayName", ''),
               nullif(u."wechatDisplayName", '')) AS nickname,
      o."displayNo" AS "orderNo", g."orderId" AS "giftNo", g."giftName" AS gift, g.quantity,
      coalesce(nullif(pm."serverDisplayName", ''), nullif(p."discordDisplayName", ''),
               nullif(p."wechatDisplayName", '')) AS recipient,
      coalesce(r.gross, a.gross, g.gross) AS gross, r.points, r.amount, r."rewardAdjustment" AS adjustment,
      (r."reversedAt" IS NOT NULL OR coalesce(s.reversed, false)) AS reversed,
      op.actor, op.reason AS "operationReason",
      CASE WHEN l.reason = 'SHOP' THEN (
        SELECT jsonb_agg(jsonb_build_object('item', i."itemName", 'quantity', i.quantity) ORDER BY i.id)
        FROM "PointShopOrder" cart JOIN "PointShopOrderItem" i ON i."orderId" = cart.id
        WHERE cart."cartId" = l."sourceKey" AND cart."dlmId" IN (l."dlmId", l."recordedOwner")
          AND cart.status = 'SUCCESS'
      ) END AS items
    FROM selected l
    LEFT JOIN "DlmUser" u ON u."dlmId" = l."dlmId"
    LEFT JOIN "Member" m ON m."dlmId" = u."dlmId" AND m."discordUserId" = u."discordUserId"
    LEFT JOIN "LoyaltySpend" s ON s."sourceKey" = l."sourceKey" AND s."dlmId" = l."dlmId"
    LEFT JOIN "PointRedemption" r ON r."sourceKey" = s."sourceKey"
    LEFT JOIN gift_audit g ON l."sourceKey" LIKE 'gift:%' AND g.id = substr(l."sourceKey", 6)
      AND (s."sourceKey" IS NOT NULL OR g."giverDlmId" IN (l."dlmId", l."recordedOwner"))
    LEFT JOIN order_audit a ON l."sourceKey" LIKE 'order:%' AND a."orderId" = substr(l."sourceKey", 7)
      AND (s."sourceKey" IS NOT NULL OR a."hostDlmId" IN (l."dlmId", l."recordedOwner"))
    LEFT JOIN "Order" o ON o.id = a."orderId"
    LEFT JOIN "Transaction" t ON t."Transid" = coalesce(g."paymentTransactionId", a."paymentTransactionId")
      AND t."fromDlmId" IN (l."dlmId", l."recordedOwner")
    LEFT JOIN "DlmUser" p ON p."dlmId" = coalesce(t."toDlmId", g."receiverDlmId", a."workerDlmId")
    LEFT JOIN "Member" pm ON pm."dlmId" = p."dlmId" AND pm."discordUserId" = p."discordUserId"
    LEFT JOIN "LoyaltyOperation" op ON op.id = l."sourceKey" AND op.status = 'SUCCESS'
      AND l.reason = 'MANUAL_' || op.action AND op.subject IN (l."dlmId", l."recordedOwner")
    ORDER BY l."createdAt" DESC, l.id DESC`;
  return { totals, page, pages, rows };
}

export type PointLedger = Awaited<ReturnType<typeof readPointLedger>>;

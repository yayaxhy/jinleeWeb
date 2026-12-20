import { Prisma } from '@prisma/client';
import { QUOTATION_CODE_LABEL } from '@/constants/peiwan';
import {
  canViewAdminHome,
  canViewKefuWorkspace,
  canViewOrderRequests,
  canViewRevenue,
  canViewTransactions,
  getAdminDiscordIds,
} from '@/lib/admin';
import { hasSettlementAccount } from '@/lib/admin/settlement-access';
import {
  formatDateTimeInputCentralEuropean,
  parseDateTimeLocalAsCentralEuropean,
} from '@/lib/centralEuropeanDateRange';
import { roundDownTo } from '@/lib/numberFormat';
import { newEntityOnlyTime, newEntityReportStart } from '@/lib/operating-entity-cutover';
import { prisma } from '@/lib/prisma';
import { getSettlementOperableOwnerIds, isSettlementFinance } from '@/lib/settlement-reconciliation';

const percentageChange = (value: number, previous: number) =>
  previous === 0 ? null : Number((((value - previous) / previous) * 100).toFixed(1));

async function loadRevenue(today: string, now: Date) {
  // Advance calendar labels, then resolve local midnight separately for DST.
  const dates = Array.from({ length: 14 }, (_, index) =>
    new Date(Date.parse(today) + (index - 13) * 86_400_000).toISOString().slice(0, 10),
  );
  const midnight = parseDateTimeLocalAsCentralEuropean(`${dates[0]}T00:00`);
  if (!midnight) return null;

  // Match /admin/revenue's order gross and count. Order.endedAt is a UTC timestamp without time zone.
  const rows = await prisma.$queryRaw<{ day: string; gross: Prisma.Decimal; orders: number }[]>`
    SELECT to_char("endedAt" AT TIME ZONE 'UTC' AT TIME ZONE 'Europe/Rome', 'YYYY-MM-DD') AS day,
           COALESCE(SUM("grossAmount"), 0) AS gross,
           COUNT(*)::int AS orders
    FROM "Order"
    WHERE status = 'ENDED'
      AND "endedAt" >= (${newEntityReportStart(midnight)}::timestamptz AT TIME ZONE 'UTC')
      AND "endedAt" <= (${now}::timestamptz AT TIME ZONE 'UTC')
    GROUP BY 1
  `;
  const byDate = new Map(rows.map((row) => [row.day, row]));
  const daily = dates.map((date) => {
    const row = byDate.get(date);
    return { date, gross: Number(row?.gross ?? 0), orders: row?.orders ?? 0 };
  });
  const sumGross = (days: typeof daily) =>
    days.reduce((total, day) => total.add(day.gross), new Prisma.Decimal(0)).toNumber();
  const days = daily.slice(7);
  const weeklyGross = sumGross(days);
  return {
    days,
    weeklyGross,
    weeklyChange: percentageChange(weeklyGross, sumGross(daily.slice(0, 7))),
    grossChange: percentageChange(days[6].gross, days[5].gross),
    ordersChange: percentageChange(days[6].orders, days[5].orders),
  };
}

async function loadRunningOrders() {
  const where: Prisma.OrderWhereInput = { status: 'RUNNING', createdAt: newEntityOnlyTime() };
  const [count, rows] = await Promise.all([
    prisma.order.count({ where }),
    prisma.order.findMany({
      where,
      orderBy: [{ acceptedAt: 'desc' }, { createdAt: 'desc' }],
      take: 4,
      select: {
        id: true,
        displayNo: true,
        workerId: true,
        worker: { select: { serverDisplayName: true } },
        dispatchRequest: { select: { game: true } },
        quotationCode: true,
        stopwatchStartAt: true,
        acceptedAt: true,
        createdAt: true,
        chargedGross: true,
      },
    }),
  ]);
  return {
    count,
    orders: rows.map((order) => ({
      id: order.id,
      displayNo: order.displayNo,
      workerName: order.worker.serverDisplayName || order.workerId,
      game:
        order.dispatchRequest?.game?.trim() ||
        (order.quotationCode === 'Q1' ? null : QUOTATION_CODE_LABEL[order.quotationCode]),
      startedAt: (order.stopwatchStartAt ?? order.acceptedAt ?? order.createdAt).getTime(),
      amount: roundDownTo(Number(order.chargedGross)),
    })),
  };
}

async function countAwaitingReply() {
  // Count conversations, not messages. Automated notifications do not answer the user.
  const [row] = await prisma.$queryRaw<{ count: number }[]>`
    SELECT COUNT(*)::int AS count
    FROM "MiniConversation" c
    WHERE c.type = 'SUPPORT' AND c."userAId" IS NOT NULL
      AND (
        SELECT m."senderType" FROM "MiniMessage" m
        WHERE m."conversationId" = c.id AND m."senderType" IN ('USER', 'ADMIN')
        ORDER BY m."createdAt" DESC, m.id DESC LIMIT 1
      ) = 'USER'
  `;
  return row.count;
}

async function countReconciliations(discordId: string) {
  const finance = isSettlementFinance(discordId);
  let ownerId: string | undefined;
  if (!finance) {
    for (const id of [discordId, ...getSettlementOperableOwnerIds(discordId)]) {
      if (await hasSettlementAccount(id)) {
        ownerId = id;
        break;
      }
    }
    if (!ownerId) return null;
  }

  // Match the reconciliation page's manual operator filter without loading all historical payments.
  const ids = [...getAdminDiscordIds()];
  const [zpay, stripe] = await Promise.all([
    prisma.zPayRechargeOrder.findMany({
      where: { OR: [{ outTradeNo: { in: ids } }, { gatewayTradeNo: { in: ids } }] },
      select: { outTradeNo: true, gatewayTradeNo: true },
    }),
    prisma.stripePayment.findMany({
      where: {
        OR: [{ outTradeNo: { in: ids } }, { paymentIntentId: { in: ids } }, { checkoutSessionId: { in: ids } }],
      },
      select: { outTradeNo: true, paymentIntentId: true, checkoutSessionId: true },
    }),
  ]);
  const automated = new Set([
    ...zpay.flatMap((row) => [row.outTradeNo, row.gatewayTradeNo]),
    ...stripe.flatMap((row) => [row.outTradeNo, row.paymentIntentId, row.checkoutSessionId]),
  ]);
  return prisma.recharge.count({
    where: {
      createdAt: newEntityOnlyTime(),
      amount: { not: 0 },
      fromWhom: { in: ids.filter((id) => !automated.has(id)) },
      ...(finance
        ? {
            OR: [
              { settlementReconciliation: null },
              { settlementReconciliation: { status: { in: ['PENDING_FINANCE', 'OWNER_DISPUTED'] } } },
            ],
          }
        : { settlementReconciliation: { ownerDiscordId: ownerId, status: 'FINANCE_CONFIRMED' } }),
    },
  });
}

async function readPanel<T>(name: string, load: () => Promise<T>) {
  try {
    return await load();
  } catch (error) {
    console.error('[admin/dashboard]', name, error instanceof Error ? error.name : 'unknown');
    return null;
  }
}

export async function getAdminDashboard(discordId: string, now = new Date()) {
  const today = formatDateTimeInputCentralEuropean(now).slice(0, 10);
  if (!canViewAdminHome(discordId)) {
    return {
      today,
      revenue: null,
      running: null,
      todos: { support: null, reconciliation: null, moderation: null },
    };
  }
  const [revenue, running, support, reconciliation, moderation] = await Promise.all([
    canViewRevenue(discordId) ? readPanel('revenue', () => loadRevenue(today, now)) : null,
    canViewOrderRequests(discordId) ? readPanel('running', loadRunningOrders) : null,
    canViewKefuWorkspace(discordId) ? readPanel('support', countAwaitingReply) : null,
    readPanel('reconciliation', () => countReconciliations(discordId)),
    canViewTransactions(discordId)
      ? readPanel('moderation', () => prisma.miniMessageModerationEvent.count({ where: { reviewedAt: null } }))
      : null,
  ]);
  return { today, revenue, running, todos: { support, reconciliation, moderation } };
}

export type AdminDashboard = Awaited<ReturnType<typeof getAdminDashboard>>;

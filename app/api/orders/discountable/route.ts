import { NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { getCurrentDlmUser } from '@/lib/current-dlm-user';
import { newEntityOnlyTime } from '@/lib/operating-entity-cutover';

const MAX_FETCH = 50;
const MAX_RETURN = 20;
const DISCOUNT_PRIZE_NAMES = ['8折券', '7折券', '特殊9折券', '特殊九折券'];

export async function GET(request: Request) {
  const currentUser = await getCurrentDlmUser(request);
  if (!currentUser) {
    return NextResponse.json({ error: 'unauthorized' }, { status: 401 });
  }

  const orders = await prisma.order.findMany({
    where: {
      hostDlmId: currentUser.dlmId,
      status: 'ENDED',
      createdAt: newEntityOnlyTime(),
    },
    orderBy: { endedAt: 'desc' },
    take: MAX_FETCH,
    select: {
      id: true,
      displayNo: true,
      workerId: true,
      unitPrice: true,
      totalMinutes: true,
      fundingCheckedAt: true,
      grossAmount: true,
      endedAt: true,
    },
  });

  const orderIds = orders.map((o) => o.id);
  if (orderIds.length === 0) {
    return NextResponse.json({ orders: [] });
  }

  const [couponUsage, pointShopUsage, lotteryUsage, revertedOrders] = await Promise.all([
    prisma.coupon.findMany({
      where: { orderId: { in: orderIds }, status: 'USED' },
      select: { orderId: true },
    }),
    prisma.pointShopGrant.findMany({
      where: {
        consumeOrderId: { in: orderIds },
        deliveryType: 'COUPON',
        couponStatus: 'USED',
      },
      select: { consumeOrderId: true },
    }),
    prisma.lotteryDraw.findMany({
      where: {
        consumeOrderId: { in: orderIds },
        status: 'USED',
        prize: { name: { in: DISCOUNT_PRIZE_NAMES } },
      },
      select: { consumeOrderId: true },
    }),
    prisma.revert.findMany({
      where: { originalTransactionId: { in: orderIds.map((id) => `ORDER:${id}`) } },
      select: { originalTransactionId: true },
    }),
  ]);

  const ineligibleIds = new Set<string>();
  couponUsage.forEach((item) => item.orderId && ineligibleIds.add(item.orderId));
  pointShopUsage.forEach((item) => item.consumeOrderId && ineligibleIds.add(item.consumeOrderId));
  lotteryUsage.forEach((item) => item.consumeOrderId && ineligibleIds.add(item.consumeOrderId));
  revertedOrders.forEach((item) => ineligibleIds.add(item.originalTransactionId.slice('ORDER:'.length)));

  const eligible = orders
    .filter((order) => {
      if (ineligibleIds.has(order.id)) return false;
      const minutes = Number(order.totalMinutes ?? 0);
      if (!Number.isFinite(minutes) || minutes <= 5) return false;
      const unitPrice = Number(order.unitPrice ?? 0);
      if (!Number.isFinite(unitPrice) || unitPrice <= 0) return false;
      return true;
    })
    .slice(0, MAX_RETURN);

  return NextResponse.json({
    orders: eligible.map((order) => ({
      id: order.id,
      displayNo: order.displayNo,
      workerId: order.workerId,
      totalMinutes: order.totalMinutes,
      totalAmount: order.fundingCheckedAt != null
        ? order.grossAmount?.toFixed(2)
        : (Number(order.unitPrice) * Math.max(0, Number(order.totalMinutes) - 5) / 60).toFixed(2),
      endedAt: order.endedAt,
    })),
  });
}

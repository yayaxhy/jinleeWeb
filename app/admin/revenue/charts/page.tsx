import Link from 'next/link';
import { redirect } from 'next/navigation';
import { prisma } from '@/lib/prisma';
import { getServerSession } from '@/lib/session';
import { canViewRevenue } from '@/lib/admin';
import { LineGraphCard, type DailyPoint } from '../../_components/LineGraphCard';
import {
  formatDateTimeInputCentralEuropean,
  parseCentralEuropeanDateRange,
} from '@/lib/centralEuropeanDateRange';
import { newEntityReportStart } from '@/lib/operating-entity-cutover';

export const metadata = {
  title: '收益图表',
};

type PageProps = {
  searchParams?: Promise<Record<string, string | string[] | undefined>>;
};

const DAY_MS = 24 * 60 * 60 * 1000;

const normalizeId = (raw: string) => {
  const cleaned = raw.trim().replace(/^<@!?/, '').replace(/>$/, '');
  return /^\d+$/.test(cleaned) ? cleaned : '';
};

const parseExcludeIds = (value: string) =>
  value
    .split(/[\s,]+/)
    .map(normalizeId)
    .filter(Boolean);

const pad2 = (value: number) => String(value).padStart(2, '0');

const parseDateTimeInputValue = (value: string) => {
  const match = value.match(/^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/);
  if (!match) return null;

  const [, year, month, day, hour, minute] = match;
  return {
    year: Number(year),
    month: Number(month),
    day: Number(day),
    hour: Number(hour),
    minute: Number(minute),
  };
};

const toDayKey = (date: Date) => formatDateTimeInputCentralEuropean(date).slice(0, 10);

const parseNumber = (value: unknown): number => {
  if (value === null || value === undefined) return 0;
  if (typeof value === 'number') return Number.isFinite(value) ? value : 0;
  if (typeof value === 'bigint') return Number(value);
  if (typeof value === 'string') {
    const numeric = Number(value);
    return Number.isFinite(numeric) ? numeric : 0;
  }
  if (typeof value === 'object' && value !== null && 'toString' in value) {
    const text = (value as { toString?: () => string }).toString?.();
    const numeric = Number(text);
    return Number.isFinite(numeric) ? numeric : 0;
  }
  return 0;
};

const buildDailySeries = <T extends Record<string, unknown>>(
  rows: T[],
  dateField: keyof T,
  valueField: keyof T,
  allDays: string[]
): DailyPoint[] => {
  const sumMap = new Map<string, number>();
  for (const row of rows) {
    const rawDate = row[dateField];
    if (!(rawDate instanceof Date) || Number.isNaN(rawDate.getTime())) continue;
    const key = toDayKey(rawDate);
    sumMap.set(key, (sumMap.get(key) ?? 0) + parseNumber(row[valueField]));
  }
  return allDays.map((day) => ({ day, value: sumMap.get(day) ?? 0 }));
};

const buildDayKeys = (startValue: string, endValue: string) => {
  const startParts = parseDateTimeInputValue(startValue);
  const endParts = parseDateTimeInputValue(endValue);
  if (!startParts || !endParts) return [];

  const startDay = Date.UTC(startParts.year, startParts.month - 1, startParts.day, 0, 0, 0, 0);
  const endDay = Date.UTC(endParts.year, endParts.month - 1, endParts.day, 0, 0, 0, 0);
  const endHasTime = endParts.hour !== 0 || endParts.minute !== 0;
  const endExclusive = endDay + (endHasTime ? DAY_MS : 0);
  const keys: string[] = [];
  for (let cur = startDay; cur < endExclusive; cur += DAY_MS) {
    const date = new Date(cur);
    keys.push(`${date.getUTCFullYear()}-${pad2(date.getUTCMonth() + 1)}-${pad2(date.getUTCDate())}`);
  }
  return keys;
};

const subtractDailySeries = (base: DailyPoint[], deduction: DailyPoint[]): DailyPoint[] => {
  const deductionMap = new Map(deduction.map((point) => [point.day, point.value]));
  return base.map((point) => ({
    day: point.day,
    value: point.value - (deductionMap.get(point.day) ?? 0),
  }));
};

const buildSearchHref = (pathname: string, params: Record<string, string>) => {
  const qs = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value) qs.set(key, value);
  }
  const query = qs.toString();
  return query ? `${pathname}?${query}` : pathname;
};

export default async function AdminRevenueChartsPage(props: PageProps) {
  const session = await getServerSession();
  if (!session?.discordId || !canViewRevenue(session.discordId)) {
    redirect('/');
  }

  const searchParams = (await props.searchParams) ?? {};
  const startParam = Array.isArray(searchParams.startDate) ? searchParams.startDate[0] : searchParams.startDate;
  const endParam = Array.isArray(searchParams.endDate) ? searchParams.endDate[0] : searchParams.endDate;
  const excludeRechargeParam = Array.isArray(searchParams.excludeRecharge)
    ? searchParams.excludeRecharge[0]
    : searchParams.excludeRecharge;
  const excludeMemberParam = Array.isArray(searchParams.excludeMember)
    ? searchParams.excludeMember[0]
    : searchParams.excludeMember;

  const range = parseCentralEuropeanDateRange(startParam, endParam);
  const start = newEntityReportStart(range.start);
  const { end, endValue } = range;
  const startValue = formatDateTimeInputCentralEuropean(start);
  const excludeRechargeInput = (excludeRechargeParam ?? '').trim();
  const excludeMemberInput = (excludeMemberParam ?? '').trim();
  const excludeRechargeIds = excludeRechargeInput ? parseExcludeIds(excludeRechargeInput) : [];

  const [rechargeRows, giftRows, revertedGiftRows, orderRows, commissionRows] = await Promise.all([
    prisma.recharge.findMany({
      where: {
        createdAt: { gte: start, lt: end },
        ...(excludeRechargeIds.length
          ? { OR: [{ toWhom: null }, { toWhom: { notIn: excludeRechargeIds } }] }
          : {}),
      },
      select: { createdAt: true, amount: true },
      orderBy: { createdAt: 'asc' },
    }),
    prisma.giftAudit.findMany({
      where: { createdAt: { gte: start, lt: end } },
      select: { createdAt: true, gross: true },
      orderBy: { createdAt: 'asc' },
    }),
    prisma.$queryRaw<{ createdAt: Date; gross: unknown; feeAmount: unknown }[]>`
      SELECT
        ga."createdAt" AS "createdAt",
        ga."gross" AS "gross",
        ga."feeAmount" AS "feeAmount"
      FROM "gift_audit" ga
      JOIN "revert" r
        ON r."originalTransactionId" = ga."individualTransactionId"
      WHERE r."status" = 'SUCCESS'
        AND ga."createdAt" >= ${start}
        AND ga."createdAt" < ${end}
      ORDER BY ga."createdAt" ASC
    `,
    prisma.order.findMany({
      where: { status: 'ENDED', endedAt: { gte: start, lt: end } },
      select: { endedAt: true, grossAmount: true },
      orderBy: { endedAt: 'asc' },
    }),
    prisma.commission.findMany({
      where: { createdAt: { gte: start, lt: end } },
      select: { createdAt: true, feeAmount: true },
      orderBy: { createdAt: 'asc' },
    }),
  ]);

  const allDays = buildDayKeys(startValue, endValue);
  const rechargeSeries = buildDailySeries(rechargeRows, 'createdAt', 'amount', allDays);
  const rawGiftSeries = buildDailySeries(giftRows, 'createdAt', 'gross', allDays);
  const revertedGiftSeries = buildDailySeries(revertedGiftRows, 'createdAt', 'gross', allDays);
  const giftSeries = subtractDailySeries(rawGiftSeries, revertedGiftSeries);
  const orderSeries = buildDailySeries(orderRows, 'endedAt', 'grossAmount', allDays);
  const rawCommissionSeries = buildDailySeries(commissionRows, 'createdAt', 'feeAmount', allDays);
  const revertedGiftFeeSeries = buildDailySeries(revertedGiftRows, 'createdAt', 'feeAmount', allDays);
  const commissionSeries = subtractDailySeries(rawCommissionSeries, revertedGiftFeeSeries);

  const revenueHref = buildSearchHref('/admin/revenue', {
    startDate: startValue,
    endDate: endValue,
    excludeRecharge: excludeRechargeInput,
    excludeMember: excludeMemberInput,
  });

  return (
    <div className="space-y-6 text-white">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <p className="text-xs uppercase tracking-[0.5em] text-white/60">ADMIN</p>
          <h2 className="text-2xl font-semibold">查看表格</h2>
          <p className="mt-1 text-sm text-white/60">
            区间（中欧时区 CET/CEST）：{startValue.replace('T', ' ')} ~ {endValue.replace('T', ' ')}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-3">
          <Link
            href={revenueHref}
            className="inline-flex items-center justify-center rounded-full border border-white/20 px-5 py-2 text-sm text-white hover:bg-white/10"
          >
            返回查看收益
          </Link>
          <Link
            href="/admin"
            className="inline-flex items-center justify-center rounded-full border border-white/20 px-5 py-2 text-sm text-white hover:bg-white/10"
          >
            返回管理首页
          </Link>
        </div>
      </div>

      <div className="space-y-5">
        <LineGraphCard title="每日总充值" points={rechargeSeries} stroke="#f5c542" subtitle="Recharge.amount（日汇总）" />
        <LineGraphCard title="每日总打赏" points={giftSeries} stroke="#55d4ff" subtitle="GiftAudit.gross - 打赏撤销（日净值）" />
        <LineGraphCard title="每日总单子金额" points={orderSeries} stroke="#7ef0b3" subtitle="已结束订单 grossAmount（日净值）" />
        <LineGraphCard title="每日总抽成收益" points={commissionSeries} stroke="#ff8b8b" subtitle="Commission.feeAmount - 打赏撤销抽成（日净值）" />
      </div>
    </div>
  );
}

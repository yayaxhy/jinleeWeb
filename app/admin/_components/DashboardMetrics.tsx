import Link from 'next/link';
import type { CSSProperties } from 'react';
import {
  ArrowTrendingDownIcon,
  ArrowTrendingUpIcon,
  ArrowUpRightIcon,
  ChatBubbleLeftEllipsisIcon,
  ClockIcon,
} from '@heroicons/react/24/outline';
import type { AdminDashboard } from '@/lib/admin/dashboard';
import { formatAmountDown2 } from '@/lib/numberFormat';

function Change({ value }: { value?: number | null }) {
  if (value == null) return null;
  return (
    <em>
      {value < 0 ? <ArrowTrendingDownIcon /> : value > 0 ? <ArrowTrendingUpIcon /> : null}
      {value}%
    </em>
  );
}

function Value({ value, money = false }: { value?: number; money?: boolean }) {
  if (value === undefined) return <b>—</b>;
  const text = money ? formatAmountDown2(value).replace(/\.00$/, '') : value.toLocaleString('zh-CN');
  return (
    <b
      className={text.length > 9 ? 'long-value' : undefined}
      style={{ '--value-length': text.length + Number(money) } as CSSProperties}
    >
      {money && <small>¥</small>}
      {text}
    </b>
  );
}

function Sparkline({ id, values }: { id: string; values: number[] }) {
  if (values.length < 2) return null;
  const low = Math.min(...values),
    high = Math.max(...values);
  const points = values.map((value, index) => ({
    x: 4 + (220 * index) / (values.length - 1),
    y: high === low ? 40 : 60 - ((value - low) / (high - low)) * 50,
  }));
  const path = points.reduce((d, p, i) => {
    if (!i) return `M${p.x} ${p.y}`;
    const prev = points[i - 1],
      mid = (prev.x + p.x) / 2;
    return d + ` C${mid} ${prev.y} ${mid} ${p.y} ${p.x} ${p.y}`;
  }, '');
  return (
    <svg className="spark" viewBox="0 0 230 83" preserveAspectRatio="none" aria-hidden="true">
      <defs>
        <linearGradient id={id} x2="0" y2="1">
          <stop stopColor="currentColor" stopOpacity=".24" />
          <stop offset="1" stopColor="currentColor" stopOpacity="0" />
        </linearGradient>
      </defs>
      <path fill={`url(#${id})`} d={path + ' V83 H4 Z'} />
      <path fill="none" stroke="currentColor" strokeWidth="3.2" strokeLinecap="round" d={path} />
      <circle
        cx="224"
        cy={points[points.length - 1].y}
        r="5.5"
        fill="currentColor"
        stroke="white"
        strokeWidth="2.3"
      />
    </svg>
  );
}

function RevenueCards({ revenue, today }: Pick<AdminDashboard, 'revenue' | 'today'>) {
  const days = revenue?.days ?? [];
  const last = days.at(-1);
  const max = Math.max(1, ...days.map((day) => day.gross));
  const end = new Date(Date.parse(today) + 86400000).toISOString().slice(0, 10);
  const range = (start: string) =>
    '/admin/revenue?' + new URLSearchParams({ startDate: start + 'T00:00', endDate: end + 'T00:00' });
  return (
    <>
      <Link className="week" href={days.length ? range(days[0].date) : '/admin/revenue'} prefetch={false}>
        <h3>
          近 7 天流水
          <i>
            <ArrowUpRightIcon />
          </i>
        </h3>
        <div className="money">
          <Value value={revenue?.weeklyGross} money />
          <Change value={revenue?.weeklyChange} />
        </div>
        <div className="bars">
          {days.map(({ date, gross }) => {
            const label = date + ' ¥' + formatAmountDown2(gross);
            return (
              <div key={date} title={label}>
                <mark style={{ height: Math.max(0, (100 * gross) / max) + '%' }} />
                <time dateTime={date} aria-label={label}>
                  <span>{Number(date.slice(5, 7))}/</span>
                  {Number(date.slice(8))}
                </time>
              </div>
            );
          })}
        </div>
      </Link>
      <Link href={range(today)} className="kpi k0" prefetch={false}>
        <h3>
          今日流水
          <i>
            <ArrowUpRightIcon />
          </i>
        </h3>
        <Value value={last?.gross} money />
        <Change value={revenue?.grossChange} />
        {revenue && <Sparkline id="admin-gross" values={days.map((day) => day.gross)} />}
      </Link>
      <Link href={range(today)} className="kpi k1" prefetch={false}>
        <h3>
          今日订单
          <i>
            <ArrowUpRightIcon />
          </i>
        </h3>
        <Value value={last?.orders} />
        <Change value={revenue?.ordersChange} />
        {revenue && <Sparkline id="admin-orders" values={days.map((day) => day.orders)} />}
      </Link>
    </>
  );
}

export function DashboardMetrics({ data, showRevenue }: { data: AdminDashboard; showRevenue: boolean }) {
  return (
    <section className={showRevenue ? 'metrics' : 'metrics operational'}>
      {showRevenue && <RevenueCards revenue={data.revenue} today={data.today} />}
      <Link className="kpi k2" href="/admin/running-orders" prefetch={false}>
        <h3>
          进行中
          <i>
            <ArrowUpRightIcon />
          </i>
        </h3>
        <Value value={data.running?.count} />
        <div className="symbol">
          <ClockIcon />
        </div>
      </Link>
      <Link className="kpi k3" href="/admin/support" prefetch={false}>
        <h3>
          待回复
          <i>
            <ArrowUpRightIcon />
          </i>
        </h3>
        <Value value={data.todos.support ?? undefined} />
        <div className="symbol">
          <ChatBubbleLeftEllipsisIcon />
        </div>
      </Link>
    </section>
  );
}

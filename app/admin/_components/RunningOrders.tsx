'use client';

import Link from 'next/link';
import { useEffect, useState } from 'react';
import { ChevronRightIcon } from '@heroicons/react/24/outline';
import type { AdminDashboard } from '@/lib/admin/dashboard';
import { formatAmountDown2 } from '@/lib/numberFormat';

function duration(start: number, now: number) {
  const elapsed = Math.max(0, Math.floor((now - start) / 1000));
  return [Math.floor(elapsed / 3600), Math.floor(elapsed / 60) % 60, elapsed % 60]
    .map((n) => String(n).padStart(2, '0'))
    .join(':');
}

export function RunningOrders({ running, asOf }: { running: AdminDashboard['running']; asOf: number }) {
  const [now, setNow] = useState(asOf);
  const ticking = !!running?.orders.length;
  useEffect(() => {
    if (!ticking) return;
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [ticking]);
  return (
    <section className="orders panel">
      <h2>
        <span>正在进行的订单</span> <em>{running?.count ?? '—'}</em>
        <Link href="/admin/running-orders" prefetch={false}>
          查看全部
          <ChevronRightIcon />
        </Link>
      </h2>
      <table>
        <thead>
          <tr>
            <th>订单号</th>
            <th>陪玩</th>
            <th>项目</th>
            <th>已进行</th>
            <th>订单金额</th>
            <th />
          </tr>
        </thead>
        <tbody>
          {running?.orders.map((order) => (
            <tr key={order.id}>
              <td>#{order.displayNo}</td>
              <td>
                <Link
                  href={'/admin/running-orders?orderId=' + encodeURIComponent(order.id)}
                  title={order.workerName}
                  prefetch={false}
                >
                  <span>{order.workerName}</span>
                </Link>
              </td>
              <td>{order.game || '—'}</td>
              <td>
                <u />
                {duration(order.startedAt, now)}
              </td>
              <td>¥{formatAmountDown2(order.amount)}</td>
              <td>
                <ChevronRightIcon />
              </td>
            </tr>
          ))}
          {!running?.orders.length && (
            <tr>
              <td colSpan={6}>{running ? '暂无进行中的订单。' : '—'}</td>
            </tr>
          )}
        </tbody>
      </table>
    </section>
  );
}

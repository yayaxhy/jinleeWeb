'use client';

import { useEffect, useState } from 'react';
import { ArrowPathIcon, CheckCircleIcon, ClockIcon, LinkIcon } from '@heroicons/react/24/outline';
import type { BroadcastLabels } from '@/lib/admin/guild-broadcast-labels';
import type { BroadcastCatalog, DispatchOrder } from '@/lib/guild-broadcast';
import { readDispatchOrders } from './useGuildBroadcast';

const clock = new Intl.DateTimeFormat('zh-CN', {
  timeZone: 'Europe/Rome', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false,
});

type Props = {
  labels: BroadcastLabels;
  catalog: BroadcastCatalog;
  selected?: string;
  insert: (url: string) => void;
};

export function DispatchOrderPicker({ labels, catalog, selected, insert }: Props) {
  const [orders, setOrders] = useState<DispatchOrder[] | 'failed' | null>(null);
  const [revision, refresh] = useState(0);

  // Refresh on opening the picker, on a full catalog refresh, or on a local retry.
  // An order query must never block writing a DM or alter its recipients.
  useEffect(() => {
    let cancelled = false;
    const timer = setTimeout(async () => {
      setOrders(null);
      try {
        const latest = await readDispatchOrders();
        if (!cancelled) setOrders(latest);
      } catch {
        if (!cancelled) setOrders('failed');
      }
    }, 0);
    return () => { cancelled = true; clearTimeout(timer); };
  }, [catalog, revision]);

  return (
    <section className="gb-orders" aria-label={labels.recentOrders} aria-busy={orders === null}>
      <div className="gb-row">
        <h2><ClockIcon />{labels.recentOrders}</h2>
        <button type="button" className="gb-reload" disabled={orders === null}
          onClick={() => refresh(value => value + 1)}>
          <ArrowPathIcon />{orders === 'failed' ? labels.retry : labels.refresh}
        </button>
      </div>
      {orders === 'failed' ? <p role="alert" className="gb-error">{labels.load}</p>
        : !orders?.length ? <p role="status" className="gb-empty">{orders ? labels.noOrders : labels.loading}</p>
        : (
          <div className="gb-order-list">
            {orders.map(({ url, summary, createdAt }) => (
              <button key={url} className="gb-order" type="button" aria-pressed={selected === url}
                onMouseDown={event => event.preventDefault()} onClick={() => insert(url)}>
                <time dateTime={new Date(createdAt).toISOString()}>{clock.format(createdAt)}</time>
                <span dir="auto">{summary}</span>
                <span className="gb-order-link">
                  {selected === url ? <CheckCircleIcon /> : <LinkIcon />}{labels.link}
                </span>
              </button>
            ))}
          </div>
        )}
    </section>
  );
}

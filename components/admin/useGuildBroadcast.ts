'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import type { BroadcastCatalog, BroadcastCommand, BroadcastDraft, BroadcastJob, BroadcastMode, DispatchOrder } from '@/lib/guild-broadcast';

function remember(storageKey: string, id: string | null) {
  try {
    if (id) sessionStorage.setItem(storageKey, id);
    else sessionStorage.removeItem(storageKey);
  } catch {
    // The catalog also reports the currently running job when storage is unavailable.
  }
}

function remembered(storageKey: string) {
  try { return sessionStorage.getItem(storageKey); } catch { return null; }
}

async function request(mode: BroadcastMode, command: BroadcastCommand) {
  const response = await fetch('/api/admin/guild-broadcast', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    cache: 'no-store',
    body: JSON.stringify(mode === 'dispatch' ? { ...command, mode } : command),
    signal: AbortSignal.timeout(command.action === 'preview' ? 50_000 : 20_000),
  });
  const body = await response.json();
  if (!response.ok || body?.ok !== true) throw new Error(body?.error ?? 'unavailable');
  return body;
}

function checkJob(job: BroadcastJob, mode: BroadcastMode) {
  if (!job?.id || !['preview', 'sending', 'completed'].includes(job.state) ||
    (mode === 'dispatch' ? job.mode !== 'dispatch' || !('roles' in job) : job.mode !== undefined)) {
    throw new Error('unavailable');
  }
}

async function readCatalog(mode: BroadcastMode): Promise<BroadcastCatalog> {
  const body = await request(mode, { action: 'catalog' });
  if (!Array.isArray(body.roles) || !Array.isArray(body.emojis)) throw new Error('unavailable');
  if (body.active) checkJob(body.active, mode);
  return body;
}

export async function readDispatchOrders(): Promise<DispatchOrder[]> {
  const { orders } = await request('dispatch', { action: 'orders', mode: 'dispatch' });
  if (!Array.isArray(orders) || !orders.every(order =>
    typeof order?.url === 'string' && /^https:\/\/discord\.com\/channels\/\d{17,20}\/\d{17,20}\/\d{17,20}$/.test(order.url)
    && typeof order.summary === 'string' && Number.isSafeInteger(order.createdAt)
    && Number.isFinite(new Date(order.createdAt).getTime()))) throw new Error('unavailable');
  return orders;
}

async function readJob(mode: BroadcastMode, command: Exclude<BroadcastCommand, { action: 'catalog' | 'orders' }>): Promise<BroadcastJob> {
  const { job } = await request(mode, command);
  checkJob(job, mode);
  if (command.action === 'preview' ? job.state !== 'preview' : command.id !== job.id) throw new Error('unavailable');
  return job;
}

type Issue = 'load' | 'expired' | 'changed' | 'unknown' | 'missing';

export function useGuildBroadcast(actorId: string, mode: BroadcastMode, active: boolean) {
  const storageKey = (mode === 'dispatch' ? 'admin:guild-dispatch:pending:' : 'admin:guild-broadcast:pending:') + actorId;
  const [catalog, setCatalog] = useState<BroadcastCatalog | null>(null);
  const [job, setJob] = useState<BroadcastJob | null>(null);
  const [issue, setIssue] = useState<Issue | null>(null);
  const [loading, setLoading] = useState(true);
  const pending = useRef<string | null>(null);
  const running = useRef(false);

  const showJob = useCallback((next: BroadcastJob | null) => {
    pending.current = next?.state === 'sending' ? next.id : null;
    remember(storageKey, pending.current);
    setJob(next);
    setIssue(null);
  }, [storageKey]);

  const refresh = useCallback(async () => {
    if (running.current) return;
    running.current = true;
    setLoading(true);
    try {
      const latest = await readCatalog(mode);
      setCatalog(latest);
      const id = pending.current ?? remembered(storageKey);
      // Recover by reading status only. Never repeat a confirmation after a timeout.
      showJob(id ? await readJob(mode, { action: 'status', id }) : latest.active);
    } catch (error) {
      if (error instanceof Error && error.message === 'job_not_found') setIssue('missing');
      else setIssue(pending.current || remembered(storageKey) ? 'unknown' : 'load');
    } finally {
      running.current = false;
      setLoading(false);
    }
  }, [mode, showJob, storageKey]);

  useEffect(() => {
    if (!active || catalog) return;
    const timer = setTimeout(refresh, 0);
    return () => clearTimeout(timer);
  }, [active, catalog, refresh]);

  useEffect(() => {
    if (job?.state !== 'sending' || issue || loading) return;
    let cancelled = false;
    const timer = setTimeout(async () => {
      try {
        const current = await readJob(mode, { action: 'status', id: job.id });
        if (!cancelled) showJob(current);
      } catch (error) {
        if (!cancelled) setIssue(error instanceof Error && error.message === 'job_not_found' ? 'missing' : 'unknown');
      }
    }, 2500);
    return () => { cancelled = true; clearTimeout(timer); };
  }, [job, issue, loading, mode, showJob]);

  async function submit(command: ({ action: 'preview' } & BroadcastDraft) | { action: 'send'; id: string }) {
    if (running.current) return;
    running.current = true;
    setLoading(true);
    setIssue(null);
    if (command.action === 'send') {
      pending.current = command.id;
      remember(storageKey, command.id);
    }
    try {
      const next = await readJob(mode, command);
      if (command.action === 'preview' && 'roleIds' in command) {
        // Only IDs cross the wire. Never silently accept a renamed or partial audience.
        const names = new Map(catalog?.roles.map(role => [role.id, role.name]));
        if (!('roles' in next) || !Array.isArray(next.roles) || next.roles.length !== command.roleIds.length
          || command.roleIds.some((id, i) => next.roles[i]?.id !== id || next.roles[i].name !== names.get(id))) {
          throw new Error('catalog_changed');
        }
      }
      showJob(next);
    } catch (error) {
      const code = error instanceof Error ? error.message : '';
      if (code === 'catalog_changed' || code === 'preview_expired') {
        showJob(null);
        setIssue(code === 'catalog_changed' ? 'changed' : 'expired');
      } else if (command.action === 'send') {
        setIssue('unknown');
      } else {
        setIssue('load');
      }
    } finally {
      running.current = false;
      setLoading(false);
    }
  }

  return {
    catalog, job, issue, loading, refresh,
    preview: (draft: BroadcastDraft) => submit({ action: 'preview', ...draft }),
    confirm: () => {
      if (job?.state === 'preview' && job.total && !issue) return submit({ action: 'send', id: job.id });
    },
    reset: () => showJob(null),
  };
}

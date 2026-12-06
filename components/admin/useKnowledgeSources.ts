'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import type { SourceCommand, SourceJob, SourceView, SourcesView } from '@/lib/knowledge-source-contract';

const endpoint = '/api/admin/knowledge/sources';
type Feedback = 'saved' | 'submitted' | 'invalid' | 'conflict' | 'readError' | 'writeError';
type Selection = { channelId: string; enabled: boolean; roles: string[]; token: string | null };
const empty: Selection = { channelId: '', enabled: true, roles: [], token: null };

function fromSource(id: string, sources: SourceView[]): Selection {
  const row = sources.find((item) => item.channelId === id);
  return {
    channelId: id,
    enabled: row?.enabled ?? true,
    roles: row?.trustedRoleIds ?? [],
    token: row?.token ?? null,
  };
}

async function request<T>(suffix = '', cmd?: SourceCommand): Promise<T> {
  const response = await fetch(endpoint + suffix, {
    cache: 'no-store',
    signal: AbortSignal.timeout(15_000),
    ...(cmd
      ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(cmd) }
      : {}),
  });
  if (!response.ok) throw new Error(String(response.status));
  return response.json();
}

export function useKnowledgeSources(onCardsReady: () => void) {
  const [data, setData] = useState<SourcesView | null>(null);
  const [history, setHistory] = useState(['']);
  const [form, setForm] = useState<Selection>(empty);
  const [job, setJob] = useState<(SourceJob & { analysis: boolean }) | null>(null);
  const [busy, setBusy] = useState(true);
  const [feedback, setFeedback] = useState<Feedback | null>(null);
  const lock = useRef(false);
  const currentAfter = useRef('');
  const loadSeq = useRef(0);
  const mounted = useRef(false);
  const refresh = useCallback(async (after: string) => {
    const seq = ++loadSeq.current;
    const page = await request<SourcesView>(after ? '?after=' + encodeURIComponent(after) : '');
    if (mounted.current && seq === loadSeq.current) {
      setData(page);
      currentAfter.current = after;
    }
    return page;
  }, []);
  useEffect(() => {
    let disposed = false;
    mounted.current = true;
    refresh('')
      .then((page) => {
        if (!disposed && page.latestAnalysis?.status === 'RUNNING')
          setJob({ ...page.latestAnalysis, analysis: true });
      })
      .catch(() => {
        if (!disposed) setFeedback('readError');
      })
      .finally(() => {
        if (!disposed) setBusy(false);
      });
    return () => {
      disposed = true;
      mounted.current = false;
    };
  }, [refresh]);

  useEffect(() => {
    if (!job || job.status !== 'RUNNING') return;
    let disposed = false;
    let timer: ReturnType<typeof setTimeout>;
    async function poll(tracked: SourceJob & { analysis: boolean }) {
      try {
        const status = await request<SourceJob>('?job=' + encodeURIComponent(tracked.id));
        if (disposed) return;
        if (status.status === 'RUNNING') {
          timer = setTimeout(() => void poll(tracked), 2000);
          return;
        }
        setJob({ ...status, analysis: tracked.analysis });
        if (tracked.analysis && status.status === 'SUCCEEDED') onCardsReady();
        await refresh(currentAfter.current);
      } catch {
        if (!disposed) {
          setFeedback('readError');
          timer = setTimeout(() => void poll(tracked), 6000);
        }
      }
    }
    timer = setTimeout(() => void poll(job), 1000);
    return () => {
      disposed = true;
      clearTimeout(timer);
    };
  }, [job, onCardsReady, refresh]);

  async function run(work: () => Promise<void>, reading = false) {
    if (lock.current) return;
    lock.current = true;
    setBusy(true);
    setFeedback(null);
    try {
      await work();
    } catch (error) {
      const code = error instanceof Error ? error.message : '';
      setFeedback(
        code === '409' ? 'conflict' : code === '400' ? 'invalid' : reading ? 'readError' : 'writeError',
      );
    } finally {
      lock.current = false;
      setBusy(false);
    }
  }
  function reread(resetForm = false) {
    return run(async () => {
      const latest = await refresh(currentAfter.current);
      if (resetForm) setForm(fromSource(form.channelId, latest.sources));
      if (latest.latestAnalysis?.status === 'RUNNING' && job?.status !== 'RUNNING')
        setJob({ ...latest.latestAnalysis, analysis: true });
    }, true);
  }
  function navigate(stack: string[]) {
    return run(async () => {
      await refresh(stack[stack.length - 1]);
      setHistory(stack);
    }, true);
  }
  async function save() {
    if (!form.channelId || ((!form.token || form.enabled) && !form.roles.length)) {
      setFeedback('invalid');
      return;
    }
    return run(async () => {
      const { source } = await request<{ source: SourceView }>('', {
        action: 'configure',
        channelId: form.channelId,
        enabled: form.enabled,
        trustedRoleIds: form.roles,
        token: form.token,
      });
      loadSeq.current++;
      setForm(fromSource(source.channelId, [source]));
      setData(
        (prev) =>
          prev && { ...prev, sources: [...prev.sources.filter((row) => row.id !== source.id), source] },
      );
      setFeedback('saved');
    });
  }
  function start(command: Extract<SourceCommand, { action: 'analyze' | 'sync' }>) {
    return run(async () => {
      const result = await request<{ job: SourceJob }>('', command);
      setJob({ ...result.job, analysis: command.action === 'analyze' });
      setFeedback('submitted');
      if (command.action === 'analyze' && result.job.status === 'SUCCEEDED') onCardsReady();
    });
  }
  return {
    data,
    form,
    setForm,
    busy,
    feedback,
    job,
    history,
    reread,
    navigate,
    save,
    start,
    select: (id: string) => {
      setFeedback(null);
      setForm(fromSource(id, data?.sources ?? []));
    },
  };
}

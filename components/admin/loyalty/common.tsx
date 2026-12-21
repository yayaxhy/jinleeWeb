'use client';
import { useCallback, useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { messages as m, newRequestId, type OwnerInfo, type Result } from '@/lib/loyalty-console';
type Body = Record<string, unknown>;
const api = '/api/admin/loyalty';

export async function request<T>(body: Body, write = false): Promise<T> {
  const fallback = write ? m.unknown : m.error;
  let response: Response;
  let data;
  try {
    response = await fetch(api, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      cache: 'no-store',
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(25000),
    });
    data = await response.json();
  } catch {
    throw new Error(fallback);
  }
  if (!response.ok || data?.error) throw new Error(typeof data?.error === 'string' ? data.error : fallback);
  if (data === null || (write && typeof data.ok !== 'boolean')) throw new Error(fallback);
  return data as T;
}

export function useRead<T>() {
  const sequence = useRef(0);
  const [state, setState] = useState<{ data?: T; error?: string; loading?: boolean }>({});
  const reset = useCallback(() => {
    sequence.current++;
    setState({});
  }, []);
  const read = useCallback(async (body: Body) => {
    const id = ++sequence.current;
    setState({ loading: true });
    try {
      const data = await request<T>(body);
      if (id === sequence.current) {
        setState({ data });
        return data;
      }
    } catch (error) {
      if (id === sequence.current) setState({ error: error instanceof Error ? error.message : m.error });
    }
  }, []);
  useEffect(
    () => () => {
      sequence.current++;
    },
    [],
  );
  return { ...state, read, reset };
}
export function Feedback({ state }: { state: { loading?: boolean; error?: string } }) {
  return state.error ? (
    <p className="lo-error" role="alert">
      {state.error}
    </p>
  ) : state.loading ? (
    <p role="status">{m.loading}</p>
  ) : null;
}

export function useWrite(key: string, onSuccess: () => void) {
  const storage = 'dlm.loyalty.pending.' + key;
  const [pending, setPending] = useState('');
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<Result | null>(null);
  const lock = useRef(false);
  const success = useRef(onSuccess);
  const recovered = useRef<(() => void) | undefined>(undefined);
  useEffect(() => {
    success.current = onSuccess;
  });
  useEffect(() => {
    try {
      setPending(sessionStorage.getItem(storage) ?? '');
    } catch {}
  }, [storage]);
  const remember = useCallback(
    (id: string) => {
      setPending(id);
      try {
        if (id) sessionStorage.setItem(storage, id);
        else sessionStorage.removeItem(storage);
      } catch {}
    },
    [storage],
  );
  const finish = useCallback(
    (response: Result) => {
      setResult(response);
      if (response.message === m.unknown) return;
      remember('');
      if (response.ok) {
        recovered.current?.();
        success.current();
      }
      recovered.current = undefined;
    },
    [remember],
  );
  const check = useCallback(async () => {
    if (!pending || lock.current) return;
    lock.current = true;
    setBusy(true);
    try {
      finish(await request<Result>({ query: 'result', id: pending }));
    } catch {
      setResult({ id: pending, ok: false, message: m.unknown });
    } finally {
      setBusy(false);
      lock.current = false;
    }
  }, [finish, pending]);
  const send = useCallback(
    async (body: Body, onApplied?: () => void) => {
      if (pending || lock.current) return;
      const id = newRequestId();
      recovered.current = onApplied;
      lock.current = true;
      remember(id);
      setBusy(true);
      setResult(null);
      try {
        const response = await request<Result>({ ...body, id }, true);
        finish(response);
        return response;
      } catch (error) {
        finish({ id, ok: false, message: error instanceof Error ? error.message : m.unknown });
      } finally {
        lock.current = false;
        setBusy(false);
      }
    },
    [pending, remember, finish],
  );
  return { pending, busy, blocked: busy || !!pending, result, send, check, clear: () => setResult(null) };
}
export type Writer = ReturnType<typeof useWrite>;
export function Receipt({ writer, view }: { writer: Writer; view?: (id: string) => void }) {
  const { result, busy, pending } = writer;
  const notice = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (busy || !notice.current) return;
    const inDialog = !!notice.current.closest('dialog[open]');
    if (inDialog || !document.querySelector('dialog[open]')) notice.current.scrollIntoView({ block: 'nearest' });
  }, [busy, result, pending]);
  if (!busy && !result && !pending) return null;
  return (
    <div ref={notice} className={'lo-receipt ' + (result?.ok ? 'lo-success' : '')} role="status">
      <div>
        {busy ? (
          '正在提交…'
        ) : pending ? (
          m.unknown
        ) : (
          <>
            {result?.duplicate && result.ok && <p>{m.repeat}</p>}
            {result?.message}
          </>
        )}
      </div>
      {pending && !busy && (
        <button type="button" onClick={writer.check}>
          查询结果
        </button>
      )}
      {!busy && result?.ok && view && (
        <button type="button" onClick={() => view(result.id)}>
          查看记录
        </button>
      )}
      {!busy && !pending && (
        <button type="button" onClick={writer.clear}>
          关闭
        </button>
      )}
    </div>
  );
}
export function Dialog({
  title,
  close,
  children,
  disabled = false,
}: {
  title: string;
  close: () => void;
  children: ReactNode;
  disabled?: boolean;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const id = useId();
  useEffect(() => {
    const node = ref.current;
    node?.showModal();
    return () => node?.close();
  }, []);
  return (
    <dialog
      className="lo-dialog loyalty-ui"
      ref={ref}
      aria-labelledby={id}
      onCancel={(e) => {
        e.preventDefault();
        if (!disabled) close();
      }}
    >
      <header className="lo-row lo-between">
        <h2 id={id}>{title}</h2>
        <button type="button" disabled={disabled} onClick={close}>
          关闭
        </button>
      </header>
      <div className="lo-stack">{children}</div>
    </dialog>
  );
}
export function Reason({ value, set }: { value: string; set: (value: string) => void }) {
  return (
    <label>
      操作原因
      <textarea
        rows={3}
        placeholder="请填写原因，仅后台可见。"
        value={value}
        onChange={(e) => set(e.target.value)}
      />
    </label>
  );
}
export function Pager({ page, more, go }: { page: number; more: boolean; go: (page: number) => void }) {
  if (!more && page === 1) return null;
  return (
    <div className="lo-row lo-pager">
      {page > 1 && (
        <button type="button" onClick={() => go(page - 1)}>
          上一页
        </button>
      )}
      <span>第 {page} 页</span>
      {more && (
        <button type="button" onClick={() => go(page + 1)}>
          下一页
        </button>
      )}
    </div>
  );
}
export function Stats({ items }: { items: [string, ReactNode][] }) {
  return (
    <dl className="lo-stats">
      {items.map(([label, value]) => (
        <div key={label}>
          <dt>{label}</dt>
          <dd>{value ?? '—'}</dd>
        </div>
      ))}
    </dl>
  );
}
export function OwnerSummary({ owner }: { owner: OwnerInfo }) {
  return (
    <div className="lo-stack">
      {owner.merged && <p>原账户已合并，请在当前主账户重新核对。</p>}
      <Stats
        items={[
          [owner.merged ? '当前主账户' : 'DLM ID', owner.dlmId],
          ['服务器昵称', owner.displayName],
          ['Discord ID', owner.discordUserId ?? '未绑定 Discord'],
          ['当前积分', owner.points + ' 分'],
        ]}
      />
    </div>
  );
}
export function OwnerSearch({
  owner,
  setOwner,
}: {
  owner: OwnerInfo | null;
  setOwner: (value: OwnerInfo | null) => void;
}) {
  const [term, setTerm] = useState(owner?.dlmId ?? '');
  const [type, setType] = useState('');
  const lookup = useRead<OwnerInfo>();
  const find = async () => {
    setOwner(null);
    const current = await lookup.read({ query: 'owner', term, type });
    if (current) setOwner(current);
  };
  const clear = () => {
    lookup.reset();
    setType('');
    setTerm('');
    setOwner(null);
  };
  return (
    <section className="lo-panel lo-stack">
      <h3>查找老板</h3>
      <form
        className="lo-row lo-fields"
        onSubmit={(e) => {
          e.preventDefault();
          void find();
        }}
      >
        <input
          className="lo-grow"
          aria-label="查找老板"
          placeholder="请输入 DLM ID 或 Discord ID"
          spellCheck={false}
          value={term}
          onChange={(e) => {
            lookup.reset();
            setTerm(e.target.value);
            setOwner(null);
          }}
        />
        {(type || lookup.error === m.multiple) && (
          <select aria-label="查找老板" value={type} onChange={(e) => setType(e.target.value)}>
            <option value="">全部</option>
            <option value="DLM">DLM ID</option>
            <option value="DISCORD">Discord ID</option>
          </select>
        )}
        <button className="lo-primary" disabled={lookup.loading}>
          查询
        </button>
        {(term || owner) && (
          <button type="button" onClick={clear}>
            清除筛选
          </button>
        )}
      </form>
      <Feedback state={lookup} />
      {owner && <OwnerSummary owner={owner} />}
    </section>
  );
}
export function DateRange({
  from,
  to,
  set,
}: {
  from: string;
  to: string;
  set: (from: string, to: string) => void;
}) {
  return (
    <>
      <label>
        开始日期
        <input type="date" value={from} onChange={(e) => set(e.target.value, to)} />
      </label>
      <label>
        结束日期
        <input type="date" value={to} onChange={(e) => set(from, e.target.value)} />
      </label>
    </>
  );
}
export function Flag({ children }: { children: ReactNode }) {
  return (
    <span className="lo-status" data-status={typeof children === 'string' ? children : undefined}>
      {children}
    </span>
  );
}

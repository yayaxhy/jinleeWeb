'use client';
import { useEffect, useState } from 'react';
import { messages as m, newRequestId, type OwnerInfo, type Result } from '@/lib/loyalty-console';
import { Dialog, Reason, request } from './common';
import '@/app/admin/loyalty/loyalty.css';

const storage = 'dlm.loyalty.pending.gift';
type Choice = { question: string; resolve: (s: string | null) => void };
export function useGiftOwnership(enabled: boolean) {
  const [choice, setChoice] = useState<Choice | null>(null);
  const [reason, setReason] = useState('');
  const [pending, setPending] = useState('');
  const [status, setStatus] = useState('');
  useEffect(() => {
    if (enabled) {
      try {
        setPending(sessionStorage.getItem(storage) ?? '');
      } catch {}
    }
  }, [enabled]);
  const close = (reason: string | null) => {
    choice?.resolve(reason);
    setChoice(null);
  };
  const check = async () => {
    try {
      const record = await request<Result>({ query: 'result', id: pending });
      if (record.message === m.unknown) return;
      try {
        sessionStorage.removeItem(storage);
      } catch {}
      setPending('');
      setStatus(record.message);
      if (record.ok) window.location.reload();
    } catch {
      setStatus(m.unknown);
    }
  };
  async function submit(
    endpoint: string,
    method: 'POST' | 'PATCH' | 'DELETE',
    form: FormData,
    original: string,
    oldName: string,
  ) {
    const raw = String(form.get('ownerId') ?? '').trim();
    const change =
      enabled &&
      (method === 'DELETE' ? !!original : form.has('ownerId') || (original && form.get('category') !== '老板'));
    let id = '';
    if (change) {
      if (pending) throw new Error(m.unknown);
      const owner =
        raw && form.get('category') === '老板'
          ? await request<OwnerInfo>({ query: 'giftOwner', term: raw })
          : null;
      const target = owner?.dlmId ?? '';
      if (target !== original) {
        const label = (name: string, dlmId: string) =>
          dlmId ? (name && name !== dlmId ? `${name}（DLM ID ${dlmId}）` : `DLM ID ${dlmId}`) : '未绑定';
        const question = `确认把${form.get('giftName')}的归属从${label(oldName, original)}改为${label(owner?.displayName ?? '', target)}吗？只影响之后付款的打赏。`;
        setReason('');
        const answer = await new Promise<string | null>((resolve) => setChoice({ question, resolve }));
        if (!answer) return null;
        id = newRequestId();
        form.set('requestId', id);
        form.set('reason', answer);
        form.set('targetOwner', target);
        form.set('expectedOwner', original);
        try {
          sessionStorage.setItem(storage, id);
        } catch {}
      }
    }
    try {
      const response = await fetch(endpoint, {
        method,
        ...(method === 'DELETE'
          ? { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(Object.fromEntries(form)) }
          : { body: form }),
        signal: AbortSignal.timeout(25000),
      });
      if (id) {
        const data = await response.clone().json();
        if (data.error === m.unknown || (!data.error && !data.ok)) throw new Error(m.unknown);
        try {
          sessionStorage.removeItem(storage);
        } catch {}
        if (data.duplicate) {
          setStatus(m.repeat);
          window.location.reload();
          return null;
        }
      }
      return response;
    } catch (error) {
      if (!id) throw error;
      setPending(id);
      throw new Error(m.unknown);
    }
  }
  const valid = reason.trim() && Array.from(reason.trim()).length <= 200;
  const dialog = enabled && (
    <div className="loyalty-ui">
      {choice && (
        <Dialog title="更改归属" close={() => close(null)}>
          <p>{choice.question}</p>
          <Reason value={reason} set={setReason} />
          {reason && !valid && <p role="alert">{m.reason}</p>}
          <div className="lo-row">
            <button type="button" onClick={() => close(null)}>
              取消
            </button>
            <button type="button" disabled={!valid} className="lo-primary" onClick={() => close(reason.trim())}>
              确认更改
            </button>
          </div>
        </Dialog>
      )}
      {pending ? (
        <div className="lo-receipt" role="status">
          {m.unknown}
          <button type="button" onClick={check}>
            查询结果
          </button>
        </div>
      ) : (
        status && <p role="status">{status}</p>
      )}
    </div>
  );
  return { dialog, submit };
}

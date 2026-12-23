'use client';

import { useId, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type { RedemptionQuote } from '@/lib/point-redemption';
import { messages } from '@/lib/loyalty-console';
import { redemptionCopy } from '@/lib/redemption-display';
import { SuperRedemptionLabel } from './SuperRedemption';

type Entry = { transactionId: string; special: boolean };
const number = (raw: string) => raw.replace(/^-?\d+/, integer => integer.replace(/\B(?=(\d{3})+$)/g, ','));
function yuan(value: string) {
  const [whole, fraction = ''] = value.split('.');
  return '¥' + whole + '.' + fraction.padEnd(2, '0');
}
const berlin = new Intl.DateTimeFormat('sv-SE', {
  timeZone: 'Europe/Berlin', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit',
});
function Label({ special }: { special: boolean }) {
  return special ? <SuperRedemptionLabel /> : <>积分抵扣</>;
}
export function RedemptionButton({ entry }: { entry: Entry }) {
  const id = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  const [container, setContainer] = useState<HTMLElement | null>(null);
  // Both wallets use the same native modal. Mount it only on demand and
  // outside the receipt table and club skin so the controls stay legible.
  useLayoutEffect(() => {
    if (container && !dialog.current?.open) dialog.current?.showModal();
  }, [container]);
  const [quote, setQuote] = useState<RedemptionQuote>();
  const [index, setIndex] = useState(0);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const [success, setSuccess] = useState('');
  const choice = quote?.choices[index];

  async function submit(confirm: boolean) {
    if (busy || (confirm && (!choice || !quote))) return;
    if (!confirm) {
      setNotice('');
      setQuote(undefined);
      setIndex(0);
      setContainer(document.body);
    }
    setBusy(true);
    try {
      const request = async (action: 'confirm' | 'quote') => {
        const res = await fetch('/api/profile/redemption', {
          method: 'POST', headers: { 'Content-Type': 'application/json' }, cache: 'no-store',
          body: JSON.stringify({ transactionId: entry.transactionId, action,
            ...(action === 'confirm' ? { index, version: quote?.version } : {}) }),
        });
        return await res.json() as { quote?: RedemptionQuote; error?: string; code?: string; success?: string };
      };
      const response = await request(confirm ? 'confirm' : 'quote');
      if (response.success) {
        setSuccess(response.success);
        setQuote(undefined);
        setNotice('');
      } else if (response.code === 'changed' && confirm) {
        // A fresh quote still needs a new confirmation, never an automatic retry.
        const refreshed = await request('quote');
        const sameTier = refreshed.quote?.choices.findIndex(option => option.points === choice?.points);
        setIndex(sameTier != null && sameTier >= 0 ? sameTier : 0);
        setQuote(refreshed.quote);
        setNotice(refreshed.error ?? redemptionCopy.changed);
      } else {
        setQuote(response.quote);
        setNotice(response.error ?? '');
      }
    } catch {
      setQuote(undefined);
      setNotice(confirm ? messages.unknown : messages.loadFailed);
    } finally {
      setBusy(false);
      dialog.current?.scrollTo(0, 0);
    }
  }

  return (
    <div className="mt-1 text-sm font-normal">
      <button type="button" disabled={busy || !!success} onClick={() => void submit(false)}
        className="inline-flex min-h-9 cursor-pointer items-center rounded-xl border! border-solid! border-amber-300! bg-amber-50! px-2.5! py-1.5! text-xs! font-semibold! whitespace-nowrap text-amber-950! hover:bg-amber-100! disabled:opacity-60">
        <Label special={entry.special} />
      </button>
      {container && createPortal(<dialog ref={dialog} aria-labelledby={id} aria-busy={busy}
        onClose={() => { setContainer(null); if (success) window.location.reload(); }}
        onCancel={e => { if (busy) e.preventDefault(); }}
        className="fixed inset-0 m-auto max-h-[92dvh] w-[min(29rem,94vw)] max-w-none overflow-y-auto overscroll-contain rounded-3xl border border-amber-100 bg-[#fffdfa] p-0 text-left text-sm leading-6 whitespace-normal text-stone-800 shadow-2xl backdrop:bg-stone-950/45">
        <header className="flex items-center justify-between gap-2 border-b border-amber-100 bg-amber-50 px-5 py-4">
          <div>
            <h2 id={id} className="text-lg font-bold text-amber-950"><Label special={quote?.special ?? entry.special} /></h2>
            {quote?.special && quote.uplift !== '0' && <p className="text-sm text-amber-800">活动期间，积分最高增值{quote.uplift}%</p>}
          </div>
          <button type="button" aria-label="取消" disabled={busy} onClick={() => dialog.current?.close()}
            className="size-9 cursor-pointer rounded-full bg-white text-xl text-stone-600">×</button>
        </header>
        <div className="space-y-3 px-4 py-3 tabular-nums sm:space-y-4 sm:px-5 sm:py-4">
          {notice && <p role="alert" className="rounded-lg bg-rose-50 p-3 text-rose-800">{notice}</p>}
          {success && <p role="status" className="py-4 font-medium text-emerald-800">{success}</p>}
          {busy && !quote && <p role="status">{messages.loading}</p>}
          {quote && <>
            <dl className="grid grid-cols-[auto_minmax(0,1fr)] items-center gap-x-2 gap-y-1 [overflow-wrap:anywhere] sm:gap-y-1.5 [&_dd]:text-right [&_dd]:font-semibold [&_dt]:text-stone-600">
              <dt>{quote.kind === 'gift' ? '打赏金额' : '订单金额'}</dt><dd>{yuan(quote.gross)}</dd>
              <dt>当前积分</dt><dd>{number(quote.balance)}</dd>
              <dt>本单可用积分</dt><dd>{number(quote.usable)}</dd>
              <dt>抵扣截止时间</dt><dd>{berlin.format(new Date(quote.expiresAt))}</dd>
            </dl>
            {!choice ? <p role="status" className="text-amber-900">当前可用积分不足，请重新选择抵扣金额。</p> :
              <>
                <fieldset disabled={busy}>
                  <legend className="mb-2 font-semibold">选择抵扣积分</legend>
                  <div className="grid max-h-[29dvh] grid-cols-2 gap-2 overflow-auto py-0.5">
                    {quote.choices.map((option, i) => (
                      <label key={option.points}
                        className={`flex cursor-pointer items-center gap-2 rounded-xl border p-2 sm:p-3 ${i === index ? 'border-amber-500 bg-amber-50' : 'border-stone-200 bg-white'}`}>
                        <input type="radio" className="shrink-0 accent-amber-700" name={id} checked={index === i} onChange={() => setIndex(i)} />
                        <span className="min-w-0 text-sm leading-5 break-words">
                          {option.maximum && <span className="block text-xs text-amber-800">最高抵扣</span>}
                          <span className="block font-semibold">{number(option.points)}积分</span>
                          <span className="block text-stone-600">抵扣¥{option.amount}</span>
                        </span>
                      </label>
                    ))}
                  </div>
                </fieldset>
                <dl aria-live="polite" className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-2 gap-y-1 rounded-2xl bg-stone-100 px-3 py-3 [overflow-wrap:anywhere] sm:px-4 [&_dd]:text-right [&_dd]:font-semibold">
                  <dt>抵扣金额</dt><dd className="text-emerald-800">{yuan(choice.amount)}</dd>
                  <dt>抵扣后实付</dt><dd>{yuan(choice.paid)}</dd>
                  <dt>本次使用积分</dt><dd>−{number(choice.points)}</dd>
                  <dt>本单奖励积分调整</dt><dd>{number(choice.adjustment).replace('-', '−')}</dd>
                  <dt>剩余积分</dt><dd>{number(choice.after)}</dd>
                </dl>
                <div className="space-y-1 text-xs leading-5 text-pretty text-stone-600">
                  <p>使用积分抵扣后，本单仅按实际支付金额获得基础积分，不影响当天活动累计及VIP升级进度。</p>
                  <p>每笔交易只能抵扣一次，确认后无法撤回，且不能再使用优惠券。</p>
                </div>
              </>}
          </>}
        </div>
        {!success && <footer className="sticky bottom-0 flex justify-end gap-3 border-t border-stone-100 bg-white px-5 py-3">
          <button type="button" disabled={busy} onClick={() => dialog.current?.close()} className="min-h-11 cursor-pointer rounded-xl border border-stone-200 px-5">取消</button>
          {choice && <button type="button" disabled={busy} onClick={() => void submit(true)}
            className="min-h-11 cursor-pointer rounded-xl bg-amber-400 px-6 font-semibold text-amber-950 hover:bg-amber-300 disabled:opacity-50">确认抵扣</button>}
        </footer>}
      </dialog>, container)}
    </div>
  );
}

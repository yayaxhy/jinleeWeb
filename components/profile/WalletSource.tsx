'use client';

import { useId, useState, type ReactNode } from 'react';
import type { WalletDetail } from '@/lib/wallet-history';
import { RedemptionButton } from './RedemptionButton';
import { SourceDetail } from './SourceDetail';

type SourceProps = { label: ReactNode; detail?: WalletDetail | null };

function SourceToggle({ label, id, open, toggle }: {
  label: ReactNode; id: string; open: boolean; toggle: () => void;
}) {
  return (
    <button type="button" aria-expanded={open} aria-controls={id} onClick={toggle}
      className="-my-1 min-h-8 cursor-pointer whitespace-nowrap text-left font-medium text-[#855a00]! underline! underline-offset-4 hover:text-[#614300]! focus-visible:outline-2 focus-visible:outline-offset-2">
      {label}
    </button>
  );
}

export function WalletSourceRow({ date, label, detail, children }: SourceProps & {
  date: ReactNode; children: ReactNode;
}) {
  const id = useId();
  const [open, setOpen] = useState(false);
  return (
    <>
      <tr className="border-b border-black/5 last:border-0">
        <td className="py-4 pr-4 font-mono">{date}</td>
        <td className="whitespace-nowrap py-4 pr-4">
          {detail ? <SourceToggle label={label} id={id} open={open} toggle={() => setOpen(v => !v)} /> : label}
          {detail?.redemption && <RedemptionButton entry={detail.redemption} />}
        </td>
        {children}
      </tr>
      {detail && <tr id={id} hidden={!open}>
        <td colSpan={6} className="border-b border-black/5 bg-[#fff8e8] px-3 py-3 text-sm text-[#6a4e1a]">
          <div className="sticky left-1 max-w-[min(40rem,68vw)] [overflow-wrap:anywhere]"><SourceDetail detail={detail} /></div>
        </td>
      </tr>}
    </>
  );
}

export function WalletSourceLabel({ label, detail }: SourceProps) {
  const id = useId();
  const [open, setOpen] = useState(false);
  if (!detail) return <strong>{label}</strong>;
  return (
    <>
      <strong><SourceToggle label={label} id={id} open={open} toggle={() => setOpen(v => !v)} /></strong>
      {detail.redemption && <RedemptionButton entry={detail.redemption} />}
      <div id={id} hidden={!open} className="mt-2 text-sm leading-6 [overflow-wrap:anywhere]">
        <SourceDetail detail={detail} />
      </div>
    </>
  );
}

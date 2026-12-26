'use client';

import { useState, type ReactNode } from 'react';

export function EntryRow({ id, children, details }: {
  id: string;
  children: ReactNode;
  details: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  return (
    <tbody className="pl-entry" data-open={open}>
      <tr className="pl-overview">
        {children}
        <td className="pl-toggle">
          <button
            type="button"
            aria-expanded={open}
            aria-controls={id}
            onClick={() => setOpen(!open)}
          >
            {open ? '收起' : '查看来源'}
            <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true">
              <path d="m3.5 6 4.5 4.5L12.5 6" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
          </button>
        </td>
      </tr>
      <tr id={id} className="pl-details" hidden={!open}>
        <td colSpan={7}>{details}</td>
      </tr>
    </tbody>
  );
}

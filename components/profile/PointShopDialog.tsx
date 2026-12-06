'use client';

import { useEffect, useRef, type ReactNode } from 'react';

export function PointShopDialog({ children, onClose, labelledBy, className = '', dismissible = true }: {
  children: ReactNode;
  onClose: () => void;
  labelledBy: string;
  className?: string;
  dismissible?: boolean;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const node = dialog.current;
    const previousFocus = document.activeElement;
    const previousOverflow = document.body.style.overflow;
    node?.showModal();
    document.body.style.overflow = 'hidden';
    return () => {
      node?.close();
      document.body.style.overflow = previousOverflow;
      if (previousFocus instanceof HTMLElement && previousFocus.isConnected && !previousFocus.matches(':disabled')) previousFocus.focus();
      if (document.activeElement === document.body) {
        const remaining = Array.from(document.querySelectorAll<HTMLDialogElement>('dialog[open]')).at(-1);
        remaining?.querySelector<HTMLElement>('button:not(:disabled), a[href], input:not(:disabled), select:not(:disabled), textarea:not(:disabled), [tabindex="0"]')?.focus();
      }
    };
  }, []);
  return <dialog ref={dialog} aria-labelledby={labelledBy}
    className={`m-auto max-h-[90dvh] w-[calc(100%_-_2rem)] max-w-lg overflow-y-auto rounded-3xl border border-black/10 bg-white p-0 text-[#171717] shadow-2xl backdrop:bg-black/40 ${className}`}
    onCancel={(event) => { event.preventDefault(); if (dismissible) onClose(); }}
    onClick={(event) => {
      if (event.target !== event.currentTarget || !dismissible) return;
      const bounds = event.currentTarget.getBoundingClientRect();
      if (event.clientX < bounds.left || event.clientX > bounds.right || event.clientY < bounds.top || event.clientY > bounds.bottom) onClose();
    }}>
    {children}
  </dialog>;
}

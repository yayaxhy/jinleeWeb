'use client';

import Link from 'next/link';
import { useSyncExternalStore, useState } from 'react';
import { AdjustmentsHorizontalIcon, Squares2X2Icon } from '@heroicons/react/24/outline';
import { useAdminEntries } from './AdminFrame';

const defaults = [
  '/admin/running-orders',
  '/admin/transactions',
  '/admin/support',
  '/admin/peiwan#edit',
  '/admin/peiwan/new',
  '/admin/revenue',
];

function watchStorage(refresh: () => void) {
  window.addEventListener('storage', refresh);
  return () => window.removeEventListener('storage', refresh);
}

function storedLinks(key: string) {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function readLinks(raw: string | null): string[] {
  if (raw) {
    try {
      const saved: unknown = JSON.parse(raw);
      if (Array.isArray(saved) && saved.every((item) => typeof item === 'string')) return [...new Set(saved)];
    } catch {
      /* Use the approved defaults for malformed preferences. */
    }
  }
  return defaults;
}

export function QuickLinks({ userId }: { userId: string }) {
  const entries = useAdminEntries();
  const [editing, setEditing] = useState(false);
  const key = 'admin-quick-links:' + userId;
  const [override, setOverride] = useState<string[] | null>(null);
  const saved = useSyncExternalStore(
    watchStorage,
    () => storedLinks(key),
    () => null,
  );
  const selection = override ?? readLinks(saved);
  const available = selection.filter((href) => entries.some((item) => item.href === href));
  const selected = available.length
    ? available
    : defaults.filter((href) => entries.some((item) => item.href === href));
  function toggle(href: string) {
    const next = selected.includes(href) ? selected.filter((item) => item !== href) : [...selected, href];
    setOverride(next);
    try {
      localStorage.setItem(key, JSON.stringify(next));
    } catch {
      /* Retain the in-memory choice. */
    }
  }
  return (
    <section className="launch panel">
      <h2>
        <span>常用功能</span>
        <button
          type="button"
          aria-label="常用功能"
          aria-expanded={editing}
          onClick={() => setEditing((value) => !value)}
        >
          <AdjustmentsHorizontalIcon />
        </button>
      </h2>
      {editing && (
        <div className="choices">
          {entries.map(({ label, href }) => (
            <label key={href}>
              <input
                type="checkbox"
                checked={selected.includes(href)}
                disabled={selected.length === 1 && selected.includes(href)}
                onChange={() => toggle(href)}
              />
              {label}
            </label>
          ))}
        </div>
      )}
      <div className="quick">
        {selected.map((href) => {
          const entry = entries.find((item) => item.href === href)!;
          return (
            <Link key={href} href={href} title={entry.description} prefetch={false}>
              <ShortcutIcon index={defaults.indexOf(href)} />
              {entry.label}
            </Link>
          );
        })}
      </div>
    </section>
  );
}

const artwork = [
  <g key="time">
    <circle cx="23" cy="24" r="19" />
    <path fill="none" d="M23 12V24L31 28" />
  </g>,
  <g key="search">
    <path d="M6 9Q6 5 10 5H31Q35 5 35 9V36Q35 40 31 40H10Q6 40 6 36Z" />
    <path fill="none" d="M14 14H27M14 21H21" />
    <circle cx="31" cy="30" r="8.8" className="lens" />
    <path fill="none" d="M37.5 36.5L43 42" />
  </g>,
  <g key="messages">
    <path d="M3 22C3 11 12 5 23 5C35 5 43 12 43 22C43 32 33 39 23 39L19 38L8 42L10 35Q3 30 3 22Z" />
    <path d="M14 21.5h.01M23 21.5h.01M32 21.5h.01" strokeWidth="4.8" fill="none" />
  </g>,
  <g key="edit">
    <circle cx="20" cy="13.5" r="10" />
    <path d="M2 36C2 20 38 20 38 36Q38 40 34 40H6Q2 40 2 36Z" />
    <path d="M39 21L45 27L31 41L23 43L25 35Z" className="pen" />
  </g>,
  <g key="add">
    <circle cx="18" cy="14" r="10" />
    <path d="M1 36C1 20 35 20 35 36Q35 40 31 40H5Q1 40 1 36Z" />
    <path d="M38 8V21M31.5 14.5H44.5" className="plus" fill="none" />
  </g>,
  <g key="revenue">
    <rect x="4" y="25" width="10" height="16" rx="3.5" />
    <rect x="18" y="15" width="10" height="26" rx="3.5" />
    <rect x="32" y="5" width="10" height="36" rx="3.5" />
  </g>,
];
function ShortcutIcon({ index }: { index: number }) {
  if (index < 0) return <Squares2X2Icon className="extra" />;
  const id = 'admin-shortcut-' + index;
  return (
    <svg viewBox="0 0 46 46" fill={`url(#${id})`} aria-hidden="true">
      <defs>
        <linearGradient id={id} x1=".2" x2=".75" y1="0" y2="1">
          <stop stopColor="var(--icon-top)" />
          <stop offset="1" stopColor="var(--icon-bottom)" />
        </linearGradient>
      </defs>
      {artwork[index]}
    </svg>
  );
}

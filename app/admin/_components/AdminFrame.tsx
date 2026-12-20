'use client';

import Link from 'next/link';
import Image from 'next/image';
import { usePathname } from 'next/navigation';
import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import {
  Bars2Icon,
  BellIcon,
  ChartPieIcon,
  ChevronRightIcon,
  ClipboardDocumentListIcon,
  Cog6ToothIcon,
  ArrowLeftStartOnRectangleIcon,
  MagnifyingGlassIcon,
  Squares2X2Icon,
  UsersIcon,
  WalletIcon,
} from '@heroicons/react/24/outline';
import { useSiteCopy } from '@/components/SiteCopyProvider';
import type { MenuEntry, MenuGroup } from '@/lib/admin/navigation';
import { AdminThemeSwitch, type AdminTheme } from './AdminTheme';

const groupIcons = {
  orders: ClipboardDocumentListIcon,
  finance: WalletIcon,
  peiwan: UsersIcon,
  operations: ChartPieIcon,
  settings: Cog6ToothIcon,
};
const MenuContext = createContext<MenuEntry[]>([]);
export const useAdminEntries = () => useContext(MenuContext);

function Brand() {
  return (
    <Link className="brand" href="/" title="返回首页">
      <Image src="/brand/admin/raccoon-logo.svg" width={65} height={44} loading="eager" unoptimized alt="" />
      <div>
        <strong>点了么</strong>
        <small>DLM CLUB</small>
      </div>
    </Link>
  );
}

function Search({ entries }: { entries: MenuEntry[] }) {
  const [query, setQuery] = useState('');
  const [expanded, setExpanded] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const first = useRef<HTMLAnchorElement>(null);
  const term = query.trim().toLowerCase();
  const results = entries.filter((entry) =>
    (entry.label + ' ' + (entry.description ?? '') + ' ' + entry.href).toLowerCase().includes(term),
  );

  useEffect(() => {
    function shortcut(event: KeyboardEvent) {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') {
        event.preventDefault();
        input.current?.focus();
        input.current?.select();
      }
    }
    document.addEventListener('keydown', shortcut);
    return () => document.removeEventListener('keydown', shortcut);
  }, []);

  return (
    <div
      className="find"
      onBlur={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget)) setExpanded(false);
      }}
      onKeyDown={(e) => {
        if (e.key === 'Escape') {
          e.preventDefault();
          setExpanded(false);
          e.currentTarget.querySelector<HTMLElement>(':focus')?.blur();
        }
        if (e.nativeEvent.isComposing || !expanded) return;
        if (e.target === input.current && e.key === 'Enter') {
          e.preventDefault();
          first.current?.click();
        }
        if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
          const items = Array.from(e.currentTarget.querySelectorAll<HTMLElement>('input, a'));
          const offset = e.key === 'ArrowUp' ? -1 : 1;
          e.preventDefault();
          items[(items.indexOf(e.target as HTMLElement) + offset + items.length) % items.length]?.focus();
        }
      }}
    >
      <label>
        <MagnifyingGlassIcon />
        <input
          ref={input}
          type="search"
          aria-label="搜索功能"
          placeholder="搜索功能"
          value={query}
          onFocus={() => setExpanded(true)}
          onChange={(e) => {
            setQuery(e.target.value);
            setExpanded(true);
          }}
        />
        <kbd>⌘ K</kbd>
      </label>
      {expanded && (
        <div className="results">
          {results.map(({ href, label, description }, i) => (
            <Link
              key={href}
              ref={i === 0 ? first : undefined}
              title={description}
              href={href}
              prefetch={false}
              onClick={() => {
                setExpanded(false);
                setQuery('');
                input.current?.blur();
              }}
            >
              {label}
              <ChevronRightIcon />
            </Link>
          ))}
          {!results.length && <div>—</div>}
        </div>
      )}
    </div>
  );
}

type Props = { children: ReactNode; groups: MenuGroup[]; home: boolean; name: string; initialTheme: AdminTheme };

export function AdminFrame({ children, groups, home, name, initialTheme }: Props) {
  const path = usePathname();
  const [theme, setTheme] = useState(initialTheme);
  const [open, setOpen] = useState(false);
  const drawer = useRef<HTMLElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const copy = useSiteCopy();
  const menu = groups.map((group) => ({
    ...group,
    entries: group.entries.map((entry) =>
      entry.href === '/admin/asset-transfer'
        ? { ...entry, label: copy.text(entry.label, 'site.components.admin.assettransferclient') }
        : entry,
    ),
  }));
  const dashboard = path === '/admin';
  const current = path === '/admin/expenses' ? '/admin/revenue' : path;
  const matches = (href: string) =>
    href.includes('#')
      ? current === '/admin/peiwan' || (current.startsWith('/admin/peiwan/') && current !== '/admin/peiwan/new')
      : current === href || current.startsWith(href + '/');
  const active = menu.find((group) => group.entries.some((item) => matches(item.href)));
  const entries = menu.flatMap((group) => group.entries);

  useEffect(() => {
    if (!open) return;
    const wide = window.matchMedia('(min-width:981px)');
    const close = () => setOpen(false);
    const escape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') close();
    };
    const button = trigger.current;
    drawer.current?.querySelector('a')?.focus();
    wide.addEventListener('change', close);
    document.addEventListener('keydown', escape);
    return () => {
      wide.removeEventListener('change', close);
      document.removeEventListener('keydown', escape);
      button?.focus({ preventScroll: true });
    };
  }, [open]);

  return (
    <MenuContext.Provider value={entries}>
      <div className={open ? 'admin-frame open' : 'admin-frame'} data-admin-theme={theme}>
        <aside
          className="admin-sidebar"
          ref={drawer}
          id="admin-menu"
          onClick={(e) => {
            if ((e.target as Element).closest('a')) setOpen(false);
          }}
        >
          <Brand />
          <nav key={path} aria-label="功能入口">
            {home && (
              <Link
                className="home"
                aria-current={dashboard ? 'page' : undefined}
                href="/admin"
                prefetch={false}
              >
                <Squares2X2Icon />
                工作台
              </Link>
            )}
            {menu.map((group) => {
              const Icon = groupIcons[group.key];
              return (
                <details key={group.key} open={active?.key === group.key} data-group={group.key}>
                  <summary>
                    <Icon />
                    {group.label}
                    <i>
                      <ChevronRightIcon />
                    </i>
                  </summary>
                  {group.entries.map(({ href, label, description }) => (
                    <Link
                      key={href}
                      href={href}
                      prefetch={false}
                      title={description}
                      aria-current={href === current ? 'page' : undefined}
                    >
                      {label}
                    </Link>
                  ))}
                </details>
              );
            })}
          </nav>
          <footer>
            <Link href="/" title="返回首页">
              <b>{name}</b>
              <i>
                <ArrowLeftStartOnRectangleIcon />
              </i>
            </Link>
          </footer>
        </aside>
        <div className="cover" onClick={() => setOpen(false)} />
        <div className="admin-workspace" inert={open}>
          <header className="admin-topbar">
            <button
              className="menu"
              ref={trigger}
              aria-label="功能入口"
              aria-expanded={open}
              aria-controls="admin-menu"
              onClick={() => setOpen(true)}
            >
              <Bars2Icon />
            </button>
            <Brand />
            {dashboard ? (
              <>
                <h1>工作台</h1>
                <AdminDate />
              </>
            ) : (
              <div className="crumb">
                {home && (
                  <>
                    <Link href="/admin" prefetch={false}>
                      工作台
                    </Link>
                    <ChevronRightIcon />
                  </>
                )}
                {active?.label ?? (path === '/admin/expenses' ? '财务与对账' : '点了么娱乐公会管理后台')}
              </div>
            )}
            <div className="skyline" aria-hidden="true" />
            <AdminThemeSwitch theme={theme} onChange={setTheme} />
            <Search key={path} entries={entries} />
            {home && (
              <Link
                href="/admin#admin-todos"
                prefetch={false}
                className="bell"
                aria-label="待处理事项"
                title="待处理事项"
              >
                <BellIcon />
              </Link>
            )}
          </header>
          {dashboard ? children : <div className="admin-section">{children}</div>}
        </div>
      </div>
    </MenuContext.Provider>
  );
}

function AdminDate() {
  const [date, setDate] = useState('');
  useEffect(() => {
    function refresh() {
      const now = new Date();
      const options = { timeZone: 'Europe/Rome' };
      const day = now.toLocaleDateString('zh-CN', { ...options, month: 'long', day: 'numeric' });
      const weekday = now.toLocaleDateString('zh-CN', { ...options, weekday: 'long' });
      setDate(day + '，' + weekday);
    }
    refresh();
    const interval = window.setInterval(refresh, 60000);
    return () => window.clearInterval(interval);
  }, []);
  return <time>{date}</time>;
}

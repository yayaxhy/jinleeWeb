'use client';
import Link from 'next/link';
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  AdjustmentsHorizontalIcon,
  ArrowPathIcon,
  BanknotesIcon,
  CalendarDaysIcon,
  ChartBarIcon,
  ClockIcon,
  GiftIcon,
  ReceiptPercentIcon,
  ShoppingBagIcon,
  UserCircleIcon,
} from '@heroicons/react/24/outline';
import { dateText, messages as m, tabs, type Configuration, type OwnerInfo } from '@/lib/loyalty-console';
import type { giftList } from '@/lib/loyalty-reports';
import { PointShopAdminManager } from '@/components/admin/PointShopAdminManager';
import { Accounts } from './Accounts';
import { Analytics, Operations, RedemptionReport } from './Reports';
import { RuleBoard } from './Rules';
import { PointTrial, ShopPreview, VoucherTrial, Balance } from './Trials';
import { Feedback, Flag, OwnerSearch, Receipt, request, useRead, useWrite, type Writer } from './common';

const icons = [
  AdjustmentsHorizontalIcon,
  CalendarDaysIcon,
  GiftIcon,
  ShoppingBagIcon,
  ReceiptPercentIcon,
  UserCircleIcon,
  ChartBarIcon,
  ClockIcon,
  BanknotesIcon,
];
const links = ['base', 'events', 'gifts', 'shop', 'rebates', 'accounts', 'analytics', 'history', 'redemption'];
const index = (tab?: string) => Math.max(0, links.indexOf(tab ?? ''));

function Gifts() {
  const { read, data, error, loading } = useRead<Awaited<ReturnType<typeof giftList>>>();
  const [filter, setFilter] = useState(0);
  const [query, setQuery] = useState('');
  useEffect(() => {
    void read({ query: 'gifts' });
  }, [read]);
  const gifts = data?.filter(
    (g) =>
      (!filter || (filter === 1) === !!g.dlmId) &&
      [g.name, g.nickname, g.dlmId].some((s) => s?.includes(query.trim())),
  );
  return (
    <section className="lo-panel lo-stack">
      <div className="lo-row lo-between">
        <h3>专属礼物归属</h3>
        <Link className="lo-button" href="/admin/gifts">
          去礼物管理
        </Link>
      </div>
      <div className="lo-row">
        <input aria-label="搜索" placeholder="搜索" value={query} onChange={(e) => setQuery(e.target.value)} />
        <div className="lo-segment">
          {['全部', '已绑定', '未绑定'].map((label, i) => (
            <button key={label} aria-pressed={filter === i} onClick={() => setFilter(i)}>
              {label}
            </button>
          ))}
        </div>
      </div>
      <Feedback state={{ error, loading }} />
      {gifts &&
        (gifts.length ? (
          <div className="lo-table">
            <table>
              <thead>
                <tr>
                  <th>礼物名称</th>
                  <th>归属老板</th>
                  <th>服务器昵称</th>
                  <th>DLM ID</th>
                </tr>
              </thead>
              <tbody>
                {gifts.map((g) => (
                  <tr key={g.name}>
                    <th>{g.name}</th>
                    <td>
                      <Flag>{g.dlmId ? '已绑定' : '未绑定'}</Flag>
                    </td>
                    <td>{g.nickname ?? '—'}</td>
                    <td>{g.dlmId ?? '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <p>没有符合条件的礼物。</p>
        ))}
    </section>
  );
}

type Shared = { config: Configuration; writer: Writer; go: (tab: number) => void };
function Shop({ refresh, version, ...props }: Shared & { refresh: () => void; version: number }) {
  const [part, setPart] = useState(0);
  return (
    <>
      <div className="lo-segment lo-shop-nav">
        {['商品管理', '每人限购', '限时折扣', '预览老板商城'].map((label, i) => (
          <button key={i} aria-pressed={part === i} onClick={() => setPart(i)}>
            {label}
          </button>
        ))}
      </div>
      {part === 0 && (
        <div className="lo-legacy">
          <PointShopAdminManager onSaved={refresh} />
        </div>
      )}
      {(part === 1 || part === 2) && <RuleBoard {...props} key={part} kind={part === 1 ? 'LIMIT' : 'PROMO'} />}
      {part === 2 && (
        <section className="lo-panel lo-stack">
          <div className="lo-table">
            <table>
              <thead>
                <tr>
                  <th>选择商品</th>
                  <th>常规积分价</th>
                  <th>生效积分价</th>
                  <th>状态</th>
                </tr>
              </thead>
              <tbody>
                {props.config.products
                  .filter((i) => i.active && i.price)
                  .map((i) => (
                    <tr key={i.id}>
                      <th>
                        {i.name} · {i.id}
                      </th>
                      <td>{i.regular}</td>
                      <td>{i.price}</td>
                      <td>{i.intro ? '首月半价' : '—'}</td>
                    </tr>
                  ))}
              </tbody>
            </table>
          </div>
        </section>
      )}
      {part === 3 && <ShopPreview key={version} config={props.config} />}
    </>
  );
}
function Rebates(props: Shared) {
  const [owner, setOwner] = useState<OwnerInfo | null>(null);
  return (
    <>
      <RuleBoard {...props} kind="RATE" />
      <OwnerSearch owner={owner} setOwner={setOwner} />
      {owner && <Balance key={owner.dlmId} owner={owner} />}
      <VoucherTrial key={owner?.dlmId} config={props.config} owner={owner} />
    </>
  );
}
export function LoyaltyWorkspace({ tab }: { tab?: string }) {
  const [active, setActive] = useState(() => index(tab));
  const [version, setVersion] = useState(0);
  const [config, setConfig] = useState<Configuration | null>(null);
  const [error, setError] = useState('');
  const [record, setRecord] = useState('');
  const [loading, setLoading] = useState(false);
  const seq = useRef(0);
  const refresh = useCallback(async () => {
    const id = ++seq.current;
    setLoading(true);
    setError('');
    try {
      const c = await request<Configuration>({ query: 'configuration' });
      if (id === seq.current) {
        setConfig(c);
        setVersion((v) => v + 1);
      }
    } catch (err) {
      if (id === seq.current)
        setError(
          err instanceof Error && [m.expired, m.forbidden].includes(err.message) ? err.message : m.loadFailed,
        );
    } finally {
      if (id === seq.current) setLoading(false);
    }
  }, []);
  const writer = useWrite('console', refresh);
  useEffect(() => {
    void refresh();
    const back = () => {
      setActive(index(new URL(location.href).searchParams.get('tab') ?? ''));
      setRecord('');
    };
    window.addEventListener('popstate', back);
    return () => window.removeEventListener('popstate', back);
  }, [refresh]);
  const go = (tab: number, id = '') => {
    setRecord(id);
    setActive(tab);
    writer.clear();
    history.pushState(null, '', tab === 0 ? '/admin/loyalty' : '/admin/loyalty?tab=' + links[tab]);
    document.getElementById('loyalty-title')?.scrollIntoView({ block: 'start' });
  };
  const shared = config ? { config, writer, go } : null;
  return (
    <div className="loyalty-ui lo-workspace lo-stack">
      <header className="lo-row lo-between" id="loyalty-title">
        <div className="lo-row">
          <h1>积分运营</h1>
          {config && <span className="lo-date">柏林时间 · {dateText(config.day)}</span>}
        </div>
        <div className="lo-row">
          <button className="lo-refresh" disabled={loading || writer.busy} onClick={refresh}>
            <ArrowPathIcon aria-hidden />
            刷新
          </button>
          <Link href="/admin" className="lo-button">
            返回后台
          </Link>
        </div>
      </header>
      <nav className="lo-nav" aria-label="积分运营">
        {tabs.map((name, i) => {
          const Icon = icons[i];
          return (
            <button type="button" key={i} aria-current={active === i ? 'page' : undefined} onClick={() => go(i)}>
              <Icon aria-hidden />
              {name}
            </button>
          );
        })}
      </nav>
      <Receipt writer={writer} view={(id) => go(7, id)} />
      {error && (
        <div className="lo-receipt" role="alert">
          {error}
          <button onClick={refresh}>重试</button>
        </div>
      )}
      {loading && !config && <p role="status">{m.loading}</p>}
      {shared && (
        <div key={active} className="lo-stack">
          {active === 0 && <RuleBoard {...shared} kind="BASE" />}
          {active === 1 && <RuleBoard {...shared} kind="WEEKLY" />}
          {active === 2 && (
            <>
              <RuleBoard {...shared} kind="GIFT" />
              <Gifts key={version} />
            </>
          )}
          {active < 3 && <PointTrial key={version} config={shared.config} />}
          {active === 3 && <Shop {...shared} version={version} refresh={refresh} />}
          {active === 4 && <Rebates key={version} {...shared} />}
          {active === 5 && <Accounts version={version} writer={writer} />}
          {active === 6 && <Analytics key={version} config={shared.config} />}
          {active === 7 && <Operations key={record + version} config={shared.config} record={record} />}
          {active === 8 && (
            <>
              <RuleBoard {...shared} kind="REDEEM" />
              <RuleBoard {...shared} kind="SUPER" />
              <RedemptionReport key={version} config={shared.config} />
            </>
          )}
        </div>
      )}
    </div>
  );
}

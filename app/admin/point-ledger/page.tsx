import { Prisma } from '@prisma/client';
import Link from 'next/link';
import { redirect } from 'next/navigation';
import { canManagePointShop } from '@/lib/admin';
import {
  filterError, pointFilters, pointSource, pointSources, readPointLedger,
  type PointEntry, type PointFilters, type PointLedger,
} from '@/lib/admin/point-ledger';
import { berlinTime, messages } from '@/lib/loyalty-console';
import { prisma } from '@/lib/prisma';
import { getServerSession } from '@/lib/session';
import { EntryRow } from './EntryRow';
import './point-ledger.css';

export const metadata = { title: '积分流水' };
export const dynamic = 'force-dynamic';

const path = '/admin/point-ledger';
const headers = ['时间（柏林）', '用户', '来源', '变动前积分', '积分变动', '变动后积分', '详情'];

function url(f: PointFilters, page: number) {
  const query = new URLSearchParams();
  for (const [key, value] of Object.entries(f)) {
    if (typeof value === 'string' && value) query.set(key, value);
  }
  if (page > 1) query.set('page', String(page));
  return query.size ? `${path}?${query}` : path;
}

// Keep exact ledger precision, including fractional points and sub-cent amounts.
function digits(value: Prisma.Decimal, money = false) {
  const parts = value.toFixed(Math.max(money ? 2 : 0, value.decimalPlaces())).split('.');
  parts[0] = parts[0].replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  return parts.join('.');
}

function Change({ value }: { value: Prisma.Decimal }) {
  return (
    <span className={value.gt(0) ? 'pl-positive' : value.lt(0) ? 'pl-negative' : undefined}>
      {value.gt(0) && '+'}{digits(value)}
    </span>
  );
}

function Filters({ filters: f }: { filters: PointFilters }) {
  return (
    <section className="admin-panel pl-search">
      <form id="pl-reset" action={path} method="get" />
      <form key={url(f, f.page)} action={path} method="get" className="pl-filters">
        {f.receipt && (
          <div className="pl-receipt">
            <input type="hidden" name="receipt" value={f.receipt} />
            流水号 <bdi>{f.receipt}</bdi>
          </div>
        )}
        <label className="pl-user-filter">
          用户
          <input name="user" type="search" maxLength={128} defaultValue={f.user} placeholder="昵称、DLM ID 或 Discord ID" />
        </label>
        <label>
          点单号或打赏号
          <input name="number" type="text" inputMode="numeric" defaultValue={f.number} />
        </label>
        <label>
          来源
          <select name="source" defaultValue={f.source}>
            <option value="">全部来源</option>
            {Object.entries(pointSources).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
          </select>
        </label>
        <label>
          变动方向
          <select name="direction" defaultValue={f.direction}>
            <option value="">全部</option>
            <option value="in">增加</option>
            <option value="out">扣除</option>
          </select>
        </label>
        <label>
          开始日期
          <input type="date" name="from" min="1970-01-01" max="9999-12-30" defaultValue={f.from} />
        </label>
        <label>
          结束日期
          <input type="date" name="to" min="1970-01-01" max="9999-12-30" defaultValue={f.to} />
        </label>
        <div className="pl-actions">
          <button type="submit" className="pl-primary">查询</button>
          <button type="submit" form="pl-reset">重置</button>
        </div>
      </form>
    </section>
  );
}

function EntryDetails({ row }: { row: PointEntry }) {
  const merged = row.recordedOwner && row.recordedOwner !== row.dlmId;
  const hasReceipt = row.orderNo !== null || row.giftNo !== null;
  const hasDetails = hasReceipt || row.gross !== null || row.actor || row.items?.length || merged || row.reversed;
  return (
    <div className="pl-detail-box">
      <div className="pl-reference">
        <span>流水号 <bdi>#{String(row.id)}</bdi></span>
        {row.orderNo !== null && <strong>点单 #{row.orderNo}</strong>}
        {row.giftNo !== null && (
          <strong>打赏 #{row.giftNo} · {row.gift || '—'} × {row.quantity ? digits(row.quantity) : '—'}</strong>
        )}
        {row.reversed && <span className="pl-reversed">已撤销</span>}
        {row.items?.map((item, index) => (
          <strong key={index}>商城兑换 · {item.item} × {item.quantity}</strong>
        ))}
        {!hasDetails && <span>这笔记录没有可查看的来源详情。</span>}
      </div>
      <dl>
        {hasReceipt && <div><dt>陪玩</dt><dd>{row.recipient || '—'}</dd></div>}
        {row.gross !== null && <div><dt>原金额</dt><dd>¥{digits(row.gross, true)}</dd></div>}
        {row.points !== null && <div><dt>抵扣积分</dt><dd>{digits(row.points)}</dd></div>}
        {row.amount !== null && <div><dt>返还金额</dt><dd>¥{digits(row.amount, true)}</dd></div>}
        {row.amount !== null && row.gross !== null && (
          <div><dt>抵扣后实付</dt><dd>¥{digits(row.gross.sub(row.amount), true)}</dd></div>
        )}
        {row.adjustment !== null && (
          <div><dt>本单奖励积分调整</dt><dd><Change value={row.adjustment} /></dd></div>
        )}
        {row.actor && <div><dt>操作人</dt><dd>{row.actor}</dd></div>}
        {row.actor && <div className="pl-reason"><dt>操作原因</dt><dd>{row.operationReason || '—'}</dd></div>}
        {merged && <div><dt>合并前的记录</dt><dd>{row.recordedOwner}</dd></div>}
      </dl>
    </div>
  );
}

function Entries({ data, filters }: { data: PointLedger; filters: PointFilters }) {
  const { rows, totals, page, pages } = data;
  const filtered = Object.values(filters).some((value) => typeof value === 'string' && value);
  return (
    <section className="pl-results">
      <dl className="pl-totals">
        <div><dt>增加积分</dt><dd className="pl-positive">{digits(totals.added)}</dd></div>
        <div><dt>扣除积分</dt><dd className="pl-negative">{digits(totals.deducted)}</dd></div>
        <div><dt>净变动</dt><dd><Change value={totals.net} /></dd></div>
      </dl>
      {rows.length ? (
        <>
          <div className="pl-table">
            <table aria-label="积分流水">
              <thead><tr>{headers.map((title) => <th key={title} scope="col">{title}</th>)}</tr></thead>
              {rows.map((row) => {
                const [day, ...time] = berlinTime(row.createdAt).split(' ');
                return (
                  <EntryRow key={String(row.id)} id={`pl-${row.id}`} details={<EntryDetails row={row} />}>
                    <td className="pl-time">
                      <time dateTime={row.createdAt.toISOString()}>{day} <span>{time.join(' ')}</span></time>
                    </td>
                    <td className="pl-user">
                      <strong>{row.nickname || '—'}</strong>
                      <bdi>{row.dlmId}</bdi>
                      {row.discordId && <bdi>{row.discordId}</bdi>}
                    </td>
                    <td className="pl-source"><span>{pointSource(row.reason)}</span></td>
                    <td className="pl-amount" data-label={headers[3]}>{digits(row.balanceAfter.sub(row.delta))}</td>
                    <td className="pl-amount pl-change" data-label={headers[4]}><Change value={row.delta} /></td>
                    <td className="pl-amount" data-label={headers[5]}>{digits(row.balanceAfter)}</td>
                  </EntryRow>
                );
              })}
            </table>
          </div>
          <nav className="pl-pages">
            {page > 1 ? <Link href={url(filters, page - 1)} prefetch={false}>上一页</Link> : <button disabled>上一页</button>}
            <span>第 {page} / {pages} 页</span>
            {page < pages ? <Link href={url(filters, page + 1)} prefetch={false}>下一页</Link> : <button disabled>下一页</button>}
          </nav>
        </>
      ) : (
        <p className="pl-empty">{filtered ? '没有符合条件的记录，请换个条件再试。' : '暂无积分明细'}</p>
      )}
    </section>
  );
}

export default async function PointLedgerPage({ searchParams }: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const session = await getServerSession();
  if (!canManagePointShop(session?.discordId)) redirect('/');
  const filters = pointFilters(await searchParams);
  const error = filterError(filters);
  const data = error ? null : await prisma.$transaction(
    (tx) => readPointLedger(tx, filters),
    { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead, timeout: 20000 },
  ).catch((cause: unknown) => {
    console.error('Point ledger query failed', cause instanceof Prisma.PrismaClientKnownRequestError ? cause.code : 'unknown');
    return null;
  });
  return (
    <main className="point-ledger">
      <header>
        <h1>积分流水</h1>
        {data && <span>共 {String(data.totals.count)} 条</span>}
      </header>
      <Filters filters={filters} />
      {data ? <Entries data={data} filters={filters} /> : (
        <div role="alert" className="admin-panel pl-error">
          {error ?? messages.loadFailed}
          {!error && <a href={url(filters, filters.page)}>重试</a>}
        </div>
      )}
    </main>
  );
}

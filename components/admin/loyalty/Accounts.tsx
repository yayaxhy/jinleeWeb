'use client';
import { useEffect, useState } from 'react';
import type { ledgerPage } from '@/lib/loyalty-reports';
import { berlinTime, dateText, messages as m, sources, type OwnerInfo } from '@/lib/loyalty-console';
import {
  DateRange,
  Dialog,
  Feedback,
  Flag,
  OwnerSearch,
  Pager,
  Reason,
  Receipt,
  Stats,
  useRead,
  type Writer,
} from './common';

type Page = Awaited<ReturnType<typeof ledgerPage>>;
type Entry = Page['rows'][number];
type Adjust = {
  action: 'ADD' | 'DEBIT' | 'CORRECT';
  amount: string;
  reason: string;
  original?: string;
  subtract: boolean;
};
const initial: Adjust = { action: 'ADD', amount: '', reason: '', subtract: false };
function units(input: string) {
  const [a, b = ''] = input.replace(/^-/, '').split('.');
  return BigInt(a + b.padEnd(4, '0')) * BigInt(input.startsWith('-') ? -1 : 1);
}
function amountText(value: bigint) {
  const negative = value < BigInt(0);
  const raw = (negative ? -value : value).toString().padStart(5, '0');
  return (negative ? '-' : '') + (raw.slice(0, -4) + '.' + raw.slice(-4)).replace(/\.?0+$/, '');
}
function Adjustment({
  owner,
  entry,
  writer,
  close,
}: {
  owner: OwnerInfo;
  entry?: Entry;
  writer: Writer;
  close: () => void;
}) {
  const [form, setForm] = useState<Adjust>(
    entry
      ? {
          ...initial,
          action: 'CORRECT',
          amount: entry.delta.replace(/^-/, ''),
          original: entry.manual!.id,
          subtract: !entry.delta.startsWith('-'),
        }
      : initial,
  );
  const [confirm, setConfirm] = useState(false);
  const [error, setError] = useState('');
  const correction = form.action === 'CORRECT';
  const value = form.amount.trim();
  const valid = /^\d{1,15}(\.\d{1,4})?$/.test(value) && units(value) > BigInt(0);
  const after = valid ? amountText(units(owner.points) + (form.subtract ? -units(value) : units(value))) : '—';
  const verb = form.subtract ? '扣除' : '补发';
  const person = `${owner.displayName}（DLM ID ${owner.dlmId}）`;
  const title = correction ? '更正这笔调整' : '调整积分';
  const prompt = correction
    ? `确认更正${person}的记录 ${form.original} 吗？本次${verb} ${value} 分。`
    : form.subtract
      ? `确认从${person}扣除 ${value} 分吗？`
      : `确认给${person}补发 ${value} 分吗？`;
  async function submit() {
    setError('');
    if (!valid) {
      setError(m.points);
      return;
    }
    if (form.subtract && after.startsWith('-')) {
      setError(m.debit);
      return;
    }
    if (!form.reason.trim() || Array.from(form.reason.trim()).length > 200) {
      setError(m.reason);
      return;
    }
    if (!confirm) {
      setConfirm(true);
      return;
    }
    await writer.send(
      {
        action: form.action,
        amount: value,
        reason: form.reason.trim(),
        original: form.original,
        dlmId: owner.dlmId,
        stamp: owner.stamp,
      },
      close,
    );
  }
  return (
    <Dialog title={title} close={close} disabled={writer.busy}>
      {correction && (
        <>
          <p>原记录编号 {form.original}</p>
          <p>将按原数量反向调整，原记录会保留。</p>
        </>
      )}
      {!confirm && !correction && (
        <>
          <div className="lo-segment">
            <button
              aria-pressed={!form.subtract}
              onClick={() => setForm({ ...form, action: 'ADD', subtract: false })}
            >
              补发积分
            </button>
            <button
              aria-pressed={form.subtract}
              onClick={() => setForm({ ...form, action: 'DEBIT', subtract: true })}
            >
              扣除积分
            </button>
          </div>
          <label>
            调整数量
            <input
              inputMode="decimal"
              value={form.amount}
              onChange={(e) => {
                setError('');
                setForm({ ...form, amount: e.target.value });
              }}
            />
          </label>
        </>
      )}
      {confirm && (
        <p>
          <strong>{prompt}</strong>
        </p>
      )}
      <Stats
        items={[
          ['调整前', owner.points],
          ...(correction ? [['调整数量', verb + ' ' + value] as [string, string]] : []),
          [correction ? '更正后积分' : '调整后', after],
        ]}
      />
      <p>只改积分，不改变余额、VIP 等级或个人返利额度。</p>
      {confirm ? (
        <div className="lo-note">
          <strong>操作原因</strong>
          <p>{form.reason.trim()}</p>
        </div>
      ) : (
        <Reason
          value={form.reason}
          set={(reason) => {
            setError('');
            setForm({ ...form, reason });
          }}
        />
      )}
      {error && (
        <p className="lo-error" role="alert">
          {error}
        </p>
      )}
      <Receipt writer={writer} />
      <div className="lo-row lo-end">
        {confirm && (
          <button onClick={() => setConfirm(false)} disabled={writer.blocked}>
            返回修改
          </button>
        )}
        <button className="lo-primary" disabled={writer.blocked} onClick={submit}>
          {confirm ? (correction ? '确认更正' : '确认' + verb) : '核对调整'}
        </button>
      </div>
    </Dialog>
  );
}
function Detail({ row, owner, correct }: { row: Entry; owner: OwnerInfo; correct: () => void }) {
  const { detail: d, calculation: c, manual: a } = row;
  return (
    <div className="lo-stack lo-detail">
      {row.original && row.original !== owner.dlmId && (
        <>
          <p>这笔记录来自合并前的账户。</p>
          <Stats
            items={[
              ['合并前的记录', row.original],
              ['当前主账户', owner.dlmId],
            ]}
          />
        </>
      )}
      {d?.kind === 'order' && (
        <p>
          点单 #{d.number} · {d.recipient}，总金额：{d.amount} 元
        </p>
      )}
      {d?.kind === 'gift' && (
        <p>
          打赏给{d.recipient} {d.quantity} 个{d.gift}，总金额：{d.amount} 元
        </p>
      )}
      {d?.kind === 'shop' &&
        d.items.map((item, i) => (
          <p key={i}>
            商城兑换 · {item.itemName} × {item.quantity}
          </p>
        ))}
      {c && (
        <>
          <div className="lo-row">
            <span>{dateText(c.day)}</span>
            {c.coupon != null && <Flag>{c.coupon ? '已用券' : '未用券'}</Flag>}
            {c.reversed && <Flag>已撤销</Flag>}
            <span>
              规则版本 {[c.policy.baseId, c.policy.giftId, c.policy.eventId].filter(Boolean).join(' · ')}
            </span>
          </div>
          <Stats
            items={[
              ['计分实付', c.eligible == null ? '—' : c.eligible + ' 元'],
              ['全天合格实付', c.total == null ? '—' : c.total + ' 元'],
              ['当天实付门槛', c.policy.eventId ? c.policy.gate + ' 元' : '非活动日'],
              ['基础分', c.base],
              ['倍率', c.multiple == null ? '—' : c.multiple + ' 倍'],
              ['VIP 等级', c.level == null ? '—' : c.level ? 'VIP ' + c.level : '未达到 VIP'],
              ['VIP 加成', c.vip == null ? c.rate + '%' : c.vip + ' 分 · ' + c.rate + '%'],
              ['本笔积分', c.awarded],
              ['原始记录', c.first],
              ['补发给此前订单', c.catchUp],
            ]}
          />
        </>
      )}
      {a && (
        <>
          <Stats
            items={[
              ['记录编号', a.id],
              ['操作人', a.actor === '525770714574225408' ? '鸭鸭' : a.actor],
              ['操作原因', a.reason],
              ['关联记录', a.corrected ?? a.corrects],
            ]}
          />
          {!a.corrected && a.action !== 'CORRECT' && (
            <div className="lo-row">
              <button onClick={correct}>更正这笔调整</button>
            </div>
          )}
        </>
      )}
      {!a && !c && !d && <p>这笔记录没有可查看的来源详情。</p>}
    </div>
  );
}

const blank = { from: '', to: '', source: '', number: '' };
export function SourceSelect({ value, set }: { value: string; set: (value: string) => void }) {
  return (
    <select value={value} onChange={(e) => set(e.target.value)}>
      <option value="">全部</option>
      {Object.entries(sources).map(([key, name]) => (
        <option key={key} value={key}>
          {name}
        </option>
      ))}
    </select>
  );
}
function History({ owner, writer, version }: { owner: OwnerInfo; writer: Writer; version: number }) {
  const { read, data, error, loading } = useRead<Page>();
  const [filter, setFilter] = useState(blank);
  const [applied, setApplied] = useState(blank);
  const [open, setOpen] = useState('');
  const [adjust, setAdjust] = useState<Entry | null | false>(false);
  const dlmId = owner.dlmId;
  useEffect(() => {
    void read({ query: 'ledger', dlmId, ...applied });
  }, [dlmId, read, applied, version]);
  const edit = (row: Entry | null) => {
    writer.clear();
    setAdjust(row);
  };
  return (
    <section className="lo-panel lo-stack">
      <div className="lo-row lo-between">
        <h2>积分流水</h2>
        <button className="lo-primary" disabled={!data || writer.blocked} onClick={() => edit(null)}>
          调整积分
        </button>
      </div>
      <form
        className="lo-row lo-fields"
        onSubmit={(e) => {
          e.preventDefault();
          setApplied({ ...filter });
          setOpen('');
        }}
      >
        <DateRange from={filter.from} to={filter.to} set={(from, to) => setFilter({ ...filter, from, to })} />
        <label>
          来源
          <SourceSelect value={filter.source} set={(source) => setFilter({ ...filter, source })} />
        </label>
        <label>
          订单号
          <input
            value={filter.number}
            inputMode="numeric"
            onChange={(e) => setFilter({ ...filter, number: e.target.value })}
          />
        </label>
        <button>查询</button>
        <button
          type="button"
          onClick={() => {
            setApplied({ ...blank });
            setFilter(blank);
          }}
        >
          清除筛选
        </button>
      </form>
      <Feedback state={{ loading, error }} />
      {data && (
        <>
          <div className="lo-ledger lo-columns">
            <span>时间</span>
            <span>来源</span>
            <span>积分变动</span>
            <span>剩余积分</span>
            <span />
          </div>
          {data.rows.map((row) => (
            <article key={row.id} className="lo-ledger-entry">
              <div className="lo-ledger">
                <span>{berlinTime(row.time)}</span>
                <strong>{sources[row.reason] ?? sources.OTHER}</strong>
                <span className={row.delta.startsWith('-') ? 'lo-debit' : 'lo-credit'}>
                  {row.delta.startsWith('-') ? '' : '+'}
                  {row.delta}
                </span>
                <span>{row.balance}</span>
                <button aria-expanded={open === row.id} onClick={() => setOpen(open === row.id ? '' : row.id)}>
                  {open === row.id ? '收起' : '查看来源'}
                </button>
              </div>
              {open === row.id && <Detail row={row} owner={data.owner} correct={() => edit(row)} />}
            </article>
          ))}
          {!data.rows.length && (
            <p>{Object.values(applied).some(Boolean) ? '没有符合条件的记录，请换个条件再试。' : '暂无积分明细'}</p>
          )}
          <Pager
            page={data.page}
            more={data.more}
            go={(page) => {
              void read({ query: 'ledger', dlmId, ...applied, page });
              setOpen('');
            }}
          />
          {adjust !== false && (
            <Adjustment
              owner={data.owner}
              writer={writer}
              entry={adjust ?? undefined}
              close={() => setAdjust(false)}
            />
          )}
        </>
      )}
    </section>
  );
}
export function Accounts({ writer, version }: { writer: Writer; version: number }) {
  const [owner, setOwner] = useState<OwnerInfo | null>(null);
  const { read } = useRead<OwnerInfo>();
  const id = owner?.dlmId;
  useEffect(() => {
    if (!id) return;
    let live = true;
    void read({ query: 'owner', term: id, type: 'DLM' }).then((next) => {
      if (live && next) setOwner(next);
    });
    return () => {
      live = false;
    };
  }, [id, read, version]);
  return (
    <>
      <OwnerSearch owner={owner} setOwner={setOwner} />
      {owner && <History key={owner.dlmId} owner={owner} writer={writer} version={version} />}
    </>
  );
}

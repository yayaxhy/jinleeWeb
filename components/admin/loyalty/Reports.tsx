'use client';
import { useEffect, useState } from 'react';
import type { analysis, auditPage, redemptionReport } from '@/lib/loyalty-reports';
import {
  actionLabels,
  berlinTime,
  dateText,
  shiftDay,
  tabs,
  type Action,
  type Rule,
  type Configuration,
  type OwnerInfo,
} from '@/lib/loyalty-console';
import { DateRange, Feedback, Flag, OwnerSearch, Pager, Stats, useRead } from './common';
import { SourceSelect } from './Accounts';
import { RuleDetails } from './Rules';
import { Missing } from './Trials';

type Summary = Awaited<ReturnType<typeof analysis>>;
type Audit = Awaited<ReturnType<typeof auditPage>>;
type Row = Audit['rows'][number];
const auditResults: { [key: string]: string } = { SUCCESS: '成功', REFUSED: '未执行', PENDING: '待确认' };
function Snapshot({ raw, action, config }: { raw: Row['before']; action: string; config: Configuration }) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return <p>—</p>;
  if (raw.settings && raw.kind) {
    const r = raw as unknown as Rule;
    return (
      <div className="lo-stack">
        <strong>版本号 {r.id}</strong>
        <RuleDetails config={config} rule={r} />
      </div>
    );
  }
  if (action === 'OWNER')
    return (
      <Stats
        items={[
          ['礼物名称', String(raw.gift)],
          ['归属老板', String(raw.owner || '未绑定')],
        ]}
      />
    );
  if (action === 'PRODUCT') {
    const rule = raw.voucherRule;
    const effect = rule && typeof rule === 'object' && !Array.isArray(rule) ? rule : null;
    return (
      <Stats
        items={[
          ['商品名称', String(raw.name)],
          ['常规积分价', String(raw.pointsCost)],
          ['库存', String(raw.stock ?? '不限量')],
          ['有效天数', String(raw.couponExpireDays ?? '—')],
          ['排序', String(raw.sortOrder)],
          ['状态', raw.isActive ? '已上架' : '已下架'],
          ['商品说明', String(raw.description || '—')],
          ['商品图片', String(raw.imageUrl || '—')],
          ['允许所有用户兑换', raw.allowAllUsers === true ? '开启' : '关闭'],
          ...(effect
            ? ([
                ['礼物名称', String(effect.giftName ?? '—')],
                ['折扣', Number(effect.payRate) * 10 + ' 折'],
                ['最高优惠金额', String(effect.maxDiscountAmount ?? '—')],
              ] as [string, string][])
            : []),
        ]}
      />
    );
  }
  return (
    <Stats
      items={
        raw.delta
          ? [
              ['当前积分', String(raw.points)],
              ['积分变动', String(raw.delta)],
              ['原始记录', String(raw.ledger)],
            ]
          : [['当前积分', String(raw.points)]]
      }
    />
  );
}
const blank = { from: '', to: '', module: '', filterAction: '', status: '', record: '' };
export function Operations({ config, record }: { config: Configuration; record: string }) {
  const [filters, setFilters] = useState({ ...blank, record });
  const [applied, setApplied] = useState(filters);
  const [open, setOpen] = useState(record);
  const { read, data, loading, error } = useRead<Audit>();
  useEffect(() => {
    void read({ query: 'audit', ...applied });
  }, [applied, read]);
  const change = (key: string, value: string) => setFilters({ ...filters, [key]: value });
  return (
    <section className="lo-panel lo-stack">
      <h2>操作记录</h2>
      <form
        className="lo-stack"
        onSubmit={(e) => {
          e.preventDefault();
          setOpen(filters.record);
          setApplied({ ...filters });
        }}
      >
        <div className="lo-grid">
          <DateRange
            from={filters.from}
            to={filters.to}
            set={(from, to) => setFilters({ ...filters, from, to })}
          />
          <label>
            模块
            <select value={filters.module} onChange={(e) => change('module', e.target.value)}>
              <option value="">全部</option>
              {tabs.map((label) => (
                <option key={label}>{label}</option>
              ))}
            </select>
          </label>
          <label>
            操作类型
            <select value={filters.filterAction} onChange={(e) => change('filterAction', e.target.value)}>
              <option value="">全部</option>
              {Object.entries(actionLabels).map(([key, label]) => (
                <option key={key} value={key}>
                  {label}
                </option>
              ))}
            </select>
          </label>
          <label>
            结果
            <select value={filters.status} onChange={(e) => change('status', e.target.value)}>
              <option value="">全部</option>
              {Object.entries(auditResults).map(([key, label]) => (
                <option key={key} value={key}>
                  {label}
                </option>
              ))}
            </select>
          </label>
          <label>
            记录编号
            <input value={filters.record} onChange={(e) => change('record', e.target.value.trim())} />
          </label>
        </div>
        <div className="lo-row">
          <button className="lo-primary" disabled={loading}>
            查询
          </button>
          <button
            type="button"
            onClick={() => {
              setFilters(blank);
              setApplied({ ...blank });
              setOpen('');
            }}
          >
            清除筛选
          </button>
        </div>
      </form>
      <Feedback state={{ error, loading }} />
      {data && (
        <>
          {!data.rows.length && (
            <p>{Object.values(applied).some(Boolean) ? '没有符合条件的记录，请换个条件再试。' : '暂无操作记录'}</p>
          )}
          {data.rows.map((row) => (
            <article key={row.id} className="lo-version lo-stack">
              <div className="lo-row lo-between">
                <span>{berlinTime(row.createdAt)}</span>
                <span>{row.module}</span>
                <strong>
                  {actionLabels[row.action as Action]} · {row.subject}
                </strong>
                <Flag>{auditResults[row.status]}</Flag>
                <button aria-expanded={open === row.id} onClick={() => setOpen(open === row.id ? '' : row.id)}>
                  {open === row.id ? '收起' : '查看详情'}
                </button>
              </div>
              {open === row.id && (
                <div className="lo-detail lo-stack">
                  <Stats
                    items={[
                      ['操作时间', berlinTime(row.createdAt)],
                      ['操作人', row.actor === '525770714574225408' ? '鸭鸭' : row.actor],
                      ['操作对象', row.subject],
                      ['操作原因', row.reason || '—'],
                      ['记录编号', row.id],
                      ['关联记录', row.related],
                    ]}
                  />
                  <div className="lo-grid lo-compare">
                    <div className="lo-stack">
                      <h3>变更前</h3>
                      <Snapshot raw={row.before} action={row.action} config={config} />
                    </div>
                    <div className="lo-stack">
                      <h3>变更后</h3>
                      <Snapshot raw={row.after} action={row.action} config={config} />
                    </div>
                  </div>
                </div>
              )}
            </article>
          ))}
          <Pager
            page={data.page}
            more={data.more}
            go={(page) => void read({ query: 'audit', ...applied, page })}
          />
        </>
      )}
    </section>
  );
}
function Figures({ data: d, month }: { data: Summary; month: boolean }) {
  const { points: p, shop: s, effect: e, finance: f } = d;
  return (
    <>
      <section className="lo-panel lo-stack">
        <div className="lo-row lo-between">
          <h3>
            {dateText(d.from)} – {dateText(d.to)}
          </h3>
          {month && <p>本月统计截至当前时间。</p>}
        </div>
        {d.empty && <p>所选时段暂无记录。</p>}
        <Stats
          items={[
            ['期初积分', p.opening],
            ['正常发分', p.issued],
            ['其中活动额外分', p.extra],
            ['撤销和用券调整', p.adjustments],
            ['商城兑换耗分', p.spent],
            ['积分抵扣', p.redeemed],
            ['积分调整', p.repriced],
            ['人工净调整', p.manual],
            ['其他变动', p.other],
            ['期末积分', p.closing],
          ]}
        />
        <p>活动额外分已包含在正常发分中。兑换耗分按实际扣除的积分计算。</p>
        <Stats
          items={[
            ['兑换人数', s.people],
            ['兑换件数', s.items],
            ['已使用', s.used],
            ['已过期', s.expired],
            ['未使用', s.active],
          ]}
        />
      </section>
      <section className="lo-panel lo-stack">
        <h3>活动效果</h3>
        <Stats
          items={[
            ['参与人数', e.people],
            ['达标人数', e.reached],
            ['达标率', e.rate],
            ['计入门槛的实付', e.paid + ' 元'],
            ['实际发分', e.actual],
            ['按平日规则试算', e.daily],
            ['活动发分差额', e.difference],
          ]}
        />
        <p>对比使用同一批消费，只替换发分规则，不代表活动带来的新增销售额。</p>
      </section>
      <section className="lo-panel lo-stack">
        <Missing count={+f.missing} />
        <Stats
          items={[
            ['券后支付总额', f.paid],
            ['其中赠送支付', f.promotional],
            ['陪玩实收', f.payout],
            ['推荐返利合计', f.referrals],
            ['优惠金额', f.discount],
            ['正结余合计', f.positive],
            ['公会实际倒贴', f.loss],
          ]}
        />
        <p>公会结余未扣除支付手续费等经营费用。</p>
        {d.available && (
          <Stats
            items={[
              ['柏林时间', berlinTime(d.available.at)],
              ['个人可用额度', d.available.amount + ' 元'],
            ]}
          />
        )}
      </section>
    </>
  );
}
export function Analytics({ config }: { config: Configuration }) {
  const day = config.day;
  const [preset, setPreset] = useState(2);
  const [range, setRange] = useState({ from: day.slice(0, 8) + '01', to: day });
  const [one, setOne] = useState(false);
  const [owner, setOwner] = useState<OwnerInfo | null>(null);
  const [source, setSource] = useState('');
  const [eventId, setEvent] = useState('');
  const { read, data, error, loading, reset } = useRead<Summary>();
  useEffect(() => {
    void read({ query: 'analysis' });
  }, [read]);
  return (
    <>
      <section className="lo-panel lo-stack">
        <div className="lo-row lo-between">
          <h2>经营分析</h2>
          <div className="lo-segment">
            {['今天', '近 7 天', '本月', '自选日期'].map((label, i) => (
              <button
                aria-pressed={preset === i}
                key={label}
                onClick={() => {
                  setPreset(i);
                  reset();
                  if (i !== 3)
                    setRange({
                      from: i === 0 ? day : i === 1 ? shiftDay(day, -6) : day.slice(0, 8) + '01',
                      to: day,
                    });
                }}
              >
                {label}
              </button>
            ))}
          </div>
        </div>
        <div className="lo-grid">
          {preset === 3 && (
            <DateRange
              {...range}
              set={(from, to) => {
                setRange({ from, to });
                reset();
              }}
            />
          )}
          <label>
            活动名称
            <select
              value={eventId}
              onChange={(e) => {
                setEvent(e.target.value);
                reset();
              }}
            >
              <option value="">全部活动</option>
              {config.rules
                .filter((r) => r.status === 'PUBLISHED' && ['WEEKLY', 'DATED'].includes(r.kind))
                .map((r) => (
                  <option key={r.id} value={r.id}>
                    {r.name} · {r.id}
                  </option>
                ))}
            </select>
          </label>
          <label>
            按来源查看
            <SourceSelect
              value={source}
              set={(s) => {
                setSource(s);
                reset();
              }}
            />
          </label>
          <label className="lo-choice">
            <input
              type="checkbox"
              checked={one}
              onChange={(e) => {
                setOne(e.target.checked);
                reset();
              }}
            />
            按老板查看
          </label>
        </div>
        {one && (
          <OwnerSearch
            owner={owner}
            setOwner={(o) => {
              setOwner(o);
              reset();
            }}
          />
        )}
        <p>积分按入账日统计，交易按结算日统计。活动归属按点单创建时间或打赏付款时间确定。</p>
        <div className="lo-row">
          <button
            className="lo-primary"
            disabled={loading || (one && !owner)}
            onClick={() =>
              read({ query: 'analysis', ...range, eventId, source, dlmId: one ? owner?.dlmId : undefined })
            }
          >
            查询
          </button>
          <button
            onClick={() => {
              setPreset(2);
              setRange({ from: day.slice(0, 8) + '01', to: day });
              setOne(false);
              setOwner(null);
              setEvent('');
              setSource('');
              void read({ query: 'analysis' });
            }}
          >
            清除筛选
          </button>
        </div>
        <Feedback state={{ error, loading }} />
      </section>
      {data && <Figures data={data} month={preset === 2} />}
    </>
  );
}

export function RedemptionReport({ config }: { config: Configuration }) {
  const { read, data, loading, error } = useRead<Awaited<ReturnType<typeof redemptionReport>>>();
  const [dates, setDates] = useState({ from: config.day.slice(0, 8) + '01', to: config.day });
  const [applied, setApplied] = useState(dates);
  useEffect(() => {
    void read({ query: 'redemptions', ...applied });
  }, [applied, read]);
  const t = data?.totals;
  return (
    <section className="lo-panel lo-stack">
      <h3>经营分析</h3>
      <form className="lo-row" onSubmit={e => { e.preventDefault(); setApplied({ ...dates }); }}>
        <DateRange {...dates} set={(from, to) => setDates({ from, to })} />
        <button className="lo-primary" disabled={loading}>查询</button>
      </form>
      <Feedback state={{ error, loading }} />
      {data && t && (
        <>
          <Stats items={[
            ['抵扣人数', t.people], ['抵扣笔数', t.receipts], ['消耗积分', t.points],
            ['奖励积分调整', t.adjustment], ['抵扣总金额', '¥' + t.amount],
            ['公会实际倒贴', '¥' + t.loss], ['节省推荐返利', '¥' + t.saved],
          ]} />
          <h3>抵扣记录</h3>
          {data.rows.length ? (
            <div className="lo-table">
              <table>
                <thead><tr>
                  <th>老板</th><th>交易类型</th><th>原始金额</th><th>抵扣金额</th>
                  <th>实际支付</th><th>使用积分</th><th>抵扣时间</th>
                </tr></thead>
                <tbody>
                  {data.rows.map(r => (
                    <tr key={r.source}>
                      <th>{r.owner}{r.owner !== r.dlmId && ' · ' + r.dlmId}</th>
                      <td>
                        {r.source.startsWith('gift:') ? '打赏' : '点单' + (r.number ? ' #' + r.number : '')}
                        {r.reversed && <> · <Flag>撤销</Flag></>}
                      </td>
                      <td>¥{r.gross}</td><td>¥{r.amount}</td><td>¥{r.paid}</td><td>{r.points}</td>
                      <td>{berlinTime(r.time)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : <p>所选时段暂无记录。</p>}
          <Pager page={data.page} more={data.more} go={page => void read({ query: 'redemptions', ...applied, page })} />
        </>
      )}
    </section>
  );
}

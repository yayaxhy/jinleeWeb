'use client';
import { useEffect, useState } from 'react';
import type {
  TrialRow,
  pointTrial,
  previewShop,
  voucherTrial,
  voucherSources,
  contribution,
} from '@/lib/loyalty-trials';
import {
  berlinTime,
  compact,
  dateText,
  type Configuration,
  type OwnerInfo,
  type Rule,
} from '@/lib/loyalty-console';
import { ruleTitle } from './Rules';
import { Feedback, Flag, OwnerSearch, Stats, useRead } from './common';

type PointReport = Awaited<ReturnType<typeof pointTrial>>;
type DraftProps = { rules: Rule[]; selected: number; set: (id: number) => void };
function Draft({ rules, selected, set }: DraftProps) {
  return (
    <label>
      草稿
      <select value={selected} onChange={(e) => set(+e.target.value)}>
        <option value={0}>请先选择要比较的草稿。</option>
        {rules.map((r) => (
          <option key={r.id} value={r.id}>
            {ruleTitle(r)} · {r.id}
          </option>
        ))}
      </select>
    </label>
  );
}
function Mode({ existing, set }: { existing: boolean; set: (existing: boolean) => void }) {
  return (
    <div className="lo-segment">
      <button type="button" aria-pressed={!existing} onClick={() => set(false)}>
        手动输入
      </button>
      <button type="button" aria-pressed={existing} onClick={() => set(true)}>
        代入已有交易
      </button>
    </div>
  );
}
export function Missing({ count }: { count: number }) {
  return count > 0 ? (
    <div className="lo-note">
      <Flag>待核对</Flag> 有 {count} 笔记录资料不全，相关金额暂未计入。
    </div>
  ) : null;
}
const blankRow = (time = '12:00', paid = '100', type: TrialRow['type'] = 'ORDER', coupon = false): TrialRow => ({
  type,
  time,
  paid,
  coupon,
  bonus: '0',
  vip: 0,
  reversed: false,
});
const types = { ORDER: '点单', GIFT: '普通礼物', OWN: '本人专属打赏' };
function Report({ report }: { report: PointReport }) {
  const { before, after, rows } = report;
  const delta = Number(report.difference);
  return (
    <div className="lo-stack">
      <Stats
        items={[
          ['当前方案', before.total + ' 分'],
          ['草稿合计', after.total + ' 分'],
          ['积分变动', !delta ? '积分不变' : (delta > 0 ? '多发 ' : '少发 ') + compact(Math.abs(delta)) + ' 分'],
        ]}
      />
      {rows.map((r, i) => (
        <article className="lo-version lo-stack" key={i}>
          <div className="lo-row">
            <strong>
              {r.time} · {types[r.type]}
              {r.number != null ? ' #' + r.number : ''}
            </strong>
            <span>{r.paid} 元</span>
            {r.coupon && <Flag>已用券</Flag>}
            {r.reversed && <Flag>已撤销</Flag>}
            <span>{r.vip ? 'VIP ' + r.vip : '未达到 VIP'}</span>
            {Number(r.bonus) > 0 && <span>其中赠送余额 {r.bonus} 元</span>}
          </div>
          <div className="lo-grid lo-compare">
            {[before, after].map((plan, index) => {
              const step = plan.steps[i];
              return (
                <div key={index} className="lo-stack">
                  <strong>{index === 0 ? '当前方案' : '草稿'}</strong>
                  <div className="lo-row">
                    {plan.gate === null ? (
                      <Flag>非活动日</Flag>
                    ) : plan.gate === '0' ? (
                      <Flag>免门槛</Flag>
                    ) : (
                      <>
                        <span>
                          计入门槛 {step.paid} 元 / {plan.gate} 元
                        </span>
                        <Flag>{step.reached ? '已达标' : `还差 ${step.gap} 元`}</Flag>
                      </>
                    )}
                    {!step.counted && <Flag>不计入门槛</Flag>}
                  </div>
                  <Stats
                    items={[
                      ['基础分', step.base],
                      ['倍率', step.multiple + ' 倍'],
                      ['VIP 加成', step.vip],
                      ['本笔所得', step.earned],
                      ['补发给此前订单', step.catchUp],
                      ['本次合计', step.total],
                    ]}
                  />
                  {step.allocations.length > 0 && (
                    <div className="lo-note">
                      <strong>补发给此前订单</strong>
                      {step.allocations.map((a) => (
                        <p key={a.index}>
                          {rows[a.index].time} · 点单{' '}
                          {rows[a.index].number != null ? '#' + rows[a.index].number : ''} +{a.amount} 分
                        </p>
                      ))}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </article>
      ))}
    </div>
  );
}
export function PointTrial({ config }: { config: Configuration }) {
  const drafts = config.rules.filter(
    (r) => r.status === 'DRAFT' && ['BASE', 'GIFT', 'WEEKLY', 'DATED'].includes(r.kind),
  );
  const [existing, setExisting] = useState(false);
  const [day, setDay] = useState(config.day);
  const [id, setId] = useState(0);
  const [owner, setOwner] = useState<OwnerInfo | null>(null);
  const [rows, setRows] = useState(() => [
    blankRow('12:00'),
    blankRow('13:00', '150', 'ORDER', true),
    blankRow('14:00', '50', 'OWN'),
  ]);
  const trial = useRead<PointReport>();
  const update = (i: number, patch: Partial<TrialRow>) => {
    setRows(rows.map((r, j) => (i === j ? { ...r, ...patch } : r)));
    trial.reset();
  };
  return (
    <section className="lo-panel lo-stack">
      <div className="lo-row lo-between">
        <h2>单人试算</h2>
        <Mode
          existing={existing}
          set={(value) => {
            setExisting(value);
            trial.reset();
          }}
        />
      </div>
      {existing && (
        <OwnerSearch
          owner={owner}
          setOwner={(o) => {
            setOwner(o);
            trial.reset();
          }}
        />
      )}
      <div className="lo-grid">
        <label>
          消费日期
          <input
            type="date"
            value={day}
            onChange={(e) => {
              setDay(e.target.value);
              trial.reset();
            }}
          />
        </label>
        <Draft
          rules={drafts}
          selected={id}
          set={(value) => {
            setId(value);
            trial.reset();
          }}
        />
      </div>
      {!existing && (
        <>
          <p>支付金额按用券后的金额填写。</p>
          {rows.map((r, i) => (
            <div className="lo-entry" key={i}>
              <label>
                消费时间
                <input type="time" value={r.time} onChange={(e) => update(i, { time: e.target.value })} />
              </label>
              <label>
                来源
                <select value={r.type} onChange={(e) => update(i, { type: e.target.value as TrialRow['type'] })}>
                  {Object.entries(types).map(([key, label]) => (
                    <option key={key} value={key}>
                      {label}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                支付金额
                <input inputMode="decimal" value={r.paid} onChange={(e) => update(i, { paid: e.target.value })} />
              </label>
              <label>
                其中赠送余额
                <input
                  inputMode="decimal"
                  value={r.bonus}
                  onChange={(e) => update(i, { bonus: e.target.value })}
                />
              </label>
              <label>
                VIP 等级
                <select value={r.vip} onChange={(e) => update(i, { vip: +e.target.value })}>
                  {Array.from({ length: 13 }, (_, n) => (
                    <option key={n} value={n}>
                      {n ? 'VIP ' + n : '未达到 VIP'}
                    </option>
                  ))}
                </select>
              </label>
              <div className="lo-row lo-actions">
                <label className="lo-choice">
                  <input
                    type="checkbox"
                    checked={r.coupon}
                    onChange={(e) => update(i, { coupon: e.target.checked })}
                  />
                  {r.coupon ? '已用券' : '未用券'}
                </label>
                <label className="lo-choice">
                  <input
                    type="checkbox"
                    checked={r.reversed}
                    onChange={(e) => update(i, { reversed: e.target.checked })}
                  />
                  已撤销
                </label>
                <button
                  type="button"
                  onClick={() => {
                    setRows(rows.filter((_, j) => i !== j));
                    trial.reset();
                  }}
                >
                  移除
                </button>
              </div>
            </div>
          ))}
        </>
      )}
      <div className="lo-row lo-end">
        {!existing && (
          <button
            onClick={() => {
              setRows([...rows, blankRow(rows.at(-1)?.time)]);
              trial.reset();
            }}
          >
            添加一笔
          </button>
        )}
        <button
          className="lo-primary"
          disabled={trial.loading || (existing && !owner)}
          onClick={() =>
            trial.read({
              query: 'points',
              existing,
              day,
              dlmId: owner?.dlmId,
              rows,
              ruleId: id,
              revision: drafts.find((r) => r.id === id)?.revision,
            })
          }
        >
          开始试算
        </button>
      </div>
      <Feedback state={trial} />
      {trial.data && <Report report={trial.data} />}
    </section>
  );
}

export function ShopPreview({ config }: { config: Configuration }) {
  const [owner, setOwner] = useState<OwnerInfo | null>(null);
  const [draft, setDraft] = useState(false);
  const [id, setId] = useState(0);
  const [day, setDay] = useState(config.day);
  const preview = useRead<Awaited<ReturnType<typeof previewShop>>>();
  const drafts = config.rules.filter((r) => r.status === 'DRAFT' && ['PROMO', 'LIMIT'].includes(r.kind));
  const data = preview.data;
  return (
    <div className="lo-stack">
      <OwnerSearch
        owner={owner}
        setOwner={(v) => {
          preview.reset();
          setOwner(v);
        }}
      />
      <section className="lo-panel lo-stack">
        <div className="lo-row lo-between">
          <h2>预览老板商城</h2>
          <div className="lo-segment">
            {['当前规则', '按草稿预览'].map((label, i) => (
              <button
                key={i}
                aria-pressed={draft === !!i}
                onClick={() => {
                  setDraft(!!i);
                  preview.reset();
                }}
              >
                {label}
              </button>
            ))}
          </div>
        </div>
        {draft && (
          <div className="lo-grid">
            <Draft
              rules={drafts}
              selected={id}
              set={(value) => {
                setId(value);
                setDay(drafts.find((r) => r.id === value)?.startsOn || config.day);
                preview.reset();
              }}
            />
            <label>
              预览日期
              <input
                type="date"
                value={day}
                onChange={(e) => {
                  setDay(e.target.value);
                  preview.reset();
                }}
              />
            </label>
          </div>
        )}
        <div className="lo-row">
          <button
            className="lo-primary"
            disabled={!owner || preview.loading}
            onClick={() =>
              preview.read({
                query: 'preview',
                dlmId: owner?.dlmId,
                day,
                ...(draft ? { ruleId: id, revision: drafts.find((r) => r.id === id)?.revision } : {}),
              })
            }
          >
            预览老板商城
          </button>
          {data && <button onClick={preview.reset}>退出预览</button>}
        </div>
        <Feedback state={preview} />
        {data && (
          <>
            <p>{dateText(data.day)} · 以下按当前账户资料估算，不会兑换商品。</p>
            <div className="lo-shop-preview lo-stack">
              <div className="lo-row lo-between">
                <h3>可兑换商品</h3>
                <strong>当前积分 {data.points}</strong>
              </div>
              <div className="lo-grid">
                {data.items.map((i) => (
                  <article key={i.id}>
                    <strong>{i.name}</strong>
                    <p>{i.description}</p>
                    <p>积分价 {i.price}</p>
                    <span>
                      {i.max < Math.min(i.stock ?? 99, 99)
                        ? '限购 ' + i.max + ' 件'
                        : i.stock === null
                          ? '不限量'
                          : '库存 ' + i.stock}
                    </span>
                  </article>
                ))}
              </div>
              {!data.items.length && <p>暂无可兑换商品</p>}
            </div>
          </>
        )}
      </section>
      {data && (
        <section className="lo-panel lo-stack">
          <h3>本次未展示的商品</h3>
          {data.hidden.length ? (
            data.hidden.map((h) => (
              <div className="lo-row lo-between" key={h.id}>
                <span>
                  {h.name} · {h.id}
                </span>
                <span>{h.reasons.join('、')}</span>
              </div>
            ))
          ) : (
            <p>暂无可展示的商品</p>
          )}
        </section>
      )}
    </div>
  );
}

type Totals = Awaited<ReturnType<typeof contribution>>;
export function Balance({ owner }: { owner: OwnerInfo }) {
  const account = useRead<Totals>();
  const { read, data: d } = account;
  useEffect(() => {
    void read({ query: 'balance', dlmId: owner.dlmId });
  }, [read, owner]);
  return (
    <section className="lo-panel lo-stack">
      <div className="lo-row lo-between">
        <h3>个人贡献</h3>
        <Flag>仅鸭鸭可见</Flag>
      </div>
      <Feedback state={account} />
      {d && (
        <>
          <Missing count={d.missing} />
          <Stats
            items={[
              ['券后支付总额', d.paid],
              ['其中赠送支付', d.promotional],
              ['陪玩实收', d.payout],
              ['推荐返利合计', d.referrals],
              ['优惠金额', d.discount],
              ['正结余合计', d.positive],
              ['首充赠送成本', d.cashback],
              ['计入返利的贡献', d.basis],
              ['已累计额度', d.earned],
              ['实际倒贴', d.loss],
              ['未用券预留', d.held],
              ['个人可用额度', d.remaining],
            ]}
          />
          {Number(d.debt) > 0 && <p className="lo-note">待抵扣差额 {d.debt} 元</p>}
          <h3>比例生效记录</h3>
          <div className="lo-table">
            <table>
              <thead>
                <tr>
                  <th>版本号</th>
                  <th>生效时间</th>
                  <th>个人返利比例</th>
                  <th>计入返利的贡献</th>
                  <th>已累计额度</th>
                </tr>
              </thead>
              <tbody>
                {d.rates.map((r) => (
                  <tr key={r.version}>
                    <td>{r.version}</td>
                    <td>{r.effectiveAt ? berlinTime(r.effectiveAt) : r.startsOn === '1970-01-01' ? '—' : dateText(r.startsOn)}</td>
                    <td>{r.percent}%</td>
                    <td>{r.basis} 元</td>
                    <td>{r.earned} 元</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
    </section>
  );
}
export function VoucherTrial({ config, owner }: { config: Configuration; owner: OwnerInfo | null }) {
  const [existing, setExisting] = useState(false);
  const [day, setDay] = useState(config.day);
  const [type, setType] = useState('gift');
  const [estimate, setEstimate] = useState(true);
  const [source, setSource] = useState('');
  const list = useRead<Awaited<ReturnType<typeof voucherSources>>>();
  const trial = useRead<Awaited<ReturnType<typeof voucherTrial>>>();
  const result = trial.data;
  const [amounts, setAmounts] = useState({
    gross: '888',
    paid: '799.20',
    commission: '85',
    payout: '754.80',
    boss: '7.548',
    worker: '7.548',
  });
  const field = (name: keyof typeof amounts, label: string) => (
    <label>
      {label}
      <span className="lo-input">
        <input
          value={amounts[name]}
          inputMode="decimal"
          onChange={(e) => {
            setAmounts({ ...amounts, [name]: e.target.value });
            trial.reset();
          }}
        />
        <span>{name === 'commission' ? '%' : '元'}</span>
      </span>
    </label>
  );
  const reset = () => {
    setSource('');
    list.reset();
    trial.reset();
  };
  return (
    <section className="lo-panel lo-stack">
      <div className="lo-row lo-between">
        <h3>兑券试算</h3>
        <Mode
          existing={existing}
          set={(v) => {
            setExisting(v);
            reset();
          }}
        />
      </div>
      {existing ? (
        <div className="lo-stack">
          <div className="lo-row lo-fields">
            <label>
              消费日期
              <input
                type="date"
                value={day}
                onChange={(e) => {
                  setDay(e.target.value);
                  reset();
                }}
              />
            </label>
            <button
              disabled={!owner || list.loading}
              onClick={() => {
                reset();
                void list.read({ query: 'sources', day, dlmId: owner?.dlmId });
              }}
            >
              查询
            </button>
          </div>
          <Feedback state={list} />
          {list.data && (
            <label>
              原始记录
              <select
                value={source}
                onChange={(e) => {
                  setSource(e.target.value);
                  trial.reset();
                }}
              >
                <option value="">请选择原始记录。</option>
                {list.data.map((r) => (
                  <option key={r.source} value={r.source}>
                    {berlinTime(r.posted)} · {r.gift ? '打赏 · ' + r.gift : '点单 #' + (r.number ?? '—')} ·{' '}
                    {r.paid ?? '—'} 元{!r.complete ? ' · 待核对' : ''}
                  </option>
                ))}
              </select>
            </label>
          )}
        </div>
      ) : (
        <>
          <div className="lo-row">
            <div className="lo-segment">
              <button
                aria-pressed={type === 'order'}
                onClick={() => {
                  setType('order');
                  trial.reset();
                }}
              >
                订单折扣券
              </button>
              <button
                aria-pressed={type === 'gift'}
                onClick={() => {
                  setType('gift');
                  trial.reset();
                }}
              >
                指定礼物券
              </button>
            </div>
            <label className="lo-choice">
              <input
                type="checkbox"
                checked={estimate}
                onChange={(e) => {
                  setEstimate(e.target.checked);
                  trial.reset();
                }}
              />
              按原价估算分成
            </label>
          </div>
          <div className="lo-grid">
            {field('gross', '原价')}
            {field('paid', '券后支付')}
            {estimate ? field('commission', '陪玩分成比例') : field('payout', '陪玩实收')}
            {field('boss', '老板方推荐返利')}
            {field('worker', '陪玩方推荐返利')}
          </div>
          <p>手动试算不含其他交易和历史抵扣。</p>
        </>
      )}
      <div className="lo-row">
        <button
          className="lo-primary"
          disabled={trial.loading || (existing && (!owner || !source))}
          onClick={() =>
            trial.read({ query: 'voucher', existing, type, source, dlmId: owner?.dlmId, estimate, ...amounts })
          }
        >
          开始试算
        </button>
      </div>
      <Feedback state={trial} />
      {result && (
        <Stats
          items={[
            ['原价', result.gross],
            ['券后支付', result.paid],
            ['陪玩实收', result.payout],
            ['老板方推荐返利', result.boss],
            ['陪玩方推荐返利', result.worker],
            ['老板节省', result.discount],
            ['公会实际倒贴', result.loss],
            ['本笔公会结余', result.margin],
            ['本次释放预留', result.released ?? '—'],
            ['个人可用额度变化', result.change],
          ]}
        />
      )}
    </section>
  );
}

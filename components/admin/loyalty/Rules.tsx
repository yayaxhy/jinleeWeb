'use client';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import {
  cycles,
  dateText,
  berlinTime,
  redemptionScopes,
  rewardKeys,
  rewardLabels,
  ruleStatus,
  seriesStamp,
  shiftDay,
  statuses,
  weekdays,
  type Configuration,
  type Cycle,
  type Rule,
  type RuleKind,
} from '@/lib/loyalty-console';
import { RedemptionFields } from './RedemptionFields';
import { Dialog, Flag, Receipt, Stats, type Writer } from './common';

const isEvent = (kind: RuleKind) => kind === 'WEEKLY' || kind === 'DATED';
const needsName = (kind: RuleKind) => isEvent(kind) || kind === 'PROMO' || kind === 'SUPER';
export const ruleTitle = (r: Rule) =>
  r.name || (r.kind === 'SUPER' ? '超级积分抵扣' : r.kind === 'PROMO' ? '限时折扣' : r.kind === 'DATED' ? '指定日期' : '每周重复');
const itemLabel = (config: Configuration, id: string) =>
  `${config.products.find((p) => p.id === id)?.name ?? '—'} · ${id}`;
const dateRange = (r: Rule) =>
  !r.startsOn
    ? '—'
    : (r.startsOn === '1970-01-01' ? '' : (r.effectiveAt ? berlinTime(r.effectiveAt) : dateText(r.startsOn)) + ' – ') +
      (r.supersededAt ? berlinTime(r.supersededAt) : r.lastDay ? dateText(r.lastDay) : '长期有效');
function vipLabel(i: number) {
  return i === 0 ? '未达到 VIP' : `VIP ${i}`;
}
function describe(r: Rule | undefined, config: Configuration): Record<string, string> {
  if (!r) return {};
  const s = r.settings,
    rows: Record<string, string> = {};
  if (needsName(r.kind)) rows[r.kind === 'PROMO' ? '折扣名称' : '活动名称'] = r.name;
  if (r.kind === 'REDEEM') {
    rows['日常积分抵扣'] = s.enabled ? '开启' : '关闭';
    rows['基础兑换比例'] = s.rate + ' 积分 = 1 元';
    rows['最低抵扣积分'] = s.minimum + ' 积分';
    rows['抵扣有效时间'] = s.hours + ' 小时';
  }
  if (r.kind === 'SUPER') {
    rows['活动类型'] = s.monthly ? '每月最后 3 天' : '指定日期';
    rows['适用范围'] = redemptionScopes[s.scope ?? 'ALL'];
    if (!r.effectiveAt) rows['开始时间'] = s.startTime ?? '00:00';
    if (r.endsOn && !r.supersededAt && !r.stopBefore) rows['结束时间'] = s.endTime ?? '23:59';
    s.tiers?.forEach(([points, amount]) => { rows[points + ' 积分'] = '¥' + amount; });
  }
  if (s.base) rows['每元基础分'] = s.base + ' 分';
  s.vip?.forEach((n, i) => {
    rows[vipLabel(i)] = n + '%';
  });
  if (r.kind === 'BASE') {
    for (const key of rewardKeys) rows[rewardLabels[key]] = s.rewards?.[key] === false ? '关闭' : '开启';
  }
  if (s.ordinary) rows['普通礼物倍率'] = s.ordinary + ' 倍';
  if (s.regular) rows['平日专属打赏倍率'] = s.regular + ' 倍';
  if (s.percent != null) rows['个人返利比例'] = s.percent + '%';
  if (isEvent(r.kind)) {
    rows['活动类型'] = r.kind === 'WEEKLY' ? '每周重复' : '指定日期';
    if (s.days) rows['每周活动日'] = s.days.map((i) => weekdays[i - 1]).join('、');
    rows['当天实付门槛'] = s.gate === '0' ? '免门槛' : s.gate + ' 元';
    rows['达标后点单倍率'] = s.order + ' 倍';
    rows['活动日专属打赏倍率'] = s.special + ' 倍';
  }
  if (s.discount) rows['积分价折扣'] = s.discount + ' 折';
  if (s.itemIds) rows['选择商品'] = s.itemIds.map((id) => itemLabel(config, id)).join('、');
  if (s.cycle) rows['限购周期'] = cycles[s.cycle];
  if (s.cap) rows['每人可兑件数'] = s.cap + ' 件';
  if (r.effectiveAt) rows['生效时间'] = berlinTime(r.effectiveAt);
  else rows['生效日期'] = r.startsOn === '1970-01-01' ? '—' : dateText(r.startsOn);
  if (needsName(r.kind))
    rows['结束日期'] = r.supersededAt ? berlinTime(r.supersededAt) : r.lastDay ? dateText(r.lastDay) : r.kind === 'WEEKLY' || s.monthly ? '长期有效' : '—';
  return rows;
}
export function RuleDetails({ rule, config }: { rule: Rule; config: Configuration }) {
  return <Stats items={Object.entries(describe(rule, config))} />;
}
function previousVersion(config: Configuration, r: Rule) {
  return config.rules
    .filter(
      (other) =>
        other.series === r.series &&
        other.status === 'PUBLISHED' &&
        other.startsOn <= r.startsOn &&
        other.id !== r.id,
    )
    .sort((a, b) => b.startsOn.localeCompare(a.startsOn) || (b.effectiveAt ?? '').localeCompare(a.effectiveAt ?? ''))[0];
}
function Diff({ rule, config }: { rule: Rule; config: Configuration }) {
  const old = previousVersion(config, rule);
  const before = describe(old, config),
    after = describe(rule, config);
  const names = [...new Set([...Object.keys(after), ...Object.keys(before)])].filter(
    (k) => before[k] !== after[k],
  );
  if (!names.length) return <p>没有需要发布的修改。</p>;
  return (
    <div className="lo-stack">
      <div className="lo-row lo-between">
        <h3>变更预览</h3>
        <span>共 {names.length} 项变更</span>
      </div>
      <div className="lo-table">
        <table>
          <thead>
            <tr>
              <th>设置</th>
              <th>当前规则</th>
              <th>本次修改</th>
            </tr>
          </thead>
          <tbody>
            {names.map((name) => (
              <tr key={name}>
                <th>{name}</th>
                <td>{before[name] || '—'}</td>
                <td>
                  <strong>{after[name] || '—'}</strong>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
type KindAction = 'EDIT' | 'NEW' | 'COPY' | 'VIEW' | 'DELETE' | 'RESTORE' | 'PUBLISH' | 'CANCEL' | 'STOP' | 'NOW' | 'HIDE';
type Selection = { action: KindAction; rule?: Rule };
type Props = { config: Configuration; kind: RuleKind; writer: Writer; go: (tab: number) => void };
type EditProps = Props & { rule?: Rule; close: () => void };
const nameField = (kind: RuleKind) => (kind === 'PROMO' ? '折扣名称' : '活动名称');
function Num({
  name,
  label,
  value,
  unit,
  decimal = false,
}: {
  name: string;
  label: string;
  value?: string | number;
  unit: string;
  decimal?: boolean;
}) {
  return (
    <label>
      {label}
      <span className="lo-input">
        <input
          type="text"
          inputMode={decimal ? 'decimal' : 'numeric'}
          name={name}
          defaultValue={value}
          autoComplete="off"
        />
        <span>{unit}</span>
      </span>
    </label>
  );
}
function Editor({ config, kind: initial, rule, writer, close }: EditProps) {
  const draft = rule?.status === 'DRAFT';
  const s = rule?.settings ?? {};
  const [rewards, setRewards] = useState(() => ({ ...s.rewards }));
  const [kind, setKind] = useState(rule?.kind ?? initial);
  const [selected, setSelected] = useState(s.itemIds ?? []);
  const [cycle, setCycle] = useState<Cycle>(s.cycle ?? 'NONE');
  const [enabled, setEnabled] = useState(s.enabled !== false);
  const [monthly, setMonthly] = useState(s.monthly === true);
  const [forever, setForever] = useState(!rule?.endsOn);
  const [dirty, setDirty] = useState(false);
  const [leaving, setLeaving] = useState(false);
  const backRequested = useRef(0);
  const keepEditing = () => {
    backRequested.current = 0;
    setLeaving(false);
  };
  const discard = () => {
    const navigating = backRequested.current;
    close();
    if (navigating) window.setTimeout(() => window.history.go(navigating), 0);
  };
  const [from, setFrom] = useState(draft ? rule.startsOn : shiftDay(config.day, 1));
  const [to, setTo] = useState(draft ? (rule.endsOn ?? '') : '');
  const dismiss = () => (dirty && !writer.pending ? setLeaving(true) : close());
  useEffect(() => {
    if (!dirty) return;
    const prevent = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = '';
    };
    // Next can dispose the tab before popstate. Intercept same-document
    // traversal first where supported, then replay only a confirmed discard.
    type LocalNavigation = EventTarget & { currentEntry?: { index: number } };
    const navigation = (window as Window & { navigation?: LocalNavigation }).navigation;
    const traverse = (event: Event) => {
      const move = event as Event & {
        navigationType: string;
        destination: { index: number; sameDocument: boolean };
      };
      if (move.navigationType !== 'traverse' || !move.destination.sameDocument || !move.cancelable) return;
      move.preventDefault();
      if (writer.busy) return;
      backRequested.current =
        move.destination.index - (navigation?.currentEntry?.index ?? move.destination.index + 1);
      setLeaving(true);
    };
    const current = window.location.href;
    const back = (event: PopStateEvent) => {
      if (window.location.href === current) return;
      event.stopImmediatePropagation();
      window.history.pushState(null, '', current);
      if (writer.busy) return;
      backRequested.current = -1;
      setLeaving(true);
    };
    window.addEventListener('beforeunload', prevent);
    navigation?.addEventListener('navigate', traverse);
    window.addEventListener('popstate', back, true);
    return () => {
      window.removeEventListener('beforeunload', prevent);
      navigation?.removeEventListener('navigate', traverse);
      window.removeEventListener('popstate', back, true);
    };
  }, [dirty, writer.busy]);
  const finite = (kind === 'SUPER' && !monthly) || kind === 'DATED' || kind === 'PROMO' || (kind === 'WEEKLY' && !forever);
  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const data = new FormData(e.currentTarget);
    const read = (name: string) => String(data.get(name) ?? '');
    const settings: Record<string, unknown> = {};
    if (kind === 'BASE') {
      settings.base = read('base');
      settings.rewards = Object.fromEntries(rewardKeys.map((key) => [key, rewards[key] !== false]));
      settings.vip = [0, ...Array.from({ length: 12 }, (_, i) => read('vip' + (i + 1)))];
    }
    if (kind === 'GIFT') {
      settings.ordinary = read('ordinary');
      settings.regular = read('regular');
    }
    if (isEvent(kind)) {
      settings.days = data.getAll('week').map(Number);
      for (const key of ['gate', 'order', 'special']) settings[key] = read(key);
    }
    if (kind === 'REDEEM') Object.assign(settings, {
      enabled, rate: read('rate'), minimum: read('minimum'), hours: read('hours'),
    });
    if (kind === 'SUPER') {
      const amounts = data.getAll('amount');
      Object.assign(settings, {
        monthly, scope: read('scope'), startTime: read('startTime'), endTime: read('endTime'),
        tiers: data.getAll('points').map((points, i) => [points, amounts[i]]),
      });
    }
    if (kind === 'RATE') settings.percent = read('percent');
    if (kind === 'LIMIT') Object.assign(settings, { itemIds: selected, cycle, cap: read('cap') });
    if (kind === 'PROMO') Object.assign(settings, { itemIds: selected, discount: read('discount') });
    await writer.send(
      {
        action: 'SAVE',
        kind,
        name: read('name'),
        startsOn: from,
        endsOn: finite ? to : null,
        ruleId: rule?.id,
        revision: rule?.revision,
        settings,
      },
      close,
    );
  }
  return (
    <Dialog
      title={rule ? '编辑规则' : kind === 'PROMO' ? '新建折扣' : kind === 'LIMIT' ? '每人限购' : '新建活动'}
      close={dismiss}
      disabled={writer.busy}
    >
      <form className="lo-stack" onSubmit={submit} onChange={() => setDirty(true)}>
        <fieldset disabled={writer.blocked} className="lo-stack">
          {kind === 'BASE' && (
            <>
              <Num name="base" label="每元基础分" value={s.base} unit="分" />
              <p>每消费 1 元可获得的基础分，只用于点单和打赏。</p>
              <h3>积分获取方式</h3>
              <p>关闭后不再发放对应积分，重新开启后不补发。已获得的积分不受影响。</p>
              <div className="lo-grid">
                {rewardKeys.map((key) => (
                  <label className="lo-choice lo-reward" key={key}>
                    {rewardLabels[key]}
                    <span aria-hidden="true">{rewards[key] === false ? '关闭' : '开启'}</span>
                    <input type="checkbox" role="switch" checked={rewards[key] !== false}
                      onChange={(e) => setRewards({ ...rewards, [key]: e.target.checked })} />
                  </label>
                ))}
              </div>
              <h3>消费 VIP 加成</h3>
              <p>VIP 加成只按基础分计算，不跟活动一起翻倍。</p>
              <div className="lo-vip">
                {s.vip?.slice(1).map((n, i) => (
                  <Num key={i} name={'vip' + (i + 1)} value={n} label={vipLabel(i + 1)} unit="%" />
                ))}
              </div>
            </>
          )}
          {kind === 'GIFT' && (
            <div className="lo-grid">
              <Num name="ordinary" label="普通礼物倍率" unit="倍" value={s.ordinary} />
              <Num name="regular" label="平日专属打赏倍率" unit="倍" value={s.regular} />
            </div>
          )}
          {kind === 'RATE' && (
            <>
              <p>
                当前比例{' '}
                {
                  config.rules.find((r) => r.kind === 'RATE' && ruleStatus(r, config.day) === '生效中')?.settings
                    .percent
                }
                %
              </p>
              <Num name="percent" label="新比例" value={s.percent} unit="%" decimal />
            </>
          )}
          {kind === 'REDEEM' && (
            <>
              <label className="lo-choice lo-reward">
                日常积分抵扣
                <span aria-hidden="true">{enabled ? '开启' : '关闭'}</span>
                <input type="checkbox" role="switch" checked={enabled} onChange={e => setEnabled(e.target.checked)} />
              </label>
              <div className="lo-grid">
                <Num name="rate" label="基础兑换比例" value={s.rate} unit="积分 = 1 元" />
                <Num name="minimum" label="最低抵扣积分" value={s.minimum} unit="积分" />
                <Num name="hours" label="抵扣有效时间" value={s.hours} unit="小时" />
              </div>
            </>
          )}
          {needsName(kind) && (
            <label>
              {nameField(kind)}
              <input name="name" defaultValue={draft ? rule.name : (rule?.name ?? '')} />
            </label>
          )}
          {kind === 'SUPER' && <RedemptionFields config={config} settings={s} monthly={monthly}
            onMonthly={setMonthly} onEdit={() => setDirty(true)} />}
          {isEvent(kind) && (
            <>
              <label>
                活动类型
                <select value={kind} disabled={!!rule} onChange={(e) => setKind(e.target.value as RuleKind)}>
                  <option value="WEEKLY">每周重复</option>
                  <option value="DATED">指定日期</option>
                </select>
              </label>
              {kind === 'WEEKLY' && (
                <fieldset className="lo-stack">
                  <legend>每周活动日</legend>
                  <div className="lo-row">
                    {weekdays.map((label, i) => (
                      <label key={label} className="lo-choice">
                        <input
                          type="checkbox"
                          name="week"
                          value={i + 1}
                          defaultChecked={(s.days ?? [5, 6, 7]).includes(i + 1)}
                        />
                        {label}
                      </label>
                    ))}
                  </div>
                </fieldset>
              )}
              <div className="lo-grid">
                <Num name="gate" label="当天实付门槛" value={s.gate ?? 300} unit="元" decimal />
                <Num name="order" label="达标后点单倍率" value={s.order ?? 20} unit="倍" />
                <Num name="special" label="活动日专属打赏倍率" value={s.special ?? 25} unit="倍" />
              </div>
              <p>门槛填 0 表示不设门槛。当天实付继续累计，达标后，符合条件的未用券点单按各自的活动规则补分。</p>
              <p>点单和本人专属打赏的实付都计入门槛。用券后只发基础分和 VIP 加成。</p>
            </>
          )}
          {kind === 'LIMIT' && (
            <>
              <label>
                选择商品
                <select
                  value={selected[0] ?? ''}
                  disabled={!!rule}
                  onChange={(e) => setSelected(e.target.value ? [e.target.value] : [])}
                >
                  <option value="">选择商品</option>
                  {config.products
                    .filter((p) => p.price || selected.includes(p.id))
                    .map((p) => (
                      <option key={p.id} value={p.id}>
                        {itemLabel(config, p.id)}
                      </option>
                    ))}
                </select>
              </label>
              <div className="lo-grid">
                <label>
                  限购周期
                  <select value={cycle} onChange={(e) => setCycle(e.target.value as Cycle)}>
                    {Object.entries(cycles).map(([key, value]) => (
                      <option key={key} value={key}>
                        {value}
                      </option>
                    ))}
                  </select>
                </label>
                {cycle !== 'NONE' && <Num name="cap" label="每人可兑件数" value={s.cap ?? 1} unit="件" />}
              </div>
              <p>按柏林时间计算，每周从周一开始。</p>
            </>
          )}
          {kind === 'PROMO' && (
            <>
              <Num label="积分价折扣" name="discount" value={s.discount} unit="折" decimal />
              <p>按更低的积分价兑换，折扣不叠加。</p>
              <h3>选择商品</h3>
              <div className="lo-options">
                {config.products
                  .filter((p) => (p.active && p.price) || selected.includes(p.id))
                  .map((p) => (
                    <label className="lo-choice" key={p.id}>
                      <input
                        type="checkbox"
                        checked={selected.includes(p.id)}
                        onChange={(e) =>
                          setSelected(
                            e.target.checked ? [...selected, p.id] : selected.filter((id) => id !== p.id),
                          )
                        }
                      />
                      {itemLabel(config, p.id)} · {p.regular} 分
                    </label>
                  ))}
              </div>
              <p>已选 {selected.length} 件商品</p>
            </>
          )}
          <h3>生效安排</h3>
          <div className="lo-grid">
            <label>
              生效日期
              <input
                type="date"
                value={from}
                min={config.day}
                onChange={(e) => setFrom(e.target.value)}
              />
            </label>
            {kind === 'SUPER' && (
              <label>开始时间<input type="time" name="startTime" defaultValue={s.startTime ?? '00:00'} /></label>
            )}
            {finite && (
              <label>
                结束日期
                <input type="date" value={to} min={from} onChange={(e) => setTo(e.target.value)} />
              </label>
            )}
            {finite && kind === 'SUPER' && (
              <label>结束时间<input type="time" name="endTime" defaultValue={s.endTime ?? '23:59'} /></label>
            )}
            {kind === 'WEEKLY' && (
              <label className="lo-choice">
                <input type="checkbox" checked={forever} onChange={(e) => setForever(e.target.checked)} />
                长期有效
              </label>
            )}
          </div>
          <p>
            选择今天可立刻生效，也可以预约以后的日期。{finite && kind !== 'SUPER' && '结束日期当天仍然有效。'}
            {kind === 'DATED' && '单日活动的开始和结束日期选同一天。'}
          </p>
        </fieldset>
        <Receipt writer={writer} />
        <div className="lo-row lo-end">
          <button type="button" disabled={writer.busy} onClick={dismiss}>
            取消
          </button>
          <button className="lo-primary" disabled={writer.blocked}>
            保存草稿
          </button>
        </div>
      </form>
      {leaving && (
        <Dialog title="有未保存的修改，确定放弃吗？" close={keepEditing}>
          <div className="lo-row">
            <button type="button" onClick={keepEditing}>
              继续编辑
            </button>
            <button type="button" onClick={discard}>
              放弃修改
            </button>
          </div>
        </Dialog>
      )}
    </Dialog>
  );
}

type ReviewProps = EditProps & { action: KindAction; rule: Rule };
function Review({ config, rule, action, writer, close }: ReviewProps) {
  const tomorrow = shiftDay(config.day, 1);
  const name = ruleTitle(rule);
  const immediate = action === 'NOW';
  const publish = action === 'PUBLISH' || immediate;
  const preview = immediate ? {
    ...rule, startsOn: config.day, lastDay: rule.endsOn, effectiveAt: null, supersededAt: null,
    settings: rule.kind === 'SUPER' ? { ...rule.settings, startTime: '立刻生效' } : rule.settings,
  } : rule;
  const { heading, question, button } =
    action === 'HIDE'
      ? { heading: '从列表移除', question: '确定从列表移除这项已取消的安排吗？操作记录会保留。', button: '确认移除' }
      : immediate
      ? { heading: '立刻生效', question: '确定让这项安排立刻生效吗？已结算的记录不变。', button: '确认立刻生效' }
      : action === 'RESTORE'
      ? {
          heading: '恢复为草稿',
          question: `确认将版本 ${rule.id} 复制为新草稿吗？当前规则不会改变。`,
          button: '确认恢复',
        }
      : action === 'DELETE'
        ? { heading: '删除草稿', question: '确定删除这份草稿吗？当前规则不变。', button: '确认删除' }
        : action === 'STOP'
          ? {
              heading: '提前结束',
              question: `确定让${name}在 ${dateText(tomorrow)} 零点结束吗？`,
              button: '确认提前结束',
            }
          : action === 'CANCEL'
            ? { heading: '取消安排', question: `确定取消${name}的生效安排吗？`, button: '确认取消安排' }
            : publish
              ? {
                  heading: '预约发布',
                  question: `确认发布${name}吗？将于柏林时间 ${dateText(rule.startsOn)} ${rule.kind === 'SUPER' ? rule.settings.startTime ?? '00:00' : '零点'}生效，已结算的记录不变。`,
                  button: '确认发布',
                }
              : { heading: '查看版本', question: '', button: '' };
  async function execute() {
    await writer.send(
      {
        action,
        kind: rule.kind,
        ruleId: rule.id,
        revision: rule.revision,
        stamp: seriesStamp(config.rules, rule.series),
        stopBefore: action === 'STOP' ? tomorrow : undefined,
      },
      close,
    );
  }
  return (
    <Dialog title={heading} close={close} disabled={writer.busy}>
      <div className="lo-row">
        <strong>{name}</strong>
        <Flag>{ruleStatus(rule, config.day)}</Flag>
        <span>版本号 {rule.id}</span>
      </div>
      {publish ? <Diff rule={preview} config={config} /> : <RuleDetails rule={rule} config={config} />}
      {publish && (
        <>
          {!immediate && rule.kind !== 'SUPER' && <p>{dateText(rule.startsOn)} 零点生效</p>}
          {immediate && rule.status === 'PUBLISHED' && <p>原预约将同时取消。</p>}
          {rule.endsOn && rule.kind !== 'SUPER' && <p>{dateText(shiftDay(rule.endsOn, 1))} 零点恢复常规安排</p>}
          {rule.kind === 'RATE' && (
            <p className="lo-note">
              新比例只影响生效后的贡献，之前累计的额度保留。
              {rule.settings.percent === '0' && '生效后暂停新增返利额度，已有额度仍可使用。'}
            </p>
          )}
        </>
      )}
      {button && (
        <>
          <p>
            <strong>{question}</strong>
          </p>
          <Receipt writer={writer} />
          <div className="lo-row lo-end">
            <button type="button" onClick={close} disabled={writer.busy}>
              取消
            </button>
            <button
              type="button"
              className={action === 'DELETE' ? 'lo-delete' : action === 'STOP' ? 'lo-stop' : 'lo-primary'}
              disabled={writer.blocked}
              onClick={execute}
            >
              {button}
            </button>
          </div>
        </>
      )}
    </Dialog>
  );
}
function Current({
  rule,
  config,
  edit,
  go,
}: {
  rule: Rule;
  config: Configuration;
  edit: () => void;
  go: Props['go'];
}) {
  const { settings: s, kind } = rule;
  const active = config.rules.filter((r) => isEvent(r.kind) && ruleStatus(r, config.day) === '生效中');
  return (
    <section className="lo-panel lo-stack">
      <div className="lo-row lo-between">
        <div className="lo-row">
          <h2>{rule.name}</h2>
          <Flag>当前生效</Flag>
        </div>
        <button className="lo-primary" type="button" onClick={edit}>
          编辑规则
        </button>
      </div>
      {kind === 'REDEEM' && <RuleDetails rule={rule} config={config} />}
      {kind === 'BASE' && (
        <>
          <div className="lo-feature">
            <div>
              <span>每元基础分</span>
              <strong>{s.base} 分</strong>
            </div>
            <div>
              <p>每消费 1 元可获得的基础分，只用于点单和打赏。</p>
              <p>赠送余额支付的部分不计积分。</p>
            </div>
          </div>
          <h3>积分获取方式</h3>
          <Stats items={rewardKeys.map((key) => [rewardLabels[key], s.rewards?.[key] === false ? '关闭' : '开启'])} />
          <h3>消费 VIP 加成</h3>
          <p>VIP 加成只按基础分计算，不跟活动一起翻倍。</p>
          <dl className="lo-tiers">
            {s.vip?.map((rate, i) => (
              <div key={i}>
                <dt>{vipLabel(i)}</dt>
                <dd>{rate}%</dd>
              </div>
            ))}
          </dl>
        </>
      )}
      {kind === 'GIFT' && (
        <>
          <Stats
            items={[
              ['普通礼物倍率', s.ordinary + ' 倍'],
              ['平日专属打赏倍率', s.regular + ' 倍'],
            ]}
          />
          <p>专属打赏不用达到消费门槛。未绑定或由其他人打赏时，按普通礼物计算。</p>
          <div className="lo-row lo-between">
            <h3>活动日专属打赏倍率</h3>
            <button onClick={() => go(1)}>去活动管理</button>
          </div>
          {active.length ? (
            active.map((a) => (
              <div className="lo-row lo-between" key={a.id}>
                <span>
                  {a.name} · {dateRange(a)}
                </span>
                <strong>{a.settings.special} 倍</strong>
              </div>
            ))
          ) : (
            <p>暂无活动</p>
          )}
        </>
      )}
      {kind === 'RATE' && (
        <>
          <div className="lo-feature">
            <div>
              <span>当前比例</span>
              <strong>{s.percent}%</strong>
            </div>
            <div>
              <p>每位老板单独计算，剩余额度长期保留。</p>
              <p>优惠金额是老板少付的钱。公会付给陪玩和推荐人的金额超过券后支付时，超出的部分才是实际倒贴。</p>
            </div>
          </div>
        </>
      )}
    </section>
  );
}

export function RuleBoard(props: Props) {
  const { kind, config, writer, go } = props;
  const [selection, setSelection] = useState<Selection | null>(null);
  const [filter, setFilter] = useState('');
  const events = isEvent(kind);
  const superEvent = kind === 'SUPER';
  const shop = kind === 'PROMO' || kind === 'LIMIT';
  const rules = config.rules.filter((r) => (events ? isEvent(r.kind) : r.kind === kind));
  const current = rules.find((r) => ruleStatus(r, config.day) === '生效中');
  const visible = rules.filter((r) => !filter || ruleStatus(r, config.day) === filter);
  const close = () => setSelection(null);
  function select(action: KindAction, rule?: Rule) {
    writer.clear();
    if (action === 'COPY' && rule) {
      void writer.send({ action: 'SAVE', copy: true, kind: rule.kind, ruleId: rule.id, revision: rule.revision });
      return;
    }
    setSelection({ action, rule });
  }
  return (
    <>
      {!shop && !events && !superEvent && current && (
        <Current rule={current} config={config} edit={() => select('EDIT', current)} go={go} />
      )}
      <section className="lo-panel lo-stack">
        <div className="lo-row lo-between">
          <h3>
            {superEvent
              ? '超级积分抵扣'
              : events
              ? '活动管理'
              : kind === 'LIMIT'
                ? '每人限购'
                : kind === 'PROMO'
                  ? '限时折扣'
                  : kind === 'RATE'
                    ? '比例生效记录'
                    : '查看版本'}
          </h3>
          <div className="lo-row">
            <label className="lo-choice">
              状态
              <select value={filter} onChange={(e) => setFilter(e.target.value)}>
                <option value="">全部</option>
                {statuses.map((s) => (
                  <option key={s}>{s}</option>
                ))}
              </select>
            </label>
            {(events || shop || superEvent) && (
              <button className="lo-primary" onClick={() => select('NEW')}>
                {events || superEvent ? '新建活动' : kind === 'PROMO' ? '新建折扣' : '编辑规则'}
              </button>
            )}
          </div>
        </div>
        {events && <p>指定日期的活动优先。每笔消费按当时生效的规则发分。</p>}
        {!visible.length && <p>{events && !filter ? '暂无活动' : '没有符合条件的记录，请换个条件再试。'}</p>}
        {visible.map((r) => {
          const status = ruleStatus(r, config.day);
          const current = status === '生效中',
            draft = status === '草稿';
          const s = r.settings;
          return (
            <article className="lo-version lo-stack" key={r.id}>
              <div className="lo-row lo-between">
                <div className="lo-row">
                  <Flag>{status}</Flag>
                  <strong>{ruleTitle(r)}</strong>
                  <span>版本号 {r.id}</span>
                </div>
                <span>{dateRange(r)}</span>
              </div>
              {events && (
                <div className="lo-row lo-summary">
                  <span>{r.kind === 'WEEKLY' ? s.days?.map((d) => weekdays[d - 1]).join('、') : '指定日期'}</span>
                  <span>当天实付门槛 {s.gate} 元</span>
                  <span>达标后点单倍率 {s.order} 倍</span>
                  <span>活动日专属打赏倍率 {s.special} 倍</span>
                </div>
              )}
              {superEvent && (
                <div className="lo-row lo-summary">
                  <span>{s.monthly ? '每月最后 3 天' : '指定日期'}</span>
                  <span>{redemptionScopes[s.scope ?? 'ALL']}</span>
                  {!r.effectiveAt && <span>开始时间 {s.startTime ?? '00:00'}</span>}
                  {r.endsOn && !r.stopBefore && !r.supersededAt && <span>结束时间 {s.endTime ?? '23:59'}</span>}
                </div>
              )}
              {shop && (
                <div className="lo-row">
                  <span>{s.itemIds?.map((id) => itemLabel(config, id)).join('、')}</span>
                  {s.discount && <strong>{s.discount} 折</strong>}
                  {s.cycle && (
                    <strong>
                      {cycles[s.cycle]} {s.cap && s.cap + ' 件'}
                    </strong>
                  )}
                </div>
              )}
              {kind === 'RATE' && <strong>{s.percent}%</strong>}
              <div className="lo-row lo-actions">
                <div className="lo-row">
                  <button onClick={() => select('VIEW', r)}>查看版本</button>
                  {draft && <button onClick={() => select('EDIT', r)}>继续编辑</button>}
                  {(draft || status === '待生效') && (
                    <button className="lo-primary" onClick={() => select('NOW', r)}>立刻生效</button>
                  )}
                  {draft && r.startsOn > config.day && (
                    <button className="lo-primary" onClick={() => select('PUBLISH', r)}>
                      预约发布
                    </button>
                  )}
                  {status === '已取消' && <button onClick={() => select('HIDE', r)}>从列表移除</button>}
                  {status === '待生效' && <button onClick={() => select('CANCEL', r)}>取消安排</button>}
                  {current && (events || shop || superEvent) && <button onClick={() => select('EDIT', r)}>编辑规则</button>}
                  {needsName(r.kind) && (
                    <button disabled={writer.blocked} onClick={() => select('COPY', r)}>
                      复制为草稿
                    </button>
                  )}
                  {!draft && !current && <button onClick={() => select('RESTORE', r)}>恢复为草稿</button>}
                </div>
                {current && needsName(r.kind) && !r.stopBefore && (!r.lastDay || r.lastDay > config.day) && (
                  <button className="lo-stop" onClick={() => select('STOP', r)}>提前结束</button>
                )}
                {draft && <button className="lo-delete" onClick={() => select('DELETE', r)}>删除草稿</button>}
              </div>
            </article>
          );
        })}
      </section>
      {selection &&
        (selection.action === 'EDIT' || selection.action === 'NEW' ? (
          <Editor {...props} rule={selection.rule} close={close} />
        ) : (
          selection.rule && <Review {...props} rule={selection.rule} close={close} action={selection.action} />
        ))}
    </>
  );
}

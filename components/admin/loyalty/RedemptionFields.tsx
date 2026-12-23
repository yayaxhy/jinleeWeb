'use client';

import { useRef, useState } from 'react';
import { redemptionScopes, ruleStatus, type Configuration, type Settings } from '@/lib/loyalty-console';

// Match the quote's two-decimal truncation, even for repeating percentages.
function tierUplift(points: string, amount: string, rate?: number) {
  if (!rate || !/^[1-9]\d{0,8}$/.test(points) || !/^\d{1,15}(?:\.\d{1,2})?$/.test(amount)) return null;
  const [whole, fraction = ''] = amount.split('.');
  const cents = BigInt(whole + fraction.padEnd(2, '0'));
  if (!cents) return null;
  const gain = cents * BigInt(rate) * BigInt(100) / BigInt(points) - BigInt(10000);
  return gain <= BigInt(0) ? '0' : (String(gain / BigInt(100)) + '.' +
    String(gain % BigInt(100)).padStart(2, '0')).replace(/\.?0+$/, '');
}

export function RedemptionFields({
  config, settings, monthly, onMonthly, onEdit,
}: {
  config: Configuration;
  settings: Settings;
  monthly: boolean;
  onMonthly: (value: boolean) => void;
  onEdit: () => void;
}) {
  const defaults = config.rules.find(r => r.series === 'SUPER_MONTHLY' && r.status === 'PUBLISHED');
  const rate = config.rules.find(r => r.kind === 'REDEEM' && ruleStatus(r, config.day) === '生效中')?.settings.rate;
  const [rows, setRows] = useState(() => (settings.tiers ?? defaults?.settings.tiers ?? []).map(
    ([points, amount], key) => ({ key, points: String(points), amount }),
  ));
  const nextKey = useRef(rows.length);
  function update(key: number, field: 'points' | 'amount', value: string) {
    setRows(items => items.map(r => r.key === key ? { ...r, [field]: value } : r));
  }
  return (
    <>
      <div className="lo-grid">
        <label>活动类型
          <select value={monthly ? 'monthly' : 'dated'} onChange={e => onMonthly(e.target.value === 'monthly')}>
            <option value="monthly">每月最后 3 天</option>
            <option value="dated">指定日期</option>
          </select>
        </label>
        <label>适用范围
          <select name="scope" defaultValue={settings.scope ?? 'ALL'}>
            {Object.entries(redemptionScopes).map(([key, text]) => <option key={key} value={key}>{text}</option>)}
          </select>
        </label>
      </div>
      <div className="lo-row lo-between">
        <h3>档位管理</h3>
        <button type="button" onClick={() => {
          onEdit();
          setRows([...rows, { key: nextKey.current++, points: '', amount: '' }]);
        }}>添加档位</button>
      </div>
      <div className="lo-redemption-tiers">
        <div className="lo-tier-head" aria-hidden>
          <span>所需积分</span><span>抵扣金额</span><span>额外增值</span>
        </div>
        {rows.map(({ key, points, amount }) => {
          const uplift = tierUplift(points, amount, rate);
          return (
            <div key={key}>
              <input inputMode="numeric" aria-label="所需积分" name="points" autoComplete="off" value={points}
                onChange={e => update(key, 'points', e.target.value)} />
              <input inputMode="decimal" aria-label="抵扣金额" name="amount" autoComplete="off" value={amount}
                onChange={e => update(key, 'amount', e.target.value)} />
              <span>{uplift == null ? '—' : uplift + '%'}</span>
              <button type="button" className="lo-delete" disabled={rows.length === 1} onClick={() => {
                onEdit();
                setRows(rows.filter(r => r.key !== key));
              }}>删除档位</button>
            </div>
          );
        })}
      </div>
    </>
  );
}

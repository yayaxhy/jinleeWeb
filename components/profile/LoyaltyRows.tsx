'use client';

import { Fragment, useId, useState } from 'react';
import type { HistoryPage } from '@/lib/loyalty-history';

type Entry = HistoryPage['entries'][number];
const labels: Record<string,string> = {
  ORDER: '点单', GIFT: '打赏', CATCH_UP: '活动补分', DISCOUNT: '用券调整', REVERSAL: '撤销',
  SHOP: '商城兑换', VOICE: '语音奖励', CHAT: '聊天奖励', VIP: 'VIP 升级', FARM: '农场兑换',
  UPGRADE: '积分升级', MANUAL_ADD: '人工补发', MANUAL_DEBIT:'人工扣除', MANUAL_CORRECT:'人工更正',
};
const date = new Intl.DateTimeFormat('sv-SE',{timeZone: 'Europe/Berlin',year:'numeric',month:'2-digit',day:'2-digit'});
const time = new Intl.DateTimeFormat('en-GB',{timeZone: 'Europe/Berlin',hour:'2-digit',minute:'2-digit'});

function SourceDetail({detail}: {detail: NonNullable<Entry['detail']>}) {
  if (detail.kind === 'gift') return <>打赏给{detail.recipient} {detail.quantity} 个{detail.gift}，总金额：{detail.amount} 元</>;
  if (detail.kind === 'order') return <>点单 #{detail.number} · {detail.recipient}，总金额：{detail.amount} 元</>;
  return <>{detail.items.map(({itemName,quantity},i)=><div key={i}>商城兑换 · {itemName} × {quantity}</div>)}</>;
}

export function LoyaltyRows({rows}: {rows: Entry[]}) {
  const id = useId();
  const [expanded, setExpanded] = useState<number | null>(null);
  const amountClass = (value: string) => value.length > 10 ? 'text-[10px] sm:text-sm' : '';
  return (
    <tbody className="divide-y divide-black/5">
      {!rows.length && <tr><td colSpan={4} className="py-12 text-center text-stone-500">暂无积分明细</td></tr>}
      {rows.map((row, index) => {
        const target = `${id}-source-${index}`;
        const at = new Date(row.createdAt);
        const open = expanded === index;
        const label = labels[row.reason] ?? '其他调整';
        const positive = !row.delta.startsWith('-') && row.delta !== '0';
        return (
          <Fragment key={target}>
            <tr className={open ? 'bg-amber-50/40' : ''}>
              <td className="px-2 py-4 text-stone-600 sm:px-5">
                <time dateTime={row.createdAt} className="flex flex-wrap gap-x-2 tabular-nums">
                  <span>{date.format(at)}</span><span>{time.format(at)}</span>
                </time>
              </td>
              <td className="px-2 py-4 sm:px-5">
                {row.detail ? <a href={`#${target}`} aria-expanded={open} aria-controls={target}
                  className="inline-block rounded py-1 font-medium text-[#855a00] underline decoration-amber-600/60 underline-offset-4"
                  onClick={event=>{event.preventDefault();setExpanded(open ? null : index);}}>{label}</a> : label}
              </td>
              <td className={`${amountClass(row.delta)} break-all px-1 py-4 text-right font-medium tabular-nums sm:px-5 ${positive ? 'text-emerald-700' : row.delta==='0' ? '' : 'text-rose-700'}`}>
                {positive ? '+' : ''}{row.delta}
              </td>
              <td className={`${amountClass(row.balanceAfter)} break-all px-2 py-4 text-right tabular-nums sm:px-5`}>{row.balanceAfter}</td>
            </tr>
            {row.detail && <tr id={target} hidden={!open} className="bg-[#fff8e8]">
              <td colSpan={4} className="break-words px-4 py-4 leading-6 text-[#6a4e1a] sm:px-5">
                <SourceDetail detail={row.detail} />
              </td>
            </tr>}
          </Fragment>
        );
      })}
    </tbody>
  );
}

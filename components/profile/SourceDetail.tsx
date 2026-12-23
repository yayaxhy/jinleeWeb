import type { WalletDetail } from '@/lib/wallet-history';
import type { SourceDetail as Detail } from '@/lib/loyalty-history';

export function SourceDetail({ detail }: { detail: Detail | WalletDetail }) {
  if ('received' in detail && detail.received) {
    if (detail.kind === 'order') return <>接单 #{detail.number} · 老板：{detail.recipient}，总金额：{detail.amount} 元</>;
    return <>收到{detail.recipient} 打赏的 {detail.quantity} 个{detail.gift}，总金额：{detail.amount} 元</>;
  }
  if (detail.kind === 'gift') return <>打赏给{detail.recipient} {detail.quantity} 个{detail.gift}，总金额：{detail.amount} 元</>;
  if (detail.kind === 'order') return <>点单 #{detail.number} · {detail.recipient}，总金额：{detail.amount} 元</>;
  return <>{detail.items.map(({itemName, quantity}, i) => <div key={i}>商城兑换 · {itemName} × {quantity}</div>)}</>;
}

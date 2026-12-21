import { formatAmountDown2 } from './numberFormat';

const scale = BigInt(10000);

function pointUnits(value: string): bigint | null {
  const match = /^(-?)(\d+)(?:\.(\d{1,4}))?$/.exec(value);
  if (!match) return null;
  const units = BigInt(match[2]) * scale + BigInt((match[3] ?? '').padEnd(4, '0'));
  return match[1] ? -units : units;
}

function formatUnits(value: bigint): string {
  const magnitude = value < 0 ? -value : value;
  const whole = (magnitude / scale).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  const fraction = (magnitude % scale).toString().padStart(4, '0').replace(/0+$/, '').padEnd(2, '0');
  return `${value < 0 ? '-' : ''}${whole}.${fraction}`;
}

export function formatPointShopAmount(value: string | number): string {
  const units = pointUnits(String(value));
  if (units !== null) return formatUnits(units);
  const fallback = formatAmountDown2(value);
  return fallback === '—' ? '0.00' : fallback;
}

/** Both the stock and the per-cart ceiling include units already in the cart. */
export function pointShopQuantityLabel(maxQuantity: number, stock: number | null, inCart: number): string {
  const cartRoom = Math.min(99, stock ?? 99) - inCart;
  if (maxQuantity < cartRoom) return `限购 ${maxQuantity} 件`;
  return stock === null ? '不限量' : `库存 ${stock}`;
}

/** Display-only arithmetic; checkout always uses the server's wallet checks. */
export function pointShopShortfall(have: string, need: string): string | null {
  const owned = pointUnits(have);
  const required = pointUnits(need);
  if (owned === null || required === null || required <= owned) return null;
  return formatUnits(required - owned);
}

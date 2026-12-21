'use client';
import { SiteText, useSiteCopy } from "@/components/SiteCopyProvider";


import { useId, useMemo, useRef, useState } from 'react';
import { PointShopProductImage } from './PointShopProductImage';
import { PointShopDialog } from './PointShopDialog';
import { CustomVoucherDetails } from './CustomVoucherDetails';
import { formatPointShopAmount as fmt, pointShopQuantityLabel, pointShopShortfall } from '@/lib/point-shop-display';
import { formatAmountDown2 } from '@/lib/numberFormat';
import type { CustomVoucherRule } from '@/lib/custom-voucher';

type ItemView = {
  id: string;
  sku: string;
  name: string;
  description: string | null;
  imageUrl: string | null;
  pointsCost: string;
  stock: number | null;
  deliveryType: 'COUPON' | 'MANUAL' | 'BALANCE';
  balanceCreditAmount: string;
  isCustom?: boolean;
  maxQuantity: number;
  voucherRule: CustomVoucherRule | null;
  couponExpireDays: number | null;
};

type CartLineView = {
  itemId: string;
  sku: string;
  name: string;
  imageUrl: string | null;
  quantity: number;
  unitPoints: string;
  subtotalPoints: string;
  stock: number | null;
};

type CartView = {
  cartId: string;
  version: number;
  updatedAt: string;
  lines: CartLineView[];
  totalQuantity: number;
  totalPoints: string;
};

type DashboardView = {
  points: string;
  items: ItemView[];
  cart: CartView | null;
};

type PointShopClientProps = {
  initialData: DashboardView;
};

type NoticeLevel = 'info' | 'success' | 'error';

async function fetchPointShop(action?: string, payload?: Record<string, unknown>) {
  const resp = await fetch('/api/point-shop', {
    method: action ? 'POST' : 'GET',
    headers: action ? { 'Content-Type': 'application/json' } : undefined,
    body: action ? JSON.stringify({ action, ...(payload ?? {}) }) : undefined,
    cache: 'no-store',
  });
  const json = await resp.json().catch(() => ({}));
  if (!resp.ok) {
    throw new Error(typeof json?.error === 'string' ? json.error : 'request_failed');
  }
  return json;
}

export function PointShopClient({ initialData }: PointShopClientProps) {
  const siteCopy = useSiteCopy();
  const baseId = useId();
  const actionInFlight = useRef(false);
  const [data, setData] = useState<DashboardView>(initialData);
  const [loading, setLoading] = useState(false);
  const [qtyBySku, setQtyBySku] = useState<Record<string, number>>({});
  const [notice, setNotice] = useState<{ text: string; level: NoticeLevel; showBag?: boolean } | null>(null);
  const [cartOpen, setCartOpen] = useState(false);
  const [detailItem, setDetailItem] = useState<ItemView | null>(null);
  const [addedSku, setAddedSku] = useState<string | null>(null);

  const visibleItems = data.items.filter((item) => item.maxQuantity > 0 && (item.stock === null || item.stock > 0));
  const cart = data.cart;
  const cartCount = cart?.totalQuantity ?? 0;
  const shortfall = cart ? pointShopShortfall(data.points, cart.totalPoints) : null;
  const itemName = (sku: string) => data.items.find((item) => item.sku === sku)?.name
    ?? cart?.lines.find((line) => line.sku === sku)?.name ?? sku;

  const checkoutRequestKey = useMemo(() => {
    if (!cart) return '';
    return `web:${cart.cartId}:v${cart.version}`;
  }, [cart]);

  const refreshAll = async () => {
    const json = await fetchPointShop();
    if (!json?.ok || !json?.data || !Array.isArray(json.data.items)) throw new Error('request_failed');
    setData(json.data as DashboardView);
  };

  const runAction = async (runner: () => Promise<void>) => {
    if (actionInFlight.current) return;
    actionInFlight.current = true;
    setLoading(true);
    setNotice(null);
    setAddedSku(null);
    try {
      await runner();
    } catch (err) {
      setNotice({
        text: err instanceof Error ? siteCopy("site.components.profile.pointshopclient.09695714ae2f", {value1: String(err.message)}) : siteCopy("site.components.profile.pointshopclient.09e424b5e896"),
        level: 'error',
      });
    } finally {
      actionInFlight.current = false;
      setLoading(false);
    }
  };

  const handleAdd = async (sku: string, quantityOverride?: number) => {
    const product = data.items.find((item) => item.sku === sku);
    if (!product) return;
    const available = product.stock;
    const maximum = Math.min(product.maxQuantity, available ?? 99);
    const quantity = Math.max(1, Math.min(maximum, Math.trunc(quantityOverride ?? qtyBySku[sku] ?? 1)));
    await runAction(async () => {
      const json = await fetchPointShop('add', { sku, quantity, expectedPrice:product.pointsCost });
      const result = json?.result;
      if (result?.status === 'ok') {
        setData((current) => ({
          ...current,
          cart: result.cart,
          items: current.items.map((item) => item.sku === sku
            ? { ...item, maxQuantity: Math.max(0, item.maxQuantity - quantity) }
            : item),
        }));
        setAddedSku(sku);
        await refreshAll().catch(() => {});
        return;
      }
      if (result?.status === 'catalog_changed') {
        setNotice({text:'商品信息已更新，请刷新后重新选择。',level:'info'});
        return;
      }
      if (result?.status === 'item_not_found') {
        setNotice({ text: siteCopy("site.components.profile.pointshopclient.3dc9f31132aa", {value1: itemName(sku)}), level: 'error' });
        return;
      }
      if (result?.status === 'stock_insufficient') {
        setNotice({ text: siteCopy("site.components.profile.pointshopclient.116d1510706e", {value1: itemName(sku), value2: String(result.available)}), level: 'error' });
        return;
      }
      setNotice({ text: siteCopy("site.components.profile.pointshopclient.df7d93f9ee0c"), level: 'error' });
    });
  };

  const handleRemove = async (sku: string, quantity = 1) => {
    await runAction(async () => {
      const json = await fetchPointShop('remove', { sku, quantity });
      const result = json?.result;
      if (result?.status === 'ok' || result?.status === 'empty_cart') {
        setData((current) => ({ ...current, cart: result.status === 'empty_cart' ? null : result.cart }));
        await refreshAll().catch(() => {});
        setNotice({
          text: result?.status === 'ok' ? siteCopy("site.components.profile.pointshopclient.960c0f240ccd", {value1: String(sku), value2: String(quantity)}) : siteCopy("site.components.profile.pointshopclient.8e26c2e7c52a"),
          level: 'success',
        });
        return;
      }
      if (result?.status === 'item_not_in_cart') {
        setNotice({ text: siteCopy("site.components.profile.pointshopclient.c6665aa52b1d", {value1: itemName(sku)}), level: 'error' });
        return;
      }
      setNotice({ text: siteCopy("site.components.profile.pointshopclient.9b99ed53ec1f"), level: 'error' });
    });
  };

  const handleClear = async () => {
    await runAction(async () => {
      const json = await fetchPointShop('clear');
      const result = json?.result;
      if (result?.status === 'ok' || result?.status === 'empty_cart') setData((current) => ({ ...current, cart: null }));
      await refreshAll().catch(() => {});
      setNotice({
        text: result?.status === 'empty_cart' ? siteCopy("site.components.profile.pointshopclient.1ba7c9d6c4e4") : siteCopy("site.components.profile.pointshopclient.7851ec564e88"),
        level: 'success',
      });
    });
  };

  const handleCheckout = async () => {
    await runAction(async () => {
      const requestKey = checkoutRequestKey || undefined;
      const json = await fetchPointShop('checkout', { requestKey });
      const result = json?.result;

      if (result?.status === 'ok') {
        const purchased = new Map(cart?.lines.map((line) => [line.sku, line.quantity]) ?? []);
        setData((current) => ({ ...current, points: String(result.pointsAfter), cart: null,
          items: current.items.flatMap((item) => {
            const stock = item.stock === null ? null : Math.max(0, item.stock - (purchased.get(item.sku) ?? 0));
            return stock === 0 || item.maxQuantity <= 0 ? [] : [{ ...item, stock }];
          }),
        }));
        setCartOpen(false);
        const refreshed = await refreshAll().then(() => true, () => false);
        setNotice({
          text: refreshed ? siteCopy('site.components.profile.pointshopclient.c4faadbc5dde', {
            value1: fmt(result.totalPoints), value2: fmt(result.pointsBefore), value3: fmt(result.pointsAfter),
          })
            : '兑换已完成，页面刷新失败，请刷新页面查看。',
          level: 'success', showBag: true,
        });
        return;
      }

      if (result?.status === 'already_processed') {
        await refreshAll().catch(() => {});
        setNotice({
          text: siteCopy('site.components.profile.pointshopclient.30ee99e976d8', { value1: fmt(result.totalPoints) }),
          level: 'success',
        });
        return;
      }

      if (result?.status === 'catalog_changed') {
        const refreshed=await refreshAll().then(()=>true,()=>false);
        setNotice({text:refreshed?'商品信息已更新，购物车已刷新。本次未扣积分，请确认后重新兑换。':'本次未扣积分，请刷新页面后重新确认。',level:'info'});
        return;
      }

      if (result?.status === 'insufficient_points') {
        setData((current) => ({ ...current, points: String(result.have) }));
        setNotice({ text: siteCopy("site.components.profile.pointshopclient.2e1a9c303a14", {value1: String(fmt(result.have)), value2: String(fmt(result.need))}), level: 'error' });
        return;
      }

      if (result?.status === 'stock_insufficient') {
        await refreshAll();
        setNotice({ text: siteCopy("site.components.profile.pointshopclient.a4b1b51c2578", {value1: itemName(String(result.sku)), value2: String(result.available)}), level: 'error' });
        return;
      }

      if (result?.status === 'item_unavailable') {
        await refreshAll();
        setNotice({
          text: siteCopy("site.components.profile.pointshopclient.16be66c17c88", {value1: itemName(String(result.sku)), value2: String(result.reason === 'inactive' ? '已下架' : '不存在')}),
          level: 'error',
        });
        return;
      }

      if (result?.status === 'empty_cart') {
        setNotice({ text: siteCopy("site.components.profile.pointshopclient.f40408239b36"), level: 'error' });
        return;
      }

      setNotice({ text: siteCopy("site.components.profile.pointshopclient.c97a60a720e4"), level: 'error' });
    });
  };

  return (
    <div className="space-y-6 pb-24" aria-busy={loading}>
      <div className="rounded-3xl border border-black/5 bg-white p-6">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <p className="text-xs uppercase tracking-[0.35em] text-gray-500"><SiteText copyKey="site.components.profile.pointshopclient.9bbd961c3d40" /></p>
            <h1 className="text-3xl font-semibold tracking-wide"><SiteText copyKey="site.components.profile.pointshopclient.3b1b41c2da72" /></h1>
          </div>
          <div className="text-right">
            <p className="text-xs uppercase tracking-[0.35em] text-gray-500"><SiteText copyKey="site.components.profile.pointshopclient.97193dc22bdb" /></p>
            <p className="text-3xl font-mono text-[#c18400]">{fmt(data.points)}</p>
          </div>
        </div>
        <div className="mt-5 flex flex-wrap items-center justify-between gap-3 border-t border-black/5 pt-4">
          <p className="max-w-2xl text-sm leading-6 text-gray-600">选择商品加入购物车，确认后扣除积分。券类商品可在背包中查看和使用。</p>
          <a href="/profile/bag" className="shrink-0 rounded-full border border-[#e2c779] px-4 py-2 text-sm font-medium text-[#795700] hover:bg-[#fff6dc]">查看背包</a>
        </div>
      </div>

      <div className="rounded-3xl border border-black/5 bg-white p-6 space-y-4">
        <div className="flex items-center justify-between">
          <h2 className="text-xl font-semibold"><SiteText copyKey="site.components.profile.pointshopclient.34a42935aa7f" /></h2>
        </div>

        {visibleItems.length === 0 ? (
          <p className="text-sm text-gray-500"><SiteText copyKey="site.components.profile.pointshopclient.666a6bbbea9f" /></p>
        ) : (
          <div className="pb-1">
            <div className="grid grid-cols-[repeat(auto-fill,minmax(min(100%,300px),1fr))] gap-4">
              {visibleItems.map((item, index) => {
                const maxQty = Math.max(1, Math.min(item.maxQuantity, item.stock ?? 99));
                const inCart = cart?.lines.find((line) => line.itemId === item.id)?.quantity ?? 0;
                const qty = Math.min(qtyBySku[item.sku] ?? 1, maxQty);
                return (
                  <article key={item.id} aria-labelledby={`${baseId}-item-${index}`} className={`min-w-0 rounded-2xl border bg-white p-4 shadow-sm flex flex-col gap-4 border-black/10`}>
                    <PointShopProductImage imageUrl={item.imageUrl} />
                    <div className="min-w-0 space-y-2">
                        <h3 id={`${baseId}-item-${index}`} className="break-words text-lg font-semibold leading-7">{item.isCustom ? item.name : <SiteText namespace="site.components.profile.pointshopclient" value={item.name} />}</h3>
                        {item.voucherRule && <div className="space-y-2 rounded-xl bg-[#fff8e8] p-3 text-sm text-[#795700]">
                          <CustomVoucherDetails rule={item.voucherRule} />
                          <p className="text-xs leading-5">兑换后 {item.couponExpireDays ?? 30} 天内有效</p>
                        </div>}
                        {item.description ? (
                          <p className="line-clamp-2 break-words text-sm leading-6 text-gray-600">{item.isCustom ? item.description : <SiteText namespace="site.components.profile.pointshopclient" value={item.description} />}</p>
                        ) : null}
                        {(item.description || item.voucherRule) && <button type="button" onClick={() => setDetailItem(item)}
                          aria-describedby={`${baseId}-item-${index}`} className="rounded-md text-sm font-medium text-[#795700] underline decoration-[#c7b071] underline-offset-4 hover:text-black focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-[#c18400]">使用说明</button>}
                    </div>

                    <div className="mt-auto flex flex-wrap items-end justify-between gap-3 border-t border-black/5 pt-3">
                    <div className="min-w-0">
                      <p className="text-xs text-gray-500"><SiteText copyKey="site.components.profile.pointshopclient.421a8448a386" /></p>
                      <p className="break-all text-2xl font-mono text-[#a06b00]">{fmt(item.pointsCost)}</p>
                    </div>
                    <p className="text-xs text-gray-500">{pointShopQuantityLabel(item.maxQuantity, item.stock, inCart)}</p>
                  </div>

                    <div className="flex flex-wrap items-center justify-between gap-3 text-sm text-gray-600">
                      <p>
                        {item.deliveryType === 'COUPON' ? <SiteText copyKey="site.components.profile.pointshopclient.909e93a56cfc" /> : item.deliveryType === 'BALANCE' ? <SiteText copyKey="site.components.profile.pointshopclient.123a843287d7" values={{value1: formatAmountDown2(item.balanceCreditAmount)}} /> : <SiteText copyKey="site.components.profile.pointshopclient.4ca4e7dd9be3" />}
                      </p>
                    </div>

                  <div className="flex flex-wrap items-center gap-2">
                    <div className="inline-flex items-center rounded-full border border-black/10 bg-white">
                      <button
                        type="button"
                        onClick={() =>
                          setQtyBySku((prev) => ({
                            ...prev,
                            [item.sku]: Math.max(1, Math.min(prev[item.sku] ?? 1, maxQty) - 1),
                          }))
                        }
                        disabled={loading || qty <= 1}
                        className="h-10 w-10 rounded-l-full text-base text-gray-600 hover:bg-black/5 disabled:opacity-40"
                        aria-label={siteCopy("site.components.profile.pointshopclient.9174085b3b68", {value1: String(item.name)})}
                      >
                        -
                      </button>
                      <span className="inline-flex min-w-10 items-center justify-center px-2 text-sm font-medium">
                        {qty}
                      </span>
                      <button
                        type="button"
                        onClick={() =>
                          setQtyBySku((prev) => ({
                            ...prev,
                            [item.sku]: Math.min(maxQty, Math.min(prev[item.sku] ?? 1, maxQty) + 1),
                          }))
                        }
                        disabled={loading || qty >= maxQty}
                        className="h-10 w-10 rounded-r-full text-base text-gray-600 hover:bg-black/5 disabled:opacity-40"
                        aria-label={siteCopy("site.components.profile.pointshopclient.eb3fdec8421a", {value1: String(item.name)})}
                      >
                        +
                      </button>
                    </div>
                    <button
                      type="button"
                      onClick={() => handleAdd(item.sku)}
                      disabled={loading}
                      aria-describedby={`${baseId}-item-${index}`}
                      className="min-h-10 flex-1 rounded-full bg-[#f8c84a] px-4 py-2 text-sm font-semibold text-[#573d00] hover:bg-[#f5bd2e] disabled:bg-gray-100 disabled:text-gray-400"
                    ><SiteText copyKey="site.components.profile.pointshopclient.3501efacfe16" /></button>
                  </div>
                  <p className="min-h-5 text-xs text-emerald-700" role="status">{!cartOpen && addedSku === item.sku ? '已加入购物车' : ''}</p>
                </article>
                );
              })}
            </div>
          </div>
        )}
      </div>

      <button
        type="button"
        onClick={() => setCartOpen(true)}
        className="fixed bottom-6 right-6 z-40 inline-flex h-16 w-16 items-center justify-center rounded-full border border-[#f8c84a] bg-white shadow-[0_10px_30px_rgba(17,24,39,0.18)] hover:bg-[#f8c84a]/12"
        aria-label={siteCopy("site.components.profile.pointshopclient.7ffa5afcf672")}
      >
        <svg width="28" height="28" viewBox="0 0 24 24" fill="none" aria-hidden="true">
          <path d="M3 4h2l2.2 9.2a2 2 0 0 0 2 1.5h7.6a2 2 0 0 0 1.9-1.4L21 7H7" stroke="#c18400" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"/>
          <circle cx="10" cy="19" r="1.5" fill="#c18400"/>
          <circle cx="17" cy="19" r="1.5" fill="#c18400"/>
        </svg>
        {cartCount > 0 ? (
          <span className="absolute -right-1.5 -top-1.5 inline-flex min-w-6 items-center justify-center rounded-full bg-[#c18400] px-1.5 text-sm font-semibold text-white">
            {cartCount}
          </span>
        ) : null}
      </button>

      {cartOpen ? (
        <PointShopDialog onClose={() => setCartOpen(false)} labelledBy={`${baseId}-cart`} dismissible={!loading}
          className="my-0 mr-0 h-dvh max-h-dvh w-full max-w-xl rounded-r-none">
            <div className="flex min-h-full flex-col gap-4 p-4 sm:p-6">
              <div className="sticky top-0 z-10 flex items-center justify-between gap-3 border-b border-black/5 bg-white py-3">
                <h2 id={`${baseId}-cart`} className="text-2xl font-semibold"><SiteText copyKey="site.components.profile.pointshopclient.5c81c6bc5cc0" /></h2>
                <button
                  type="button"
                  disabled={loading}
                  onClick={() => setCartOpen(false)}
                  className="rounded-full border border-black/10 px-4 py-2 text-xs hover:bg-black/5"
                ><SiteText copyKey="site.components.profile.pointshopclient.6c14bd7f6f9e" /></button>
              </div>

              <p className="text-xs leading-5 text-gray-500">加入购物车不锁定库存，以结算时库存为准。</p>
              {addedSku && <p className="text-sm text-emerald-700" role="status">已加入购物车</p>}

              {!cart || cart.lines.length === 0 ? (
                <p className="text-sm text-gray-500"><SiteText copyKey="site.components.profile.pointshopclient.f0081e54c025" /></p>
              ) : (
                <div className="flex flex-1 flex-col gap-3">
              {cart.lines.map((line) => (
                <div key={`${line.itemId}-${line.sku}`} className="rounded-2xl border border-black/10 p-3">
                  <div className="flex items-center justify-between gap-3">
                    <div className="flex min-w-0 items-center gap-2">
                      {line.imageUrl && <div className="w-16 shrink-0"><PointShopProductImage imageUrl={line.imageUrl} className="[&_img]:p-1" /></div>}
                      <p className="break-words font-medium">{line.name}</p>
                    </div>
                    <div className="text-right">
                      <p className="font-mono">{fmt(line.subtotalPoints)}</p>
                    </div>
                  </div>
                  <div className="pt-2 flex items-center justify-between gap-3">
                    <div className="inline-flex items-center rounded-full border border-black/10 bg-white">
                      <button
                        type="button"
                        onClick={() => handleRemove(line.sku, 1)}
                        disabled={loading || line.quantity <= 1}
                        className="h-9 w-9 rounded-l-full text-base text-gray-600 hover:bg-black/5 disabled:opacity-40"
                        aria-label={siteCopy("site.components.profile.pointshopclient.9174085b3b68", {value1: String(line.name)})}
                      >
                        -
                      </button>
                      <span className="inline-flex min-w-10 items-center justify-center px-2 text-sm font-medium">
                        {line.quantity}
                      </span>
                      <button
                        type="button"
                        onClick={() => handleAdd(line.sku, 1)}
                        disabled={loading || !visibleItems.some(item => item.id === line.itemId) || line.quantity >= 99 || (line.stock !== null && line.quantity >= line.stock)}
                        className="h-9 w-9 rounded-r-full text-base text-gray-600 hover:bg-black/5 disabled:opacity-40"
                        aria-label={siteCopy("site.components.profile.pointshopclient.eb3fdec8421a", {value1: String(line.name)})}
                      >
                        +
                      </button>
                    </div>
                    <button
                      type="button"
                      onClick={() => handleRemove(line.sku, line.quantity)}
                      disabled={loading}
                      className="rounded-full border border-black/10 px-3 py-1 text-xs hover:bg-black/5 disabled:opacity-50"
                    ><SiteText copyKey="site.components.profile.pointshopclient.3755f56f2f83" /></button>
                  </div>
                </div>
              ))}

                  <div className="sticky bottom-0 mt-auto rounded-2xl border border-black/10 bg-white p-4 shadow-lg space-y-3">
                    <p className="text-sm text-gray-600"><SiteText copyKey="site.components.profile.pointshopclient.2de37a0fe64a" />{cart.totalQuantity}</p>
                    <p className="text-sm text-gray-600"><SiteText copyKey="site.components.profile.pointshopclient.6f893ef0ded8" />{fmt(cart.totalPoints)}</p>
                    {shortfall && <p className="text-sm font-medium text-rose-600" role="status">还差 {shortfall} 积分</p>}
                    <div className="grid grid-cols-2 gap-2">
                      <button
                        type="button"
                        onClick={handleClear}
                        disabled={loading}
                        className="rounded-full border border-black/10 px-4 py-2.5 text-sm hover:bg-black/5 disabled:opacity-50"
                      ><SiteText copyKey="site.components.profile.pointshopclient.9a76e2fe1418" /></button>
                      <button
                        type="button"
                        onClick={handleCheckout}
                        disabled={loading}
                        className="inline-flex items-center justify-center gap-2 rounded-full border border-[#f8c84a] px-4 py-2.5 text-sm font-semibold text-[#c18400] hover:bg-[#f8c84a]/12 disabled:opacity-50"
                      >{loading && <svg className="h-4 w-4 animate-spin" viewBox="0 0 24 24" fill="none" aria-hidden="true"><circle cx="12" cy="12" r="9" stroke="currentColor" strokeWidth="3" opacity="0.25" /><path d="M12 3a9 9 0 0 1 9 9" stroke="currentColor" strokeWidth="3" strokeLinecap="round" /></svg>}<SiteText copyKey="site.components.profile.pointshopclient.f1ddb585e4c8" /></button>
                    </div>
                  </div>
                </div>
              )}
            </div>
        </PointShopDialog>
      ) : null}

      {detailItem && <PointShopDialog onClose={() => setDetailItem(null)} labelledBy={`${baseId}-details`}>
        <div className="space-y-5 p-5 sm:p-6">
          <div className="flex items-center justify-between gap-3">
            <h2 id={`${baseId}-details`} className="text-lg font-semibold">使用说明</h2>
            <button type="button" onClick={() => setDetailItem(null)} className="rounded-full border border-black/10 px-4 py-2 text-sm hover:bg-black/5">关闭</button>
          </div>
          <p className="break-words text-xl font-semibold">{detailItem.isCustom ? detailItem.name : <SiteText namespace="site.components.profile.pointshopclient" value={detailItem.name} />}</p>
          {detailItem.voucherRule && <div className="space-y-3 rounded-2xl bg-[#fff8e8] p-4 text-sm leading-6 text-[#795700]">
            <CustomVoucherDetails rule={detailItem.voucherRule} showUsage />
            <p>兑换后 {detailItem.couponExpireDays ?? 30} 天内有效</p>
          </div>}
          {detailItem.description && <p className="whitespace-pre-wrap break-words text-sm leading-7 text-gray-600">{detailItem.isCustom ? detailItem.description : <SiteText namespace="site.components.profile.pointshopclient" value={detailItem.description} />}</p>}
        </div>
      </PointShopDialog>}

      {notice ? (
        <PointShopDialog onClose={() => setNotice(null)} labelledBy={`${baseId}-notice`} className="max-w-md">
          <div className="p-5">
            <h3 id={`${baseId}-notice`} className="text-base font-semibold text-[#171717]">
              {notice.level === 'success' ? <SiteText copyKey="site.components.profile.pointshopclient.3c5be5f2a106" /> : notice.level === 'error' ? <SiteText copyKey="site.components.profile.pointshopclient.09e424b5e896" /> : <SiteText copyKey="site.components.profile.pointshopclient.93564a7ced83" />}
            </h3>
            <p className="mt-3 text-sm leading-6 text-gray-700">{notice.text}</p>
            <div className="mt-5 flex flex-wrap justify-end gap-3">
              {notice.showBag && <a href="/profile/bag" className="rounded-full border border-black/10 px-5 py-2 text-sm text-gray-700 hover:bg-black/5">查看背包</a>}
              <button
                type="button"
                onClick={() => setNotice(null)}
                className="rounded-full border border-[#f8c84a] px-5 py-2 text-sm font-semibold text-[#c18400] hover:bg-[#f8c84a]/12"
              ><SiteText copyKey="site.components.profile.pointshopclient.b56d9ac6c5a0" /></button>
            </div>
          </div>
        </PointShopDialog>
      ) : null}
    </div>
  );
}

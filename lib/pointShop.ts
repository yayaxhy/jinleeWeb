import {
  CouponStatus,
  CouponType,
  PointShopCartStatus,
  PointShopDeliveryStatus,
  PointShopDeliveryType,
  PointShopOrderStatus,
  PointShopPointLedgerType,
  Prisma,
} from '@prisma/client';
import { prisma } from '@/lib/prisma';
import { applyDlmWalletDeltaTx, getDlmWalletSnapshotTx, lockDlmWalletForUpdateTx, type DlmWalletIdentity } from '@/lib/dlm-wallet';
import { loadShopTermsTx, maxQuantity, quoteListing, type ShopPreview } from './loyalty-shop';
import { tagPointsTx } from './loyalty-spend';
import { GIFT_NAME_BY_PRIZE_NAME } from '@/lib/voucherCatalog';
import { customVoucherRuleKey, parseCustomVoucherRule, type CustomVoucherRule } from '@/lib/custom-voucher';

const DEC = (value: Prisma.Decimal | number | string) =>
  value instanceof Prisma.Decimal ? value : new Prisma.Decimal(value);

const DEFAULT_COUPON_EXPIRE_DAYS = 30;
const MAX_CART_QTY_PER_ITEM = 99;
const MAX_CHECKOUT_RETRIES = 3;
const BLOCK_STACK_VOUCHER_SKUS = new Set(['BLOCK_STACK_VOUCHER']);

class CheckoutAbortError extends Error {
  result: CheckoutCartResult;

  constructor(result: CheckoutCartResult) {
    super(result.status);
    this.name = 'CheckoutAbortError';
    this.result = result;
  }
}

export type PointShopItemView = {
  id: string;
  sku: string;
  name: string;
  description: string | null;
  imageUrl: string | null;
  pointsCost: Prisma.Decimal;
  stock: number | null;
  deliveryType: PointShopDeliveryType;
  balanceCreditAmount: Prisma.Decimal | null;
  voucherRule: CustomVoucherRule | null;
  couponExpireDays: number | null;
  isCustom: boolean;
  maxQuantity: number;
};

export type PointShopCartLineView = {
  itemId: string;
  sku: string;
  name: string;
  imageUrl: string | null;
  quantity: number;
  unitPoints: Prisma.Decimal;
  subtotalPoints: Prisma.Decimal;
  stock: number | null;
};

export type PointShopCartView = {
  cartId: string;
  version: number;
  updatedAt: Date;
  lines: PointShopCartLineView[];
  totalQuantity: number;
  totalPoints: Prisma.Decimal;
};

export type PointShopDashboard = {
  points: Prisma.Decimal;
  items: PointShopItemView[];
  cart: PointShopCartView | null;
};

export type PointShopUserIdentity = DlmWalletIdentity;

export type AddCartItemResult =
  | { status: 'ok'; cart: PointShopCartView }
  | { status: 'item_not_found' }
  | { status: 'catalog_changed' }
  | { status: 'quantity_invalid' }
  | { status: 'stock_insufficient'; available: number };

export type RemoveCartItemResult =
  | { status: 'ok'; cart: PointShopCartView }
  | { status: 'empty_cart' }
  | { status: 'item_not_in_cart' }
  | { status: 'quantity_invalid' };

export type ClearCartResult =
  | { status: 'ok'; cart: PointShopCartView }
  | { status: 'empty_cart' };

export type CheckoutCartResult =
  | { status: 'catalog_changed'; requestKey: string }
  | {
      status: 'ok';
      requestKey: string;
      orderId: string;
      totalPoints: Prisma.Decimal;
      totalItems: number;
      deliveredItems: number;
      pendingItems: number;
      pointsBefore: Prisma.Decimal;
      pointsAfter: Prisma.Decimal;
    }
  | {
      status: 'already_processed';
      requestKey: string;
      orderId: string;
      totalPoints: Prisma.Decimal;
      totalItems: number;
    }
  | {
      status: 'empty_cart';
      requestKey: string;
    }
  | {
      status: 'insufficient_points';
      requestKey: string;
      have: Prisma.Decimal;
      need: Prisma.Decimal;
    }
  | {
      status: 'item_unavailable';
      requestKey: string;
      sku: string;
      reason: 'inactive' | 'missing';
    }
  | {
      status: 'stock_insufficient';
      requestKey: string;
      sku: string;
      available: number;
    };

const normalizeSku = (input: string) => input.trim().toUpperCase();
const isBlockStackVoucherSku = (sku: string) => BLOCK_STACK_VOUCHER_SKUS.has(normalizeSku(sku));
const isAutoDeliveredGiftVoucherPrize = (prizeName: string) => !!GIFT_NAME_BY_PRIZE_NAME[prizeName.trim()];

async function customGiftAvailableTx(tx: Prisma.TransactionClient, rule: CustomVoucherRule | null) {
  if (rule?.kind !== 'GIFT') return true;
  const gift = await tx.gift.findUnique({
    where: { GiftName: rule.giftName }, select: { active: true, staffOnlyGift: true, price: true },
  });
  return !!gift?.active && !gift.staffOnlyGift && !!gift.price?.gt(0);
}

const normalizeRequestKey = (input?: string | null) => {
  const value = (input ?? '').trim();
  if (!value) return null;
  return value.slice(0, 120);
};

const isRetryableTxError = (err: unknown) =>
  err instanceof Prisma.PrismaClientKnownRequestError && (
    err.code === 'P2034' ||
    // PostgreSQL serialization/deadlock failures from SELECT ... FOR UPDATE
    // surface as raw-query errors, not Prisma's model-write conflict code.
    (err.code === 'P2010' && (err.meta?.code === '40001' || err.meta?.code === '40P01'))
  );

async function withSerializableRetry<T>(fn: () => Promise<T>): Promise<T> {
  let attempt = 0;
  while (true) {
    attempt += 1;
    try {
      return await fn();
    } catch (err) {
      if (!isRetryableTxError(err) || attempt >= MAX_CHECKOUT_RETRIES) throw err;
    }
  }
}

async function getOrCreateOpenCartTx(tx: Prisma.TransactionClient, identity: PointShopUserIdentity) {
  const existing = await tx.pointShopCart.findFirst({
    where: { dlmId: identity.dlmId, status: PointShopCartStatus.OPEN },
    orderBy: { updatedAt: 'desc' },
  });
  if (existing) return existing;

  try {
    return await tx.pointShopCart.create({
      data: {
        discordUserId: identity.discordUserId ?? null,
        dlmId: identity.dlmId,
        status: PointShopCartStatus.OPEN,
        version: 1,
      },
    });
  } catch (error) {
    // The DB enforces one OPEN cart per user via partial unique index.
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
      const fallback = await tx.pointShopCart.findFirst({
        where: { dlmId: identity.dlmId, status: PointShopCartStatus.OPEN },
        orderBy: { updatedAt: 'desc' },
      });
      if (fallback) return fallback;
    }
    throw error;
  }
}

async function loadOpenCartViewTx(
  tx: Prisma.TransactionClient,
  identity: PointShopUserIdentity,
): Promise<PointShopCartView | null> {
  const cart = await tx.pointShopCart.findFirst({
    where: { dlmId: identity.dlmId, status: PointShopCartStatus.OPEN },
    orderBy: { updatedAt: 'desc' },
    include: {
      items: {
        orderBy: { createdAt: 'asc' },
        include: {
          item: {
            select: {
              id: true,
              sku: true,
              name: true,
              imageUrl: true,
              stock: true,
            },
          },
        },
      },
    },
  });

  if (!cart) return null;

  let totalPoints = DEC(0);
  let totalQuantity = 0;

  const lines: PointShopCartLineView[] = cart.items.map((line) => {
    const subtotalPoints = DEC(line.unitPoints).mul(line.quantity);
    totalPoints = totalPoints.add(subtotalPoints);
    totalQuantity += line.quantity;
    return {
      itemId: line.itemId,
      sku: line.item?.sku ?? line.itemId,
      name: line.voucherRuleSnapshot !== null ? line.itemNameSnapshot : line.item?.name ?? line.itemNameSnapshot,
      imageUrl: line.item?.imageUrl ?? null,
      quantity: line.quantity,
      unitPoints: DEC(line.unitPoints),
      subtotalPoints,
      stock: line.item?.stock ?? null,
    };
  });

  return {
    cartId: cart.id,
    version: cart.version,
    updatedAt: cart.updatedAt,
    lines,
    totalQuantity,
    totalPoints,
  };
}

async function getCurrentPointsTx(
  tx: Prisma.TransactionClient,
  identity: PointShopUserIdentity,
): Promise<Prisma.Decimal> {
  const row = await tx.dlmUser.findUnique({
    where: { dlmId: identity.dlmId },
    select: { loyaltyPoints: true },
  });
  return DEC(row?.loyaltyPoints ?? 0);
}

export async function getPointShopDashboard(identity: PointShopUserIdentity): Promise<PointShopDashboard> {
  return prisma.$transaction(async tx => {
    const {points,items,cart} = await shopViewTx(tx,identity);
    return {points,items,cart};
  }, {isolationLevel:Prisma.TransactionIsolationLevel.RepeatableRead});
}

// No creation of a cart or wallet here. Explanations are returned only to the
// admin preview. The public response is deliberately projected above.
export async function shopViewTx(tx:Prisma.TransactionClient,identity:PointShopUserIdentity, preview?:ShopPreview) {
    const hidden:{id:string;name:string;reasons:string[]}[]=[];
    const [points, items, cart, terms] = await Promise.all([
      getCurrentPointsTx(tx, identity),
      tx.pointShopItem.findMany({
        where: preview ? {} : {isActive:true},
        orderBy: [{ sortOrder: 'asc' }, { createdAt: 'asc' }],
        select: {
          id: true, isActive:true,
          allowAllUsers: true,
          createdAt: true,
          couponType: true,
          sku: true,
          name: true,
          description: true,
          imageUrl: true,
          pointsCost: true,
          stock: true,
          deliveryType: true,
          balanceCreditAmount: true,
          voucherRule: true,
          couponExpireDays: true,
        },
      }),
      loadOpenCartViewTx(tx, identity),
      loadShopTermsTx(tx, identity.dlmId,preview),
    ]);
    const quoted = items.map(item => ({item, quote: quoteListing(item, terms)}));
    let remaining = terms.remaining;
    for (const line of cart?.lines ?? []) {
      const quote = quoted.find(({item}) => item.id === line.itemId)?.quote;
      if (quote) remaining = remaining.sub(quote.hold.mul(line.quantity));
    }
    return {
      points,hidden,
      items: quoted.flatMap(({item, quote}) => {
        const inCart = cart?.lines.find(line => line.itemId === item.id)?.quantity ?? 0;
        const stock = Math.min(99,item.stock ?? 99);
        const cap = quote?.limit ?? 99;
        const budget = quote ? maxQuantity(remaining,quote.hold) : 0;
        const limit = Math.min(stock-inCart,cap-inCart,budget);
        if (!item.isActive || !quote || limit<=0) {
          if (preview) {
            const reasons:string[]=[];
            if (!item.isActive) reasons.push('已下架');
            if (!quote) reasons.push('商品暂不可兑');
            if (!stock) reasons.push('库存不足');
            if (!cap) reasons.push('已达到本期限购');
            if (inCart>0 && inCart>=Math.min(cap,stock)) reasons.push('已在购物车中');
            if (quote && !budget) reasons.push('可用额度不足');
            hidden.push({id:item.id,name:item.name,reasons});
          }
          return [];
        }
        return [{
          id: item.id, sku: item.sku, name: item.name, description: item.description, imageUrl: item.imageUrl,
          stock: item.stock, deliveryType: item.deliveryType, couponExpireDays: item.couponExpireDays,
          balanceCreditAmount: null, pointsCost: quote.price, maxQuantity: limit,
          voucherRule: parseCustomVoucherRule(item.voucherRule), isCustom: item.voucherRule !== null,
        }];
      }),
      cart,
    };
}

// Capture the limits the customer actually reviewed, including when a later
// stock change would still leave enough to fulfill the order. The cart view
// never returns this private token. A legacy open cart will require one refresh.
function checkoutSnapshot(
  item: { sku: string; stock: number | null; couponType: CouponType | null; deliveryType: PointShopDeliveryType },
  quote: NonNullable<ReturnType<typeof quoteListing>>,
  remaining: Prisma.Decimal,
) {
  const available = Math.min(quote.limit, item.stock ?? 99, maxQuantity(remaining, quote.hold));
  // Preserve the existing token for unchanged listings and detect switches
  // even when both policies happen to allow the same quantity.
  return JSON.stringify([item.sku, item.deliveryType, item.couponType, item.stock, quote.limit, available,
    ...(quote.budgetExempt ? [true] : [])]);
}

export async function addPointShopCartItem(params: {
  identity: PointShopUserIdentity;
  sku: string;
  quantity: number;
  expectedPrice?:string;
}): Promise<AddCartItemResult> {
  const sku = normalizeSku(params.sku);
  const quantity = Math.trunc(params.quantity);
  if (!sku || !Number.isInteger(quantity) || quantity <= 0 || quantity > MAX_CART_QTY_PER_ITEM) {
    return { status: 'quantity_invalid' };
  }

  return prisma.$transaction(async (tx) => {
    await lockDlmWalletForUpdateTx(tx, params.identity);
    const terms = await loadShopTermsTx(tx, params.identity.dlmId);
    const item = await tx.pointShopItem.findFirst({
      where: {
        isActive: true,
        sku: { equals: sku, mode: 'insensitive' },
      },
      select: {
        id: true,
        createdAt: true,
        allowAllUsers: true,
        couponType: true,
        deliveryType: true,
        sku: true,
        name: true,
        pointsCost: true,
        stock: true,
        voucherRule: true,
        couponExpireDays: true,
      },
    });
    if (!item) return { status: 'item_not_found' as const };
    const customRule = parseCustomVoucherRule(item.voucherRule);
    if (item.voucherRule !== null && !customRule) return { status: 'item_not_found' as const };
    if (!await customGiftAvailableTx(tx, customRule)) return { status: 'item_not_found' as const };

    const quote = quoteListing(item, terms);
    if (!quote || (params.expectedPrice!==undefined && params.expectedPrice!==quote.price.toString())) {
      return {status:'catalog_changed' as const};
    }
    const lines = await tx.pointShopCartItem.findMany({where:{cart:{dlmId:params.identity.dlmId,status:'OPEN'}}, include:{item:true}});
    let required = quote.hold.mul(quantity);
    for (const line of lines) {
      const previous = quoteListing(line.item, terms);
      if (!line.item.isActive) return {status:'item_not_found' as const};
      if (!previous || previous.limit < line.quantity || !previous.price.eq(line.unitPoints) ||
          line.itemNameSnapshot!==line.item.name || line.couponExpireDaysSnapshot!==line.item.couponExpireDays ||
          JSON.stringify(line.item.voucherRule)!==JSON.stringify(line.voucherRuleSnapshot)) return {status:'catalog_changed' as const};
      required = required.add(previous.hold.mul(line.quantity));
    }
    const nextQuantity = (lines.find(line => line.itemId === item.id)?.quantity ?? 0) + quantity;
    if (nextQuantity > MAX_CART_QTY_PER_ITEM) {
      return { status: 'quantity_invalid' as const };
    }

    if (item.stock !== null && nextQuantity > item.stock) {
      return { status: 'stock_insufficient' as const, available: item.stock };
    }

    if (required.gt(terms.remaining) || nextQuantity>quote.limit) return {status:'catalog_changed' as const};
    const availabilitySnapshot = checkoutSnapshot(item, quote, terms.remaining);
    const cart = await getOrCreateOpenCartTx(tx, params.identity);
    await tx.pointShopCartItem.upsert({
      where: {
        cartId_itemId: {
          cartId: cart.id,
          itemId: item.id,
        },
      },
      create: {
        cartId: cart.id,
        itemId: item.id,
        quantity,
        unitPoints: quote.price,
        availabilitySnapshot,
        itemNameSnapshot: item.name,
        voucherRuleSnapshot: customRule ?? Prisma.DbNull,
        couponExpireDaysSnapshot: item.couponExpireDays,
      },
      update: {
        quantity: { increment: quantity },
        unitPoints: quote.price,
        availabilitySnapshot,
        itemNameSnapshot: item.name,
        voucherRuleSnapshot: customRule ?? Prisma.DbNull,
        couponExpireDaysSnapshot: item.couponExpireDays,
      },
    });

    await tx.pointShopCart.update({
      where: { id: cart.id },
      data: { version: { increment: 1 } },
    });

    const view = await loadOpenCartViewTx(tx, params.identity);
    return { status: 'ok' as const, cart: view! };
  });
}

export async function removePointShopCartItem(params: {
  identity: PointShopUserIdentity;
  sku: string;
  quantity: number;
}): Promise<RemoveCartItemResult> {
  const sku = normalizeSku(params.sku);
  const quantity = Math.trunc(params.quantity);
  if (!sku || !Number.isInteger(quantity) || quantity <= 0) {
    return { status: 'quantity_invalid' };
  }

  return prisma.$transaction(async (tx) => {
    const cart = await tx.pointShopCart.findFirst({
      where: { dlmId: params.identity.dlmId, status: PointShopCartStatus.OPEN },
      orderBy: { updatedAt: 'desc' },
      select: { id: true },
    });

    if (!cart) return { status: 'empty_cart' as const };

    const line = await tx.pointShopCartItem.findFirst({
      where: {
        cartId: cart.id,
        item: {
          sku: { equals: sku, mode: 'insensitive' },
        },
      },
      select: { id: true, quantity: true },
    });

    if (!line) return { status: 'item_not_in_cart' as const };

    if (quantity >= line.quantity) {
      await tx.pointShopCartItem.delete({ where: { id: line.id } });
    } else {
      await tx.pointShopCartItem.update({
        where: { id: line.id },
        data: { quantity: { decrement: quantity } },
      });
    }

    await tx.pointShopCart.update({
      where: { id: cart.id },
      data: { version: { increment: 1 } },
    });

    const view = await loadOpenCartViewTx(tx, params.identity);
    if (!view) return { status: 'empty_cart' as const };
    return { status: 'ok' as const, cart: view };
  });
}

export async function clearPointShopCart(identity: PointShopUserIdentity): Promise<ClearCartResult> {
  return prisma.$transaction(async (tx) => {
    const cart = await tx.pointShopCart.findFirst({
      where: { dlmId: identity.dlmId, status: PointShopCartStatus.OPEN },
      orderBy: { updatedAt: 'desc' },
      select: { id: true, version: true },
    });

    if (!cart) return { status: 'empty_cart' as const };

    await tx.pointShopCartItem.deleteMany({ where: { cartId: cart.id } });
    const updated = await tx.pointShopCart.update({
      where: { id: cart.id },
      data: { version: { increment: 1 } },
      select: { id: true, version: true, updatedAt: true },
    });

    return {
      status: 'ok' as const,
      cart: {
        cartId: updated.id,
        version: updated.version,
        updatedAt: updated.updatedAt,
        lines: [],
        totalQuantity: 0,
        totalPoints: DEC(0),
      },
    };
  });
}

export async function deliverPointShopOrderItemTx(
  tx: Prisma.TransactionClient,
  params: {
    orderId: string;
    orderItemId: string;
    subsidyHold: Prisma.Decimal;
    budgetExempt: boolean;
    itemSku: string;
    itemName: string;
    owner: PointShopUserIdentity;
    quantity: number;
    unitPoints: Prisma.Decimal;
    subtotalPoints: Prisma.Decimal;
    deliveryType: PointShopDeliveryType;
    couponType: CouponType | null;
    couponExpireDays: number | null;
    balanceCreditAmount: Prisma.Decimal | null;
    voucherRuleSnapshot: Prisma.JsonValue | null;
  },
) {
  const {
    orderId,
    orderItemId,
    itemSku,
    itemName,
    owner,
    quantity,
    unitPoints,
    subtotalPoints,
    deliveryType,
    couponType,
    couponExpireDays,
    voucherRuleSnapshot,
  } = params;

  const customRule = parseCustomVoucherRule(voucherRuleSnapshot);
  if (voucherRuleSnapshot !== null && !customRule) throw new Error('invalid_custom_voucher_rule');

  if (isBlockStackVoucherSku(itemSku)) {
    const days = couponExpireDays && couponExpireDays > 0 ? couponExpireDays : DEFAULT_COUPON_EXPIRE_DAYS;
    const issuedAt = new Date();
    const expiresAt = new Date(issuedAt.getTime() + days * 24 * 60 * 60 * 1000);

    await tx.pointShopGrant.createMany({
      data: Array.from({ length: quantity }, () => ({
        orderId,
        orderItemId,
        discordUserId: owner.discordUserId ?? null,
        dlmId: owner.dlmId,
        deliveryType: PointShopDeliveryType.COUPON,
        itemSku,
        itemName,
        quantity: 1,
        subsidyHold: params.subsidyHold,
        budgetExempt: params.budgetExempt,
        unitPoints,
        subtotalPoints: unitPoints,
        deliveryStatus: PointShopDeliveryStatus.DELIVERED,
        deliveryNote: '自动发放（积木游戏代金券）',
        couponType: CouponType.BLOCK_STACK_VOUCHER,
        couponStatus: CouponStatus.ACTIVE,
        issuedAt,
        expiresAt,
      })),
    });

    await tx.pointShopOrderItem.update({
      where: { id: orderItemId },
      data: {
        deliveryStatus: PointShopDeliveryStatus.DELIVERED,
        deliveryNote: `自动发放 ${quantity} 张（积木游戏代金券）`,
      },
    });
    return;
  }

  if (deliveryType === PointShopDeliveryType.COUPON && (couponType || customRule)) {
    const days = couponExpireDays && couponExpireDays > 0 ? couponExpireDays : DEFAULT_COUPON_EXPIRE_DAYS;
    const expiresAt = new Date(Date.now() + days * 24 * 60 * 60 * 1000);

    await tx.pointShopGrant.createMany({
      data: Array.from({ length: quantity }, () => ({
        orderId,
        orderItemId,
        discordUserId: owner.discordUserId ?? null,
        dlmId: owner.dlmId,
        deliveryType: PointShopDeliveryType.COUPON,
        itemSku,
        itemName,
        quantity: 1,
        subsidyHold: params.subsidyHold,
        budgetExempt: params.budgetExempt,
        unitPoints,
        subtotalPoints: unitPoints,
        deliveryStatus: PointShopDeliveryStatus.DELIVERED,
        deliveryNote: '自动发放（积分商城券）',
        couponType: customRule ? null : couponType,
        voucherRuleSnapshot: customRule ?? Prisma.DbNull,
        couponStatus: CouponStatus.ACTIVE,
        issuedAt: new Date(),
        expiresAt,
      })),
    });

    await tx.pointShopOrderItem.update({
      where: { id: orderItemId },
      data: {
        deliveryStatus: PointShopDeliveryStatus.DELIVERED,
        deliveryNote: `自动发放 ${quantity} 张（积分商城券）`,
      },
    });
    return;
  }

  if (deliveryType === PointShopDeliveryType.COUPON && isAutoDeliveredGiftVoucherPrize(itemName)) {
    const days = couponExpireDays && couponExpireDays > 0 ? couponExpireDays : DEFAULT_COUPON_EXPIRE_DAYS;
    const issuedAt = new Date();
    const expiresAt = new Date(issuedAt.getTime() + days * 24 * 60 * 60 * 1000);

    await tx.pointShopGrant.createMany({
      data: Array.from({ length: quantity }, () => ({
        orderId,
        orderItemId,
        discordUserId: owner.discordUserId ?? null,
        dlmId: owner.dlmId,
        deliveryType: PointShopDeliveryType.COUPON,
        itemSku,
        itemName,
        quantity: 1,
        subsidyHold: params.subsidyHold,
        budgetExempt: params.budgetExempt,
        unitPoints,
        subtotalPoints: unitPoints,
        deliveryStatus: PointShopDeliveryStatus.DELIVERED,
        deliveryNote: '自动发放（积分商城礼物券）',
        couponStatus: CouponStatus.ACTIVE,
        issuedAt,
        expiresAt,
      })),
    });

    await tx.pointShopOrderItem.update({
      where: { id: orderItemId },
      data: {
        deliveryStatus: PointShopDeliveryStatus.DELIVERED,
        deliveryNote: `自动发放 ${quantity} 张（积分商城礼物券）`,
      },
    });
    return;
  }

  if (deliveryType === PointShopDeliveryType.COUPON) {
    // Even a corrupt legacy line cannot leave a charge with a failed grant.
    throw new Error('unconfigured_shop_voucher');
  }

  if (deliveryType === PointShopDeliveryType.BALANCE) throw new Error('balance_redemption_disabled');

  await tx.pointShopGrant.create({
    data: {
      orderId,
      orderItemId,
      discordUserId: owner.discordUserId ?? null,
      dlmId: owner.dlmId,
      deliveryType,
      itemSku,
      itemName,
      quantity,
      unitPoints,
      subtotalPoints,
      deliveryStatus: PointShopDeliveryStatus.PENDING,
      budgetExempt: params.budgetExempt,
      deliveryNote: '需人工发放',
      issuedAt: new Date(),
    },
  });

  await tx.pointShopOrderItem.update({
    where: { id: orderItemId },
    data: {
      deliveryStatus: PointShopDeliveryStatus.PENDING,
      deliveryNote: '需人工发放',
    },
  });
}

export async function checkoutPointShopCart(params: {
  identity: PointShopUserIdentity;
  requestKey?: string | null;
}): Promise<CheckoutCartResult> {
  try {
    return await withSerializableRetry(() =>
      prisma.$transaction(async (tx) => {
      await lockDlmWalletForUpdateTx(tx, params.identity);
      const cartRows = await tx.$queryRaw<Array<{ id: string; version: number }>>(
        Prisma.sql`
          SELECT "id", "version"
          FROM "PointShopCart"
          WHERE "dlmId" = ${params.identity.dlmId}
            AND "status" = 'OPEN'
          ORDER BY "updatedAt" DESC
          LIMIT 1
          FOR UPDATE
        `,
      );

      const cart = cartRows[0];
      const requestKey = normalizeRequestKey(params.requestKey) ?? `auto:${cart?.id ?? 'none'}:v${cart?.version ?? 0}`;

      // A successful checkout closes the original cart. Check the receipt
      // first, including when the caller lost the previous response.
      const existing = await tx.pointShopOrder.findFirst({
        where: {
          dlmId: params.identity.dlmId,
          requestKey,
        },
        select: {
          id: true, status:true,
          totalPoints: true,
          totalItems: true,
        },
      });

      if (existing?.status==='SUCCESS') {
        return {
          status: 'already_processed' as const,
          requestKey,
          orderId: existing.id,
          totalPoints: existing.totalPoints,
          totalItems: existing.totalItems,
        };
      }

      if (!cart) return { status:'empty_cart' as const,requestKey };
      if (existing) {
        await tx.pointShopCart.update({where:{id:cart.id},data:{version:{increment:1}}});
        return {status:'catalog_changed' as const,requestKey};
      }
      const lines = await tx.pointShopCartItem.findMany({
        where: { cartId: cart.id },
        include: {
          item: {
            select: {
              id: true,
              createdAt: true,
              sku: true,
              name: true,
              isActive: true,
              allowAllUsers: true,
              stock: true,
              deliveryType: true,
              couponType: true,
              couponExpireDays: true,
              balanceCreditAmount: true,
              voucherRule: true,
              pointsCost: true,
            },
          },
        },
        orderBy: { createdAt: 'asc' },
      });

      if (!lines.length) {
        return { status: 'empty_cart' as const, requestKey };
      }

      // A stale tab may refer to a different cart with the same version.
      // Only the cart and version the customer reviewed can be charged.
      if (requestKey.startsWith('web:') && requestKey !== `web:${cart.id}:v${cart.version}`) {
        return { status: 'catalog_changed' as const, requestKey };
      }
      const terms = await loadShopTermsTx(tx, params.identity.dlmId);
      let remaining = terms.remaining;
      let catalogChanged = false;
      const quotes = new Map<string, NonNullable<ReturnType<typeof quoteListing>>>();
      for (const line of lines) {
        const item = line.item;
        if (!item?.isActive) continue;
        if (item.stock !== null && item.stock < line.quantity) {
          throw new CheckoutAbortError({status: 'stock_insufficient', requestKey, sku:item.sku, available:item.stock});
        }
        const configured = parseCustomVoucherRule(item.voucherRule);
        if (configured?.kind === 'GIFT' && !terms.giftPrices.has(configured.giftName)) {
          return {status: 'item_unavailable' as const, requestKey, sku: item.sku, reason: 'inactive' as const};
        }
        const quote = quoteListing(item, terms);
        const allowed = quote ? Math.min(quote.limit,maxQuantity(remaining,quote.hold)) : 0;
        if (!quote || !allowed) {
          await tx.pointShopCartItem.delete({where: {id: line.id}});
          catalogChanged = true;
          continue;
        }
        const qty = Math.min(allowed, line.quantity);
        remaining = remaining.sub(quote.hold.mul(qty));
        quotes.set(line.itemId, quote);
        const rule = parseCustomVoucherRule(item.voucherRule);
        const snapshot = parseCustomVoucherRule(line.voucherRuleSnapshot);
        const ruleChanged = (rule ? customVoucherRuleKey(rule) : null) !== (snapshot ? customVoucherRuleKey(snapshot) : null);
        const availabilitySnapshot = checkoutSnapshot(item, quote, terms.remaining);
        if (qty !== line.quantity || ruleChanged || line.availabilitySnapshot !== availabilitySnapshot ||
            !DEC(line.unitPoints).eq(quote.price) ||
            line.itemNameSnapshot !== item.name || line.couponExpireDaysSnapshot !== item.couponExpireDays) {
          await tx.pointShopCartItem.update({ where: { id: line.id }, data: {
            unitPoints: quote.price, quantity: qty, availabilitySnapshot, itemNameSnapshot: item.name,
            voucherRuleSnapshot: rule ?? Prisma.DbNull, couponExpireDaysSnapshot: item.couponExpireDays,
          } });
          catalogChanged = true;
        }
      }
      if (catalogChanged) {
        await tx.pointShopCart.update({ where: { id: cart.id }, data: { version: { increment: 1 } } });
        return { status: 'catalog_changed' as const, requestKey };
      }

      let totalPoints = DEC(0);
      let totalItems = 0;
      for (const line of lines) {
        const item = line.item;
        if (!item) {
          return {
            status: 'item_unavailable' as const,
            requestKey,
            sku: line.itemId,
            reason: 'missing' as const,
          };
        }
        if (!item.isActive) {
          return {
            status: 'item_unavailable' as const,
            requestKey,
            sku: item.sku,
            reason: 'inactive' as const,
          };
        }
        // A custom grant must never fall through to the legacy name-based path.
        if ((line.voucherRuleSnapshot !== null && !parseCustomVoucherRule(line.voucherRuleSnapshot)) ||
            (item.voucherRule !== null && line.voucherRuleSnapshot === null)) {
          throw new Error('invalid_custom_voucher_rule');
        }
        if (!await customGiftAvailableTx(tx, parseCustomVoucherRule(line.voucherRuleSnapshot))) {
          return { status: 'item_unavailable' as const, requestKey, sku: item.sku, reason: 'inactive' as const };
        }

        totalPoints = totalPoints.add(DEC(line.unitPoints).mul(line.quantity));
        totalItems += line.quantity;
      }

      const walletBefore = await getDlmWalletSnapshotTx(tx, params.identity);
      const pointsBefore = DEC(walletBefore.loyaltyPoints);

      if (pointsBefore.lt(totalPoints)) {
        return {
          status: 'insufficient_points' as const,
          requestKey,
          have: pointsBefore,
          need: totalPoints,
        };
      }

      for (const line of lines) {
        const item = line.item;
        if (!item) {
          return {
            status: 'item_unavailable' as const,
            requestKey,
            sku: line.itemId,
            reason: 'missing' as const,
          };
        }

        if (item.stock === null) continue;

        const reserved = await tx.pointShopItem.updateMany({
          where: {
            id: item.id,
            isActive: true,
            stock: { gte: line.quantity },
          },
          data: {
            stock: { decrement: line.quantity },
          },
        });

        if (reserved.count === 0) {
          const latest = await tx.pointShopItem.findUnique({
            where: { id: item.id },
            select: { stock: true, sku: true, isActive: true },
          });
          if (!latest?.isActive) {
            throw new CheckoutAbortError({
              status: 'item_unavailable' as const,
              requestKey,
              sku: latest?.sku ?? item.sku,
              reason: 'inactive' as const,
            });
          }
          throw new CheckoutAbortError({
            status: 'stock_insufficient' as const,
            requestKey,
            sku: latest?.sku ?? item.sku,
            available: latest?.stock ?? 0,
          });
        }
      }

      const pointsAfter = pointsBefore.sub(totalPoints);
      await tagPointsTx(tx, 'SHOP', cart.id);
      await applyDlmWalletDeltaTx(tx, {
        dlmId: params.identity.dlmId,
        discordUserId: params.identity.discordUserId ?? null,
        loyaltyPointsDelta: totalPoints.negated(),
      });

      const order = await tx.pointShopOrder.create({
        data: {
          discordUserId: params.identity.discordUserId ?? null,
          dlmId: params.identity.dlmId,
          cartId: cart.id,
          requestKey,
          status: PointShopOrderStatus.SUCCESS,
          totalPoints,
          totalItems,
        },
        select: { id: true },
      });

      await tx.pointShopPointLedger.create({
        data: {
          discordUserId: params.identity.discordUserId ?? null,
          dlmId: params.identity.dlmId,
          orderId: order.id,
          ledgerType: PointShopPointLedgerType.DEBIT,
          deltaPoints: totalPoints,
          balanceBefore: pointsBefore,
          balanceAfter: pointsAfter,
          reason: '积分商城兑换',
        },
      });

      const createdItems = await Promise.all(
        lines.map((line) =>
          tx.pointShopOrderItem.create({
            data: {
              orderId: order.id,
              itemId: line.itemId,
              itemSku: line.item?.sku ?? line.itemId,
              itemName: line.voucherRuleSnapshot !== null ? line.itemNameSnapshot : line.item?.name ?? line.itemNameSnapshot,
              voucherRuleSnapshot: line.voucherRuleSnapshot ?? Prisma.DbNull,
              couponExpireDaysSnapshot: line.couponExpireDaysSnapshot,
              unitPoints: line.unitPoints,
              quantity: line.quantity,
              subtotalPoints: DEC(line.unitPoints).mul(line.quantity),
              deliveryStatus: PointShopDeliveryStatus.PENDING,
            },
            include: {
              item: {
                select: {
                  deliveryType: true,
                  couponType: true,
                  couponExpireDays: true,
                  balanceCreditAmount: true,
                },
              },
            },
          }),
        ),
      );

      for (const item of createdItems) {
        const quote = item.itemId ? quotes.get(item.itemId) : undefined;
        if (!quote) throw new Error('missing_shop_quote');
        await deliverPointShopOrderItemTx(tx, {
          orderId: order.id,
          orderItemId: item.id,
          subsidyHold: quote.hold,
          budgetExempt: quote.budgetExempt,
          itemSku: item.itemSku,
          itemName: item.itemName,
          owner: params.identity,
          quantity: item.quantity,
          unitPoints: DEC(item.unitPoints),
          subtotalPoints: DEC(item.subtotalPoints),
          deliveryType: item.voucherRuleSnapshot !== null ? PointShopDeliveryType.COUPON : item.item?.deliveryType ?? PointShopDeliveryType.MANUAL,
          couponType: item.item?.couponType ?? null,
          couponExpireDays: item.voucherRuleSnapshot !== null ? item.couponExpireDaysSnapshot : item.item?.couponExpireDays ?? null,
          balanceCreditAmount: item.item?.balanceCreditAmount ?? null,
          voucherRuleSnapshot: item.voucherRuleSnapshot,
        });
      }

      await tx.pointShopCart.update({
        where: { id: cart.id },
        data: {
          status: PointShopCartStatus.CHECKED_OUT,
          checkedOutAt: new Date(),
          version: { increment: 1 },
        },
      });

      const deliveredItems = await tx.pointShopOrderItem.count({
        where: { orderId: order.id, deliveryStatus: PointShopDeliveryStatus.DELIVERED },
      });
      const pendingItems = await tx.pointShopOrderItem.count({
        where: { orderId: order.id, deliveryStatus: PointShopDeliveryStatus.PENDING },
      });

      return {
        status: 'ok' as const,
        requestKey,
        orderId: order.id,
        totalPoints,
        totalItems,
        deliveredItems,
        pendingItems,
        pointsBefore,
        pointsAfter,
      };
      }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable }),
    );
  } catch (error) {
    if (error instanceof CheckoutAbortError) {
      return error.result;
    }
    throw error;
  }
}

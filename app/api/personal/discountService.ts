import { CouponStatus, CouponType, LotteryStatus, OrderStatus, PointShopDeliveryType, Prisma } from '@prisma/client';
import type { Prisma as PrismaNamespace } from '@prisma/client';
import { prisma } from '@/lib/prisma';
import { applyDlmWalletDeltaTx, getDlmWalletSnapshotTx, lockDlmWalletForUpdateTx } from '@/lib/dlm-wallet';
import { recordWalletTransaction } from '@/lib/wallet-ledger-write';
import type { WalletLedgerMetadata } from '@/lib/wallet-ledger';
import { NEW_ENTITY_OPERATIONS_STARTED_AT, newEntityOnlyTime } from '@/lib/operating-entity-cutover';
import { tryApplyCustomOrderDiscount } from '@/lib/custom-voucher-order';
import { orderDiscountFunding } from '@/lib/order-discount-funding';
import { discountSpendPointsTx } from '@/lib/loyalty-spend';
import { verifyFundedOrderPaymentTx } from '@/lib/funded-order-discount';
import { COUPON_VOUCHER_META } from '@/lib/voucherCatalog';

export type DiscountKind = 'coupon' | 'lottery';

export type ApplyDiscountResult =
  | {
      status: 'applied';
      kind: DiscountKind;
      consumeAmount: Prisma.Decimal;
      couponId?: string;
      lotteryId?: string;
    }
  | { status: 'order_not_found' }
  | { status: 'legacy_order' }
  | { status: 'not_order_host' }
  | { status: 'order_not_ended' }
  | { status: 'order_reverted' }
  | { status: 'already_used' }
  | { status: 'points_already_redeemed' | 'coupon_points_spent' }
  | { status: 'no_coupon' }
  | { status: 'no_lottery' }
  | { status: 'no_fee' }
  | { status: 'insufficient_data' };

// Helpers (localized to avoid missing cross-repo deps)
const round2 = (value: Prisma.Decimal) => new Prisma.Decimal(value.toFixed(2));
const PRIZE_NAMES = {
  DISCOUNT_80: '8折券',
  DISCOUNT_70: '7折券',
  DISCOUNT_90_LOTTERY: '特殊9折券',
} as const;
const LEGACY_DISCOUNT_90_NAME = '特殊九折券';
const DISCOUNT_PRIZE_CONFIG: Record<string, { rate: Prisma.Decimal; cap: Prisma.Decimal }> = {
  [PRIZE_NAMES.DISCOUNT_70]: { rate: new Prisma.Decimal(0.3), cap: new Prisma.Decimal(150) },
  [PRIZE_NAMES.DISCOUNT_80]: { rate: new Prisma.Decimal(0.2), cap: new Prisma.Decimal(100) },
  [PRIZE_NAMES.DISCOUNT_90_LOTTERY]: { rate: new Prisma.Decimal(0.1), cap: new Prisma.Decimal(50) },
  [LEGACY_DISCOUNT_90_NAME]: { rate: new Prisma.Decimal(0.1), cap: new Prisma.Decimal(50) },
};

const suppressRechargeNotifications = async (_tx: PrismaNamespace.TransactionClient) => {
  // No-op placeholder; keep signature for compatibility.
  void _tx;
};

const recordIndividualTransaction = async (
  tx: PrismaNamespace.TransactionClient,
  data: {
    dlmId: string;
    discordId?: string | null;
    thirdPartydiscordId: string;
    balanceBefore: Prisma.Decimal;
    amountChange: Prisma.Decimal;
    balanceAfter: Prisma.Decimal;
    typeOfTransaction: string;
    timeCreatedAt: Date;
  },
  metadata?: WalletLedgerMetadata,
) => {
  return recordWalletTransaction(tx, {
      discordId: data.discordId ?? null,
      dlmId: data.dlmId,
      thirdPartydiscordId: data.thirdPartydiscordId,
      balanceBefore: data.balanceBefore,
      amountChange: data.amountChange,
      balanceAfter: data.balanceAfter,
      typeOfTransaction: data.typeOfTransaction,
      timeCreatedAt: data.timeCreatedAt,
  }, metadata);
};

const COUPON_RATE = new Prisma.Decimal(0.1);
const COUPON_CAP = new Prisma.Decimal(20);
const FREE_MINUTES = 5;
const COUPON_RATE_CAP_BY_TYPE: Partial<Record<CouponType, { rate: Prisma.Decimal; cap: Prisma.Decimal }>> = {
  [CouponType.DISCOUNT_90]: { rate: COUPON_RATE, cap: COUPON_CAP },
  [CouponType.DISCOUNT_80]: DISCOUNT_PRIZE_CONFIG[PRIZE_NAMES.DISCOUNT_80],
  [CouponType.DISCOUNT_70]: DISCOUNT_PRIZE_CONFIG[PRIZE_NAMES.DISCOUNT_70],
  [CouponType.DISCOUNT_90_LOTTERY]: DISCOUNT_PRIZE_CONFIG[PRIZE_NAMES.DISCOUNT_90_LOTTERY],
};

type CouponSelectionCandidate = {
  id: string;
  source: 'coupon' | 'point_shop_coupon';
  expiresAt: Date;
  issuedAt: Date;
  couponType: CouponType;
};

const pickEarliestExpiryCouponCandidate = (
  candidates: Array<CouponSelectionCandidate | null>,
): CouponSelectionCandidate | null => {
  const available = candidates.filter((candidate): candidate is CouponSelectionCandidate => !!candidate);
  if (available.length === 0) return null;
  available.sort((left, right) => {
    const expireDelta = left.expiresAt.getTime() - right.expiresAt.getTime();
    if (expireDelta !== 0) return expireDelta;
    const issuedDelta = left.issuedAt.getTime() - right.issuedAt.getTime();
    if (issuedDelta !== 0) return issuedDelta;
    return left.id.localeCompare(right.id);
  });
  return available[0] ?? null;
};

const MAX_DISCOUNT_SELECTION_RETRIES = 10;
const AUDITED_GRANT = { deliveryStatus: 'DELIVERED', voucherRuleSnapshot: { equals: Prisma.DbNull } } as const;
type VoucherAuditSnapshot = Pick<Prisma.OrderDiscountAuditCreateInput,
  'voucherKind' | 'voucherId' | 'voucherType' | 'voucherLabel' | 'voucherIssuedAt' | 'voucherExpiresAt'>;

async function lockOrderForDiscountTx(tx: PrismaNamespace.TransactionClient, orderId: string) {
  await tx.$executeRaw`SELECT 1 FROM "Order" WHERE "id" = ${orderId} FOR UPDATE`;
}

async function consumeCouponCandidateTx(
  tx: PrismaNamespace.TransactionClient,
  params: {
    candidate: CouponSelectionCandidate;
    dlmId: string;
    orderId: string;
    discountAmount: Prisma.Decimal;
    workerDiscordUserId: string | null;
    workerDlmId: string | null;
    now: Date;
    audited: boolean;
  },
) {
  const { candidate, dlmId, orderId, discountAmount, workerDiscordUserId, workerDlmId, now, audited } = params;
  const snapshotDates = audited ? { issuedAt: candidate.issuedAt, expiresAt: candidate.expiresAt } : {};
  if (audited && candidate.issuedAt > now) return false;

  if (candidate.source === 'point_shop_coupon') {
    const result = await tx.pointShopGrant.updateMany({
      where: {
        id: candidate.id,
        dlmId,
        deliveryType: PointShopDeliveryType.COUPON,
        couponType: candidate.couponType,
        couponStatus: CouponStatus.ACTIVE,
        issuedAt: newEntityOnlyTime(),
        expiresAt: { gt: now },
        ...snapshotDates,
        ...(audited ? AUDITED_GRANT : {}),
        consumedAt: null,
        consumeOrderId: null,
      },
      data: {
        consumedAt: now,
        consumeOrderId: orderId,
        consumeAmount: discountAmount,
        consumeTargetId: workerDiscordUserId,
        consumeTargetDlmId: workerDlmId,
        couponStatus: CouponStatus.USED,
      },
    });
    return result.count > 0;
  }

  const result = await tx.coupon.updateMany({
    where: {
      id: candidate.id,
      dlmId,
      type: candidate.couponType,
      status: CouponStatus.ACTIVE,
      issuedAt: newEntityOnlyTime(),
      expiresAt: { gt: now },
      ...snapshotDates,
      consumedAt: null,
      orderId: null,
    },
    data: {
      consumedAt: now,
      orderId,
      consumeAmount: discountAmount,
      consumeTargetId: workerDiscordUserId,
      consumeTargetDlmId: workerDlmId,
      status: CouponStatus.USED,
    },
  });
  return result.count > 0;
}

async function consumeLotteryVoucherTx(
  tx: PrismaNamespace.TransactionClient,
  params: {
    voucherId: string;
    dlmId: string;
    orderId: string;
    prizeNames: string[];
    discountAmount: Prisma.Decimal;
    workerDiscordUserId: string | null;
    workerDlmId: string | null;
    now: Date;
    snapshot?: { prizeId: string; createdAt: Date; expiresAt: Date; name: string };
  },
) {
  const { voucherId, dlmId, orderId, prizeNames, discountAmount, workerDiscordUserId, workerDlmId, now, snapshot } = params;
  const result = await tx.lotteryDraw.updateMany({
    where: {
      id: voucherId,
      dlmId,
      status: LotteryStatus.UNUSED,
      createdAt: newEntityOnlyTime(),
      expiresAt: { gt: now },
      consumeAt: null,
      consumeOrderId: null,
      prize: { name: { in: prizeNames } },
      ...(snapshot ? { prizeId: snapshot.prizeId, createdAt: snapshot.createdAt, expiresAt: snapshot.expiresAt, prize: { name: snapshot.name } } : {}),
    },
    data: {
      status: LotteryStatus.USED,
      consumeAt: now,
      consumeAmount: discountAmount,
      consumeTargetId: workerDiscordUserId,
      consumeTargetDlmId: workerDlmId,
      consumeOrderId: orderId,
    },
  });
  return result.count > 0;
}

function computeDiscountAmount(fee: Prisma.Decimal, rule: { rate: Prisma.Decimal; cap: Prisma.Decimal }) {
  return Prisma.Decimal.min(round2(fee.mul(rule.rate)), rule.cap);
}

/**
 * Apply a discount for an ended order. Returns status codes for caller UI/API.
 */
export async function applyDiscountForOrder(params: {
  orderId: string;
  dlmId: string;
  discordUserId?: string | null;
  kind: DiscountKind;
  lotteryId?: string;
  couponId?: string;
  now?: Date;
}): Promise<ApplyDiscountResult> {
  const { orderId, dlmId, discordUserId, kind, lotteryId: targetLotteryId, couponId: targetCouponId } = params;
  const requestedAt = params.now ?? new Date();

  const customResult = await tryApplyCustomOrderDiscount({
    db: prisma,
    fetch,
    internalHost: process.env.INTERNAL_API_HOST,
    internalPort: process.env.INTERNAL_API_PORT,
    internalToken: process.env.INTERNAL_API_TOKEN,
  }, { orderId, dlmId, kind, couponId: targetCouponId });
  if (customResult) return customResult;

  return prisma.$transaction<ApplyDiscountResult>(async (tx) => {
    // Read eligibility after acquiring the shared order lock: a reversal or
    // owner change may have committed while this request was waiting.
    await lockOrderForDiscountTx(tx, orderId);
    const order = await tx.order.findUnique({
      where: { id: orderId },
      select: {
        id: true,
        hostId: true,
        hostDlmId: true,
        workerId: true,
        status: true,
        createdAt: true,
        unitPrice: true,
        totalMinutes: true,
        fundingCheckedAt: true,
        grossAmount: true,
      },
    });
    if (!order) return { status: 'order_not_found' };
    if (order.createdAt.getTime() <= NEW_ENTITY_OPERATIONS_STARTED_AT.getTime()) {
      return { status: 'legacy_order' };
    }
    if ((order.hostDlmId ?? null) !== dlmId) return { status: 'not_order_host' };
    if (order.status !== OrderStatus.ENDED) return { status: 'order_not_ended' };
    const revert = await tx.revert.findUnique({
      where: { originalTransactionId: `ORDER:${order.id}` },
      select: { id: true },
    });
    if (revert) return { status: 'order_reverted' };
    const funded = order.fundingCheckedAt != null;
    const discountBase = funded ? order.grossAmount : order.unitPrice != null && order.totalMinutes != null
      ? Prisma.Decimal.max(order.unitPrice, 0).div(60).mul(Math.max(0, order.totalMinutes - FREE_MINUTES))
      : null;
    if (!discountBase?.isFinite() || discountBase.lt(0)) return { status: 'insufficient_data' };
    const payment = funded && discountBase.gt(0)
      ? await verifyFundedOrderPaymentTx(tx, order, dlmId, discordUserId)
      : null;
    if (funded && discountBase.gt(0) && !payment) return { status: 'insufficient_data' };
    if (!payment) await lockDlmWalletForUpdateTx(tx, { dlmId, discordUserId });
    const workerTarget = payment?.worker ?? await tx.dlmUser.findUnique({
      where: { discordUserId: order.workerId }, select: { dlmId: true },
    });
    const now = funded ? params.now ?? new Date() : requestedAt;
    if (await tx.pointRedemption.findUnique({ where: { sourceKey: 'order:' + orderId }, select: { sourceKey: true } }))
      return { status: 'points_already_redeemed' };
    if (funded && await tx.orderDiscountAudit.findUnique({ where: { orderId }, select: { id: true } })) {
      return { status: 'already_used' };
    }

    // prevent reuse
    const [existingCouponUsage, existingPointShopCouponUsage, existingLotteryUsage] = await Promise.all([
      tx.coupon.findFirst({
        where: { orderId, status: 'USED' },
        select: { id: true },
      }),
      tx.pointShopGrant.findFirst({
        where: {
          consumeOrderId: orderId,
          dlmId,
          deliveryType: PointShopDeliveryType.COUPON,
          couponStatus: CouponStatus.USED,
        },
        select: { id: true },
      }),
      tx.lotteryDraw.findFirst({
        where: {
          dlmId,
          status: LotteryStatus.USED,
          consumeOrderId: orderId,
          prize: { name: { in: Object.keys(DISCOUNT_PRIZE_CONFIG) } },
        },
        select: { id: true },
      }),
    ]);
    if (existingCouponUsage || existingPointShopCouponUsage || existingLotteryUsage) {
      return { status: 'already_used' };
    }

    // expire outdated vouchers
    await tx.coupon.updateMany({
      where: { dlmId, status: 'ACTIVE', issuedAt: newEntityOnlyTime(), expiresAt: { lte: now } },
      data: { status: 'EXPIRED' },
    });
    await tx.lotteryDraw.updateMany({
      where: {
        dlmId,
        status: LotteryStatus.UNUSED,
        createdAt: newEntityOnlyTime(),
        expiresAt: { lte: now },
        prize: { name: { in: Object.keys(DISCOUNT_PRIZE_CONFIG) } },
      },
      data: { status: LotteryStatus.EXPIRED },
    });

    let couponId: string | null = null;
    let couponSource: 'coupon' | 'point_shop_coupon' | null = null;
    let lotteryId: string | null = null;
    let appliedDiscountAmount: Prisma.Decimal | null = null;
    let voucherAudit: VoucherAuditSnapshot | undefined;
    const issuedTime = { ...newEntityOnlyTime(), ...(funded ? { lte: now } : {}) };

    if (kind === 'coupon') {
      const discountCouponTypes = Object.keys(COUPON_RATE_CAP_BY_TYPE) as CouponType[];

      const findNextCouponCandidate = async (): Promise<CouponSelectionCandidate | null> => {
        if (targetCouponId) {
          const availableCoupon = await tx.coupon.findFirst({
            where: {
              id: targetCouponId,
              dlmId,
              status: CouponStatus.ACTIVE,
              issuedAt: issuedTime,
              expiresAt: { gt: now },
              type: { in: discountCouponTypes },
            },
            select: { id: true, type: true, issuedAt: true, expiresAt: true },
          });

          if (availableCoupon) {
            return {
              id: availableCoupon.id,
              source: 'coupon',
              expiresAt: availableCoupon.expiresAt,
              issuedAt: availableCoupon.issuedAt,
              couponType: availableCoupon.type,
            };
          }

          const availablePointShopCoupon = await tx.pointShopGrant.findFirst({
            where: {
              id: targetCouponId,
              dlmId,
              deliveryType: PointShopDeliveryType.COUPON,
              couponStatus: CouponStatus.ACTIVE,
              ...(funded ? AUDITED_GRANT : {}),
              issuedAt: issuedTime,
              expiresAt: { gt: now },
              couponType: { in: discountCouponTypes },
            },
            select: { id: true, couponType: true, issuedAt: true, expiresAt: true },
          });

          return availablePointShopCoupon?.couponType && availablePointShopCoupon.expiresAt
            ? {
                id: availablePointShopCoupon.id,
                source: 'point_shop_coupon',
                expiresAt: availablePointShopCoupon.expiresAt,
                issuedAt: availablePointShopCoupon.issuedAt,
                couponType: availablePointShopCoupon.couponType,
              }
            : null;
        }

        const [availableCoupon, availablePointShopCoupon] = await Promise.all([
          tx.coupon.findFirst({
            where: {
              dlmId,
              status: CouponStatus.ACTIVE,
              issuedAt: issuedTime,
              expiresAt: { gt: now },
              type: { in: discountCouponTypes },
            },
            orderBy: [{ expiresAt: 'asc' }, { issuedAt: 'asc' }],
            select: { id: true, type: true, issuedAt: true, expiresAt: true },
          }),
          tx.pointShopGrant.findFirst({
            where: {
              dlmId,
              deliveryType: PointShopDeliveryType.COUPON,
              couponStatus: CouponStatus.ACTIVE,
              ...(funded ? AUDITED_GRANT : {}),
              issuedAt: issuedTime,
              expiresAt: { gt: now },
              couponType: { in: discountCouponTypes },
            },
            orderBy: [{ expiresAt: 'asc' }, { issuedAt: 'asc' }],
            select: { id: true, couponType: true, issuedAt: true, expiresAt: true },
          }),
        ]);

        return pickEarliestExpiryCouponCandidate([
          availableCoupon
            ? {
                id: availableCoupon.id,
                source: 'coupon',
                expiresAt: availableCoupon.expiresAt,
                issuedAt: availableCoupon.issuedAt,
                couponType: availableCoupon.type,
              }
            : null,
          availablePointShopCoupon?.couponType && availablePointShopCoupon.expiresAt
            ? {
                id: availablePointShopCoupon.id,
                source: 'point_shop_coupon',
                expiresAt: availablePointShopCoupon.expiresAt,
                issuedAt: availablePointShopCoupon.issuedAt,
                couponType: availablePointShopCoupon.couponType,
              }
            : null,
        ]);
      };

      for (let attempt = 0; attempt < MAX_DISCOUNT_SELECTION_RETRIES; attempt++) {
        const selectedCoupon = await findNextCouponCandidate();
        if (!selectedCoupon) break;

        const candidateRateCap = COUPON_RATE_CAP_BY_TYPE[selectedCoupon.couponType];
        if (!candidateRateCap) {
          if (targetCouponId) break;
          continue;
        }
        const candidateDiscountAmount = computeDiscountAmount(discountBase, candidateRateCap);
        if (candidateDiscountAmount.lte(0)) return { status: 'no_fee' };

        const consumed = await consumeCouponCandidateTx(tx, {
          candidate: selectedCoupon,
          dlmId,
          orderId: order.id,
          discountAmount: candidateDiscountAmount,
          workerDiscordUserId: order.workerId ?? null,
          workerDlmId: workerTarget?.dlmId ?? null,
          now,
          audited: funded,
        });

        if (consumed) {
          if (payment) voucherAudit = {
            voucherKind: selectedCoupon.source === 'coupon' ? 'coupon' : 'pointshop', voucherId: selectedCoupon.id,
            voucherType: selectedCoupon.couponType, voucherLabel: COUPON_VOUCHER_META[selectedCoupon.couponType].prizeName,
            voucherIssuedAt: selectedCoupon.issuedAt, voucherExpiresAt: selectedCoupon.expiresAt,
          };
          couponId = selectedCoupon.id;
          couponSource = selectedCoupon.source;
          appliedDiscountAmount = candidateDiscountAmount;
          break;
        }

        if (targetCouponId) {
          break;
        }
      }

      if (!couponId || !couponSource) return { status: 'no_coupon' };
    } else {
      const prizeNames = Object.keys(DISCOUNT_PRIZE_CONFIG);

      for (let attempt = 0; attempt < MAX_DISCOUNT_SELECTION_RETRIES; attempt++) {
        const voucher = targetLotteryId
          ? await tx.lotteryDraw.findFirst({
              where: {
                id: targetLotteryId,
                dlmId,
                status: LotteryStatus.UNUSED,
                createdAt: issuedTime,
                expiresAt: { gt: now },
                prize: { name: { in: prizeNames } },
              },
              select: { id: true, createdAt: true, expiresAt: true, prize: { select: { id: true, name: true } } },
            })
          : await tx.lotteryDraw.findFirst({
              where: {
                dlmId,
                status: LotteryStatus.UNUSED,
                createdAt: issuedTime,
                expiresAt: { gt: now },
                prize: { name: { in: prizeNames } },
              },
              select: { id: true, createdAt: true, expiresAt: true, prize: { select: { id: true, name: true } } },
              orderBy: [{ expiresAt: 'asc' }, { createdAt: 'asc' }],
            });
        if (!voucher) break;

        const candidateRateCap = voucher.prize?.name ? DISCOUNT_PRIZE_CONFIG[voucher.prize.name] : undefined;
        if (!candidateRateCap) {
          if (targetLotteryId) break;
          continue;
        }

        const candidateDiscountAmount = computeDiscountAmount(discountBase, candidateRateCap);
        if (candidateDiscountAmount.lte(0)) return { status: 'no_fee' };

        const snapshot = payment && voucher.prize && voucher.expiresAt
          ? { prizeId: voucher.prize.id, createdAt: voucher.createdAt, expiresAt: voucher.expiresAt, name: voucher.prize.name }
          : undefined;
        if (payment && (!snapshot || snapshot.createdAt > now)) return { status: 'insufficient_data' };
        const consumed = await consumeLotteryVoucherTx(tx, {
          voucherId: voucher.id,
          dlmId,
          orderId: order.id,
          prizeNames,
          discountAmount: candidateDiscountAmount,
          workerDiscordUserId: order.workerId ?? null,
          workerDlmId: workerTarget?.dlmId ?? null,
          now,
          snapshot,
        });

        if (consumed) {
          if (snapshot) voucherAudit = {
            voucherKind: 'lottery', voucherId: voucher.id, voucherType: snapshot.prizeId, voucherLabel: snapshot.name,
            voucherIssuedAt: snapshot.createdAt, voucherExpiresAt: snapshot.expiresAt,
          };
          lotteryId = voucher.id;
          appliedDiscountAmount = candidateDiscountAmount;
          break;
        }

        if (targetLotteryId) {
          break;
        }
      }

      if (!lotteryId) return { status: 'no_lottery' };
    }

    const discountAmount = appliedDiscountAmount;
    if (!discountAmount || discountAmount.lte(0)) return { status: 'no_fee' };

    await suppressRechargeNotifications(tx);
    const walletBefore = await getDlmWalletSnapshotTx(tx, {
      dlmId,
      discordUserId: discordUserId ?? null,
    });
    const balanceBefore = new Prisma.Decimal(walletBefore.totalBalance);

    const funding = orderDiscountFunding(payment?.audit ?? null, discountAmount);
    const { incomeDelta, bonusBalanceDelta, rechargeDelta, totalSpentReduction } = funding;
    const identity = { dlmId, discordUserId: discordUserId ?? null };
    // This rebate formerly credited the full amount to recharge. Keep its
    // existing notification amount even when part is restored to income.
    if (incomeDelta.gt(0)) await tx.$executeRaw`SELECT set_config('bot.transfer_credit', 'true', true)`;
    let walletAfter = await applyDlmWalletDeltaTx(tx, {
      ...identity, incomeDelta, bonusBalanceDelta, rechargeDelta,
      totalBalanceDelta: discountAmount, totalSpentDelta: totalSpentReduction.negated(),
    });
    if (incomeDelta.gt(0)) await tx.$executeRaw`SELECT set_config('bot.transfer_credit', '', true)`;
    if (payment && funding.auditVersion === 2) {
      await discountSpendPointsTx(tx, { dlmId, discordUserId: payment.memberKey }, `order:${orderId}`, totalSpentReduction);
      walletAfter = await getDlmWalletSnapshotTx(tx, identity);
    }

    const receipt = await recordIndividualTransaction(tx, {
      dlmId,
      discordId: payment ? payment.owner.discordUserId : discordUserId ?? null,
      thirdPartydiscordId: order.workerId ?? 'SYSTEM',
      balanceBefore,
      amountChange: discountAmount,
      balanceAfter: new Prisma.Decimal(walletAfter.totalBalance),
      typeOfTransaction: '优惠返利',
      timeCreatedAt: now,
    }, { walletBefore, walletAfter });

    if (payment) {
      if (!voucherAudit || !walletAfter.recharge.sub(walletBefore.recharge).eq(rechargeDelta) ||
          !walletAfter.income.sub(walletBefore.income).eq(incomeDelta) ||
          !walletAfter.bonusBalance.sub(walletBefore.bonusBalance).eq(bonusBalanceDelta) ||
          !walletBefore.totalSpent.sub(walletAfter.totalSpent).eq(totalSpentReduction) || walletAfter.totalSpent.lt(0) ||
          !receipt.balanceAfter.sub(receipt.balanceBefore).eq(discountAmount) ||
          discountAmount.gt(payment.gross)) throw new Error('order_discount_audit_mismatch');
      await tx.orderDiscountAudit.create({ data: {
        ...voucherAudit, orderId, ...funding, consumedAt: now, rebateTransactionId: receipt.transactionId,
        ownerDlmId: payment.owner.dlmId, ownerDiscordId: payment.owner.discordUserId,
        workerDlmId: payment.worker.dlmId, workerDiscordId: payment.worker.discordUserId, amount: discountAmount,
      } });
    }

    return {
      status: 'applied',
      kind,
      consumeAmount: discountAmount,
      couponId: couponId ?? undefined,
      lotteryId: lotteryId ?? undefined,
    };
  }).catch((error: unknown): ApplyDiscountResult => {
    // Catch only after PostgreSQL has rolled back voucher, wallet and all related orders.
    if (error instanceof Error && (error.message === 'coupon_points_spent' || error.message === 'points_already_redeemed'))
      return { status: error.message };
    throw error;
  });
}

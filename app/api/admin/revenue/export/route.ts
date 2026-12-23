import { loadHistoricalManualRevenue } from '@/lib/admin/historical-manual-revenue';
import ExcelJS from 'exceljs';
import { CouponSource, CouponStatus, Prisma } from '@prisma/client';
import { NextRequest, NextResponse } from 'next/server';
import { canViewRevenue } from '@/lib/admin';
import { prisma } from '@/lib/prisma';
import { redemptionCashFlows, redemptionExportRows } from '@/lib/admin/point-redemption-finance';
import { DISCOUNT_REBATE_TYPES, discountRebateContribution } from '@/lib/admin/revenue-wallet';
import { getWithdrawalSettlementSummary, withdrawalForfeitureExportRows } from '@/lib/admin/withdrawal-settlement';
import { getServerSession } from '@/lib/session';
import {
  formatDateTimeTextCentralEuropean,
  formatFileTimestampCentralEuropean,
  parseCentralEuropeanDateRange,
} from '@/lib/centralEuropeanDateRange';
import { newEntityReportStart } from '@/lib/operating-entity-cutover';
import {
  buildRevenueCouponIdentityExclusion,
  parseRevenueIdentityList,
  resolveRevenueExclusions,
} from '@/lib/admin/revenue-exclusion';
import {
  getGiftReferralExpenseSummary,
  buildRevenueExpenseBreakdown,
  getRevenueInviteRewardRows,
  getRevenueOrderReferralRows,
  normalizeExpenseGroupRows,
  summarizeInviteRewardExpenseRows,
  summarizeOrderReferralExpenseRows,
} from '@/lib/admin/revenue-expense';
import {
  countLotteryRevenueDraws,
  getLotteryFusionRevenueSummary,
  LOTTERY_FUSION_COUNT_BUCKET_LABEL,
  LOTTERY_FUSION_SOURCE_KIND_LABEL,
  type LotteryFusionCountBucket,
} from '@/lib/admin/lottery-fusion-revenue';
import { isLotteryFusionNonce } from '@/lib/lottery-fusion';
import { revenueCouponIssueWhere } from '@/lib/admin/revenue-coupon';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const parseNumber = (value: unknown): number | null => {
  if (value === null || value === undefined) return null;
  if (typeof value === 'number') return Number.isNaN(value) ? null : value;
  if (typeof value === 'bigint') return Number(value);
  if (typeof value === 'string') {
    const numeric = Number(value);
    return Number.isNaN(numeric) ? null : numeric;
  }
  if (typeof value === 'object' && value !== null && 'toString' in value) {
    const text = (value as { toString?: () => string }).toString?.();
    if (text) {
      const numeric = Number(text);
      return Number.isNaN(numeric) ? null : numeric;
    }
  }
  return null;
};

const dec = (value: unknown) => {
  if (value instanceof Prisma.Decimal) return value;
  const numeric = parseNumber(value);
  return new Prisma.Decimal(numeric ?? 0);
};

const decimalSum = (rows: Array<Record<string, unknown>>, field: string) =>
  rows.reduce((sum, row) => sum.add(dec(row?.[field])), new Prisma.Decimal(0));

const safeSheetName = (name: string) =>
  name.replace(/[\\/*?:[\]]/g, '_').slice(0, 31) || 'Sheet';

const jsonReplacer = (_key: string, value: unknown) => {
  if (typeof value === 'bigint') return value.toString();
  if (value instanceof Date) return value.toISOString();
  if (value instanceof Prisma.Decimal) return value.toString();
  return value;
};

const toCellValue = (value: unknown): string | number | boolean | null => {
  if (value === null || value === undefined) return null;
  if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') return value;
  if (typeof value === 'bigint') return value.toString();
  if (value instanceof Date) return value.toISOString();
  if (value instanceof Prisma.Decimal) return value.toString();
  if (Array.isArray(value) || typeof value === 'object') {
    try {
      return JSON.stringify(value, jsonReplacer);
    } catch {
      return String(value);
    }
  }
  return String(value);
};

const buildIdentityExclusion = (
  dlmField: string,
  discordField: string | null,
  excludeDlmIds: string[],
  excludeDiscordIds: string[],
) => {
  const clauses: Record<string, unknown>[] = [];
  if (excludeDlmIds.length) {
    clauses.push({ [dlmField]: { in: excludeDlmIds } });
  }
  if (discordField && excludeDiscordIds.length) {
    clauses.push({ [discordField]: { in: excludeDiscordIds } });
  }
  return clauses.length ? { NOT: { OR: clauses } } : {};
};

const FUSION_POOL_LABEL: Record<string, string> = {
  NORMAL: '银色',
  MEDIUM: '金色',
  ADVANCED: '高级',
  SPECIAL: '特殊',
};

const FUSION_COUNT_BUCKET_ORDER: LotteryFusionCountBucket[] = ['3', '4', '6', 'other'];
const FUSION_SOURCE_KIND_ORDER = ['lottery', 'coupon', 'pointshop'] as const;

const formatBreakdownText = (
  breakdown: Record<string, number>,
  labelMap: Record<string, string>,
  fallback = 'none',
) => {
  const parts = Object.entries(breakdown)
    .filter(([, count]) => count > 0)
    .sort((left, right) => right[1] - left[1])
    .map(([key, count]) => `${labelMap[key] ?? key} ${count}`);
  return parts.join(' / ') || fallback;
};

type RevertedGiftRow = {
  revertId: string;
  originalTransactionId: string | null;
  revertCreatedAt: Date;
  revertStatus: string;
  giftAuditCreatedAt: Date;
  individualTransactionId: string | null;
  gross: Prisma.Decimal | null;
  payable: Prisma.Decimal | null;
  feeAmount: Prisma.Decimal | null;
  bossReferralAmount: Prisma.Decimal | null;
  workerReferralAmount: Prisma.Decimal | null;
  subsidyAmount: Prisma.Decimal | null;
};

function addObjectRowsSheet(
  workbook: ExcelJS.Workbook,
  title: string,
  rows: Array<Record<string, unknown>>,
) {
  const sheet = workbook.addWorksheet(safeSheetName(title));
  if (!rows.length) {
    sheet.addRow(['无数据']);
    return;
  }

  const keySet = rows.reduce<Set<string>>((set, row) => {
    Object.keys(row ?? {}).forEach((key) => set.add(key));
    return set;
  }, new Set<string>());
  // Keep the new internal delta field out of the existing user-facing export columns.
  const keys: string[] = Array.from(keySet).filter((key) => key !== 'deltaAmount');

  sheet.columns = keys.map((key) => ({
    header: key,
    key,
    width: Math.min(40, Math.max(14, key.length + 2)),
  }));
  sheet.getRow(1).font = { bold: true };
  sheet.views = [{ state: 'frozen', ySplit: 1 }];

  for (const row of rows) {
    const output: Record<string, string | number | boolean | null> = {};
    for (const key of keys) {
      output[key] = toCellValue(row?.[key]);
    }
    sheet.addRow(output);
  }
}

function addKeyValueSheet(
  workbook: ExcelJS.Workbook,
  title: string,
  rows: Array<{ section: string; key: string; value: unknown }>,
) {
  const sheet = workbook.addWorksheet(safeSheetName(title));
  sheet.columns = [
    { header: 'section', key: 'section', width: 24 },
    { header: 'key', key: 'key', width: 42 },
    { header: 'value', key: 'value', width: 42 },
  ];
  sheet.getRow(1).font = { bold: true };
  sheet.views = [{ state: 'frozen', ySplit: 1 }];
  for (const row of rows) {
    sheet.addRow({
      section: row.section,
      key: row.key,
      value: toCellValue(row.value),
    });
  }
}

const toFileName = (prefix: string, date = new Date()) => `${prefix}_${formatFileTimestampCentralEuropean(date)}.xlsx`;

export async function GET(request: NextRequest) {
  const session = await getServerSession();
  if (!session?.discordId || !canViewRevenue(session.discordId)) {
    return NextResponse.json({ error: '无权访问' }, { status: 403 });
  }

  const { searchParams } = new URL(request.url);
  const excludeRechargeInput = (searchParams.get('excludeRecharge') ?? '').trim();
  const excludeMemberInput = (searchParams.get('excludeMember') ?? '').trim();
  const excludeRechargeRawIds = excludeRechargeInput ? parseRevenueIdentityList(excludeRechargeInput) : [];
  const excludeMemberRawIds = excludeMemberInput ? parseRevenueIdentityList(excludeMemberInput) : [];
  const [excludeRechargeResolved, excludeMemberResolved] = await Promise.all([
    resolveRevenueExclusions(excludeRechargeRawIds),
    resolveRevenueExclusions(excludeMemberRawIds),
  ]);
  const range = parseCentralEuropeanDateRange(
    searchParams.get('startDate') ?? undefined,
    searchParams.get('endDate') ?? undefined,
  );
  const start = newEntityReportStart(range.start);
  const { end } = range;
  const historicalManual = await loadHistoricalManualRevenue(prisma, { start, end, excludeDlmIds: excludeMemberResolved.excludeDlmIds });
  const manualVoucherCost = (lottery: boolean) => historicalManual.voucherRows.reduce((sum, row) => (row.kind === 'lottery') === lottery ? sum.add(row.amount) : sum, new Prisma.Decimal(0));

  const excludeMembers = [...excludeRechargeResolved.preview, ...excludeMemberResolved.preview];
  const rechargeWhere: Prisma.RechargeWhereInput = {
    createdAt: { gte: start, lt: end },
    ...(buildIdentityExclusion(
      'dlmId',
      'toWhom',
      excludeRechargeResolved.excludeDlmIds,
      excludeRechargeResolved.excludeDiscordIds,
    ) as Prisma.RechargeWhereInput),
  };

  const withdrawWhere: Prisma.WithdrawWhereInput = {
    createdAt: { gte: start, lt: end },
    ...(buildIdentityExclusion(
      'dlmId',
      'discordId',
      excludeRechargeResolved.excludeDlmIds,
      excludeRechargeResolved.excludeDiscordIds,
    ) as Prisma.WithdrawWhereInput),
  };

  const paidRechargeOrderWhere: Prisma.ZPayRechargeOrderWhereInput = {
    status: 'PAID',
    paidAt: { gte: start, lt: end },
    ...(buildIdentityExclusion(
      'dlmId',
      'discordUserId',
      excludeRechargeResolved.excludeDlmIds,
      excludeRechargeResolved.excludeDiscordIds,
    ) as Prisma.ZPayRechargeOrderWhereInput),
  };
  const zpayWhere: Prisma.ZPayRechargeOrderWhereInput = {
    ...paidRechargeOrderWhere,
    channel: { in: ['alipay', 'wxpay'] },
  };
  const stripeWhere: Prisma.StripePaymentWhereInput = {
    status: 'PAID',
    paidAt: { gte: start, lt: end },
    ...(buildIdentityExclusion(
      'dlmId',
      'discordUserId',
      excludeRechargeResolved.excludeDlmIds,
      excludeRechargeResolved.excludeDiscordIds,
    ) as Prisma.StripePaymentWhereInput),
  };
  const wechatNativeWhere: Prisma.WechatNativePaymentWhereInput = {
    status: 'PAID',
    paidAt: { gte: start, lt: end },
    ...(buildIdentityExclusion(
      'dlmId',
      'discordUserId',
      excludeRechargeResolved.excludeDlmIds,
      excludeRechargeResolved.excludeDiscordIds,
    ) as Prisma.WechatNativePaymentWhereInput),
  };

  const dlmWhere: Prisma.DlmUserWhereInput = buildIdentityExclusion(
    'dlmId',
    'discordUserId',
    excludeMemberResolved.excludeDlmIds,
    excludeMemberResolved.excludeDiscordIds,
  ) as Prisma.DlmUserWhereInput;

  const commissionWhere: Prisma.CommissionWhereInput = {
    createdAt: { gte: start, lt: end },
  };

  const discountRebateWhere: Prisma.IndividualTransactionWhereInput = {
    typeOfTransaction: { in: DISCOUNT_REBATE_TYPES },
    timeCreatedAt: { gte: start, lt: end },
  };
  const couponWhere: Prisma.CouponWhereInput = {
    status: CouponStatus.USED,
    ...revenueCouponIssueWhere(),
    source: {
      in: [
        CouponSource.MANUAL_GRANT,
        CouponSource.VIP_BENEFIT,
        CouponSource.CHAT_DROP,
        CouponSource.OPENING_CAMPAIGN,
      ],
    },
    consumedAt: { gte: start, lt: end },
    consumeAmount: { not: null },
    ...buildRevenueCouponIdentityExclusion(
      excludeMemberResolved.excludeDlmIds,
      excludeMemberResolved.excludeDiscordIds,
    ),
  };

  const [
    blockStackRows,
    rechargeRows,
    withdrawRows,
    zpayRows,
    stripeRows,
    wechatNativeRows,
    memberWalletRows,
    commissionRows,
    giftAuditRows,
    orderRows,
    referralPayoutRows,
    inviteRewardRows,
    discountRebateRows,
    lotteryCreatedRows,
    lotteryConsumeRows,
    scratchRows,
    expenseRows,
    revertedGiftRows,
    revertedOrderRows,
    couponConsumedBySource,
    withdrawalSettlement,
    giftReferralExpenseRow,
  ] = await Promise.all([
    prisma.blockStackGame.findMany({
      where: { createdAt: { gte: start, lt: end } },
      orderBy: { createdAt: 'desc' },
    }),
    prisma.recharge.findMany({ where: rechargeWhere, orderBy: { createdAt: 'desc' } }),
    prisma.withdraw.findMany({ where: withdrawWhere, orderBy: { createdAt: 'desc' } }),
    prisma.zPayRechargeOrder.findMany({ where: zpayWhere, orderBy: { paidAt: 'desc' } }),
    prisma.stripePayment.findMany({ where: stripeWhere, orderBy: { paidAt: 'desc' } }),
    prisma.wechatNativePayment.findMany({ where: wechatNativeWhere, orderBy: { paidAt: 'desc' } }),
    prisma.dlmUser.findMany({
      where: dlmWhere,
      orderBy: { dlmId: 'asc' },
      select: {
        dlmId: true,
        discordUserId: true,
        discordDisplayName: true,
        member: { select: { serverDisplayName: true } },
        wechatDisplayName: true,
        recharge: true,
        income: true,
        totalBalance: true,
        totalSpent: true,
      },
    }),
    prisma.commission.findMany({ where: commissionWhere, orderBy: { createdAt: 'desc' } }),
    prisma.giftAudit.findMany({ where: { createdAt: { gte: start, lt: end } }, orderBy: { createdAt: 'desc' } }),
    prisma.order.findMany({
      where: {
        status: 'ENDED',
        endedAt: { gte: start, lt: end },
      },
      orderBy: { endedAt: 'desc' },
    }),
    getRevenueOrderReferralRows({
      start,
      end,
      excludeDiscordIds: excludeMemberResolved.excludeDiscordIds,
    }),
    getRevenueInviteRewardRows({
      start,
      end,
      excludeDiscordIds: excludeMemberResolved.excludeDiscordIds,
    }),
    prisma.individualTransaction.findMany({
      where: discountRebateWhere,
      orderBy: { timeCreatedAt: 'desc' },
    }),
    prisma.lotteryDraw.findMany({
      where: {
        createdAt: { gte: start, lt: end },
        ...(buildIdentityExclusion(
          'dlmId',
          'userId',
          excludeMemberResolved.excludeDlmIds,
          excludeMemberResolved.excludeDiscordIds,
        ) as Prisma.LotteryDrawWhereInput),
      },
      orderBy: { createdAt: 'desc' },
    }),
    prisma.lotteryDraw.findMany({
      where: {
        consumeAt: { gte: start, lt: end },
        ...(buildIdentityExclusion(
          'dlmId',
          'userId',
          excludeMemberResolved.excludeDlmIds,
          excludeMemberResolved.excludeDiscordIds,
        ) as Prisma.LotteryDrawWhereInput),
      },
      orderBy: { consumeAt: 'desc' },
    }),
    prisma.scratchTicket.findMany({
      where: { status: 'REVEALED', revealedAt: { gte: start, lt: end } },
      orderBy: { revealedAt: 'desc' },
    }),
    prisma.expense.findMany({ where: { createdAt: { gte: start, lt: end } }, orderBy: { createdAt: 'desc' } }),
    prisma.$queryRaw<RevertedGiftRow[]>(Prisma.sql`
      SELECT
        r.id AS "revertId",
        r."originalTransactionId",
        r."createdAt" AS "revertCreatedAt",
        r."status" AS "revertStatus",
        ga."createdAt" AS "giftAuditCreatedAt",
        ga."individualTransactionId",
        ga."gross",
        ga."payable",
        ga."feeAmount",
        ga."bossReferralAmount",
        ga."workerReferralAmount",
        (ga."gross" - ga."payable") AS "subsidyAmount"
      FROM "gift_audit" ga
      JOIN "revert" r
        ON r."originalTransactionId" = ga."individualTransactionId"
      WHERE r."status" = 'SUCCESS'
        AND CASE WHEN EXISTS (
          SELECT 1 FROM "PointRedemption" p WHERE p."sourceKey"='gift:'||ga.id)
          THEN r."createdAt" >= ${start} AND r."createdAt" < ${end}
          ELSE ga."createdAt" >= ${start} AND ga."createdAt" < ${end} END
      ORDER BY ga."createdAt" DESC
    `),
    prisma.$queryRaw<{ revertedOrderGross: Prisma.Decimal | null }[]>(Prisma.sql`
      SELECT COALESCE(SUM(oa."gross"), 0) AS "revertedOrderGross"
      FROM "order_audit" oa
      JOIN "Order" o
        ON o."id" = oa."orderId"
      JOIN "revert" r
        ON r."originalTransactionId" = CONCAT('ORDER:', oa."orderId")
      WHERE r."status" = 'SUCCESS'
        AND CASE WHEN EXISTS (
          SELECT 1 FROM "PointRedemption" p WHERE p."sourceKey"='order:'||oa."orderId")
          THEN r."createdAt" >= ${start} AND r."createdAt" < ${end}
          ELSE o."endedAt" >= ${start} AND o."endedAt" < ${end} END
    `),
    prisma.coupon.groupBy({
      by: ['source'],
      _sum: { consumeAmount: true },
      _count: { id: true },
      where: couponWhere,
    }),
    getWithdrawalSettlementSummary({
      start, end,
      excludeDlmIds: excludeRechargeResolved.excludeDlmIds,
      excludeDiscordIds: excludeRechargeResolved.excludeDiscordIds,
    }),
    getGiftReferralExpenseSummary({
      start, end,
      excludeDiscordIds: excludeMemberResolved.excludeDiscordIds,
    }),
  ]);

  const blockTotalRevenue = decimalSum(blockStackRows, 'totalRevenue');
  const blockSettled = decimalSum(blockStackRows, 'settledAmount');
  const blockEnvelope = decimalSum(blockStackRows, 'collapseEnvelopeAmount');
  const blockReward = decimalSum(blockStackRows, 'collapseRewardNet');
  const blockEarning = blockTotalRevenue.sub(blockSettled).sub(blockEnvelope).sub(blockReward);

  const rechargeTotal = decimalSum(rechargeRows, 'amount');
  const withdrawTotal = decimalSum(withdrawRows, 'amount');
  const zpayTotal = decimalSum(zpayRows, 'amount');
  const stripeTotal = decimalSum(stripeRows, 'rechargeAmount');
  const wechatNativeTotal = decimalSum(wechatNativeRows, 'rechargeAmount');
  const netRecharge = rechargeTotal.sub(withdrawTotal);

  const memberRows = memberWalletRows.map(({ member, ...wallet }) => ({
    ...wallet,
    discordDisplayName: member?.serverDisplayName?.trim() || wallet.discordDisplayName,
  }));
  const memberRechargeTotal = decimalSum(memberRows, 'recharge');
  const memberIncomeTotal = decimalSum(memberRows, 'income');
  const memberBalanceTotal = decimalSum(memberRows, 'totalBalance');
  const commissionTotal = decimalSum(commissionRows, 'feeAmount');

  const giftGross = decimalSum(giftAuditRows, 'gross');
  const giftPaid = decimalSum(giftAuditRows, 'payable');
  const giftSubsidy = giftGross.sub(giftPaid);
  const revertedGiftGross = decimalSum(revertedGiftRows, 'gross');
  const revertedGiftPaid = decimalSum(revertedGiftRows, 'payable');
  const revertedGiftSubsidy = decimalSum(revertedGiftRows, 'subsidyAmount');
  const revertedGiftFee = decimalSum(revertedGiftRows, 'feeAmount');
  const revertedOrderGross = decimalSum(revertedOrderRows, 'revertedOrderGross');
  const giftGrossNet = giftGross.sub(revertedGiftGross);
  const pointFlows = await redemptionCashFlows({
    start, end, excludeDlmIds: excludeMemberResolved.excludeDlmIds, excludeDiscordIds: excludeMemberResolved.excludeDiscordIds,
  });
  const giftPaidNet = giftPaid.sub(revertedGiftPaid).sub(pointFlows.giftNet);
  const giftSubsidyNet = giftSubsidy.sub(revertedGiftSubsidy);
  const giftFee = decimalSum(giftAuditRows, 'feeAmount');
  const giftFeeNet = giftFee.sub(revertedGiftFee);
  const giftReferralNet = giftReferralExpenseRow.amount;
  const orderReferralExpenseRow = summarizeOrderReferralExpenseRows(referralPayoutRows);
  const orderReferral = orderReferralExpenseRow.amount;
  const orderGross = decimalSum(orderRows, 'grossAmount').add(pointFlows.flowGrossCorrection);
  const orderNet = decimalSum(orderRows, 'netAmount').add(pointFlows.flowPayoutCorrection);
  const orderFee = orderGross.sub(orderNet);
  const totalPaidFlow = giftPaidNet.add(orderGross).sub(pointFlows.orderNet);
  const totalFaceFlow = giftGrossNet.add(orderGross);
  const rawFeeFromOrderAndGiftModel = giftFee.add(orderFee).add(pointFlows.reversedCommission);
  const feeFromOrderAndGiftModel = giftFeeNet.add(orderFee);
  const commissionOtherSources = commissionTotal.sub(rawFeeFromOrderAndGiftModel);
  const commissionTotalNetAll = commissionTotal.sub(revertedGiftFee).sub(pointFlows.reversedCommission);
  const discountDeductionTotal = discountRebateRows.reduce(
    (sum, row) => sum.add(discountRebateContribution(row)), new Prisma.Decimal(0),
  );

  // Keep fusion outputs in the detail sheet, but do not count them as lottery draws.
  const drawCount = countLotteryRevenueDraws(lotteryCreatedRows);
  const grossIncome = new Prisma.Decimal(drawCount).mul(29);
  const consumeTotal = decimalSum(lotteryConsumeRows, 'consumeAmount').add(manualVoucherCost(true));
  const netProfit = grossIncome.sub(consumeTotal);
  const fusionRevenue = await getLotteryFusionRevenueSummary({
    start,
    end,
    excludeDlmIds: excludeMemberResolved.excludeDlmIds,
    excludeDiscordIds: excludeMemberResolved.excludeDiscordIds,
  });
  const fusionCreatedRows = lotteryCreatedRows.filter((row) => isLotteryFusionNonce(row.nonce));
  const fusionConsumeRows = lotteryConsumeRows.filter((row) => isLotteryFusionNonce(row.nonce));
  const fusionPoolBreakdownText = formatBreakdownText(
    fusionRevenue.createdPoolBreakdown,
    FUSION_POOL_LABEL,
  );
  const fusionOutstandingPoolBreakdownText = formatBreakdownText(
    fusionRevenue.activeOutstandingPoolBreakdown,
    FUSION_POOL_LABEL,
  );
  const fusionRuleBreakdownText = FUSION_COUNT_BUCKET_ORDER.map(
    (bucket) => `${LOTTERY_FUSION_COUNT_BUCKET_LABEL[bucket]} ${fusionRevenue.fusionCountBreakdown[bucket]}`,
  ).join(' / ');
  const fusionRuleResultBreakdownText = FUSION_COUNT_BUCKET_ORDER.map((bucket) => {
    const poolText = formatBreakdownText(
      fusionRevenue.resultPoolByFusionCount[bucket],
      FUSION_POOL_LABEL,
    );
    return `${LOTTERY_FUSION_COUNT_BUCKET_LABEL[bucket]}: ${poolText}`;
  }).join(' / ');
  const fusionSourceKindBreakdownText = FUSION_SOURCE_KIND_ORDER.map(
    (kind) => `${LOTTERY_FUSION_SOURCE_KIND_LABEL[kind]} ${fusionRevenue.sourceKindBreakdown[kind]}`,
  ).join(' / ');
  const fusionSourcePoolBreakdownText = formatBreakdownText(
    fusionRevenue.sourcePoolBreakdown,
    FUSION_POOL_LABEL,
  );

  const scratchRevealedCount = scratchRows.length;
  const scratchGross = new Prisma.Decimal(scratchRevealedCount).mul(19);
  const scratchReward = decimalSum(scratchRows, 'prizeAmount');
  const scratchNet = scratchGross.sub(scratchReward);

  const expenseTotal = decimalSum(expenseRows, 'amount');
  const inviteRewardExpenseRow = summarizeInviteRewardExpenseRows(inviteRewardRows);
  const manualGrantCouponRow = couponConsumedBySource.find((row) => row.source === CouponSource.MANUAL_GRANT);
  const vipBenefitCouponRow = couponConsumedBySource.find((row) => row.source === CouponSource.VIP_BENEFIT);
  const chatDropCouponRow = couponConsumedBySource.find((row) => row.source === CouponSource.CHAT_DROP);
  const openingCampaignCouponRow = couponConsumedBySource.find(
    (row) => row.source === CouponSource.OPENING_CAMPAIGN,
  );
  const manualGrantCouponAmount = dec(manualGrantCouponRow?._sum.consumeAmount);
  const manualGrantCouponCount = manualGrantCouponRow?._count.id ?? 0;
  const vipBenefitCouponAmount = dec(vipBenefitCouponRow?._sum.consumeAmount);
  const vipBenefitCouponCount = vipBenefitCouponRow?._count.id ?? 0;
  const chatDropCouponAmount = dec(chatDropCouponRow?._sum.consumeAmount);
  const chatDropCouponCount = chatDropCouponRow?._count.id ?? 0;
  const openingCampaignCouponAmount = dec(openingCampaignCouponRow?._sum.consumeAmount);
  const openingCampaignCouponCount = openingCampaignCouponRow?._count.id ?? 0;
  const expenseByReasonMap = new Map<string, { count: number; amount: Prisma.Decimal }>();
  for (const row of expenseRows) {
    const key = String(row.reason ?? '未分类');
    const existing = expenseByReasonMap.get(key);
    if (existing) {
      existing.count += 1;
      existing.amount = existing.amount.add(dec(row.amount));
    } else {
      expenseByReasonMap.set(key, { count: 1, amount: dec(row.amount) });
    }
  }
  const expenseByReasonSorted = Array.from(expenseByReasonMap.entries())
    .map(([reason, value]) => ({ reason, count: value.count, amount: value.amount }))
    .sort((a, b) => b.amount.comparedTo(a.amount));
  const expenseBreakdown = buildRevenueExpenseBreakdown({
    expenseCount: expenseRows.length,
    expenseAmount: expenseTotal,
    expenseByReasonRows: normalizeExpenseGroupRows(
      expenseByReasonSorted.map((row) => ({
        reason: row.reason,
        _count: { id: row.count },
        _sum: { amount: row.amount },
      })),
    ),
    syntheticRows: [giftReferralExpenseRow, orderReferralExpenseRow, inviteRewardExpenseRow],
  });
  const couponExpenseAmount = manualGrantCouponAmount
    .add(vipBenefitCouponAmount)
    .add(chatDropCouponAmount)
    .add(openingCampaignCouponAmount)
    .add(manualVoucherCost(false));
  const couponExpenseCount =
    manualGrantCouponCount +
    vipBenefitCouponCount +
    chatDropCouponCount +
    openingCampaignCouponCount + historicalManual.voucherRows.filter(row => row.kind !== 'lottery').length;
  const totalExpenseAmount = expenseBreakdown.totalAmount.add(pointFlows.expense).add(couponExpenseAmount);
  const totalExpenseCount = expenseBreakdown.totalCount + pointFlows.count + couponExpenseCount;

  const workbook = new ExcelJS.Workbook();
  workbook.creator = 'DLMClub admin';
  workbook.created = new Date();

  addKeyValueSheet(workbook, '导出参数', [
    { section: 'filters', key: 'start', value: formatDateTimeTextCentralEuropean(start) },
    { section: 'filters', key: 'end(exclusive)', value: formatDateTimeTextCentralEuropean(end) },
    { section: 'filters', key: 'excludeRecharge(raw)', value: excludeRechargeInput },
    { section: 'filters', key: 'excludeMember(raw)', value: excludeMemberInput },
    { section: 'filters', key: 'excludeRechargeDlmIds', value: excludeRechargeResolved.excludeDlmIds.join(', ') },
    { section: 'filters', key: 'excludeRechargeDiscordIds', value: excludeRechargeResolved.excludeDiscordIds.join(', ') },
    { section: 'filters', key: 'excludeMemberDlmIds', value: excludeMemberResolved.excludeDlmIds.join(', ') },
    { section: 'filters', key: 'excludeMemberDiscordIds', value: excludeMemberResolved.excludeDiscordIds.join(', ') },
    { section: 'rows', key: 'BlockStackGame', value: blockStackRows.length },
    { section: 'rows', key: 'Recharge', value: rechargeRows.length },
    { section: 'rows', key: 'Withdraw', value: withdrawRows.length },
    { section: 'rows', key: 'ZPayRechargeOrder(PAID)', value: zpayRows.length },
    { section: 'rows', key: 'WechatNativePayment(PAID)', value: wechatNativeRows.length },
    { section: 'rows', key: 'StripePayment(PAID)', value: stripeRows.length },
    { section: 'rows', key: 'DlmUser(filtered)', value: memberRows.length },
    { section: 'rows', key: 'Commission(all)', value: commissionRows.length },
    { section: 'rows', key: 'GiftAudit', value: giftAuditRows.length },
    { section: 'rows', key: 'Order(ENDED all)', value: orderRows.length },
    { section: 'rows', key: 'ReferralPayout(filtered ENDED)', value: referralPayoutRows.length },
    { section: 'rows', key: 'InviteLinkUsage(filtered)', value: inviteRewardRows.length },
    { section: 'rows', key: 'IndividualTransaction(优惠返利 all)', value: discountRebateRows.length },
    { section: 'rows', key: 'LotteryDraw(createdAt window)', value: lotteryCreatedRows.length },
    { section: 'rows', key: 'LotteryDraw(consumeAt window)', value: lotteryConsumeRows.length },
    { section: 'rows', key: 'LotteryFusion(createdAt window)', value: fusionCreatedRows.length },
    { section: 'rows', key: 'LotteryFusion(consumeAt window)', value: fusionConsumeRows.length },
    { section: 'rows', key: 'ScratchTicket(REVEALED)', value: scratchRows.length },
    { section: 'rows', key: 'Expense', value: expenseRows.length },
    { section: 'rows', key: 'RevertedGiftSubsidy(join)', value: revertedGiftRows.length },
    { section: 'rows', key: 'RevertedOrder(join)', value: revertedOrderRows.length },
    { section: 'rows', key: 'Coupon(used MANUAL_GRANT)', value: manualGrantCouponCount },
    { section: 'rows', key: 'Coupon(used VIP_BENEFIT)', value: vipBenefitCouponCount },
    { section: 'rows', key: 'Coupon(used CHAT_DROP)', value: chatDropCouponCount },
    { section: 'rows', key: 'Coupon(used OPENING_CAMPAIGN)', value: openingCampaignCouponCount },
  ]);

  addKeyValueSheet(workbook, '收益汇总', [
    ...(historicalManual.manualAdjustments.rows.length ? [
      { section: '人工调整', key: '用户钱包净变动（非现金流）', value: historicalManual.manualAdjustments.walletNetDelta.toString() },
      { section: '人工调整', key: '净收益影响（独立列示一次）', value: historicalManual.manualAdjustments.profitDelta.toString() },
    ] : []),
    { section: '当月充值提现', key: 'Recharge 充值总额', value: rechargeTotal.toString() },
    { section: '当月充值提现', key: 'ZPay 已支付', value: zpayTotal.toString() },
    { section: '当月充值提现', key: '微信原生已支付', value: wechatNativeTotal.toString() },
    { section: '当月充值提现', key: 'Stripe 已支付', value: stripeTotal.toString() },
    { section: '当月充值提现', key: '提现总额', value: withdrawTotal.toString() },
    { section: '当月充值提现', key: '净充值', value: netRecharge.toString() },

    { section: '会员余额汇总', key: 'DlmUser.recharge 合计', value: memberRechargeTotal.toString() },
    { section: '会员余额汇总', key: 'DlmUser.income 合计', value: memberIncomeTotal.toString() },
    { section: '会员余额汇总', key: 'DlmUser.totalBalance 合计', value: memberBalanceTotal.toString() },
    { section: '会员余额汇总', key: '待发提现(已从总余额中扣除)', value: withdrawalSettlement.pendingAtEnd.toString() },
    { section: '会员余额汇总', key: '当月 Commission 合计', value: commissionTotalNetAll.toString() },

    { section: '抽奖收益', key: '抽奖次数', value: drawCount },
    { section: '抽奖收益', key: '毛收入（次数×29）', value: grossIncome.toString() },
    { section: '抽奖收益', key: '券抵扣消耗', value: consumeTotal.toString() },
    { section: '抽奖收益', key: '净收益', value: netProfit.toString() },

    { section: '重铸成本', key: '本期重铸产出', value: fusionRevenue.createdCount },
    { section: '重铸成本', key: '本期已核销', value: fusionRevenue.consumedCount },
    { section: '重铸成本', key: '本期已核销成本', value: fusionRevenue.realizedCost.toString() },
    { section: '重铸成本', key: '当前待核销', value: fusionRevenue.activeOutstandingCount },
    { section: '重铸成本', key: '本期产出池分布', value: fusionPoolBreakdownText },
    { section: '重铸成本', key: '当前待核销池分布', value: fusionOutstandingPoolBreakdownText },
    { section: '重铸成本', key: '再次投入的重铸产物来源数', value: fusionRevenue.rerolledLotteryInputCount },
    { section: '重铸成本', key: '再次投入的重铸次数', value: fusionRevenue.rerolledRequestCount },
    { section: '重铸规则', key: '规则分布', value: fusionRuleBreakdownText },
    { section: '重铸规则', key: '各规则产出池', value: fusionRuleResultBreakdownText },
    { section: '重铸来源', key: '来源类型分布', value: fusionSourceKindBreakdownText },
    { section: '重铸来源', key: '来源池分布', value: fusionSourcePoolBreakdownText },

    { section: '刮刮乐收益', key: '已刮开数量', value: scratchRevealedCount },
    { section: '刮刮乐收益', key: '毛收入（数量×19）', value: scratchGross.toString() },
    { section: '刮刮乐收益', key: '中奖支出', value: scratchReward.toString() },
    { section: '刮刮乐收益', key: '净收益', value: scratchNet.toString() },

    { section: '积木游戏收益', key: '总收入', value: blockTotalRevenue.toString() },
    { section: '积木游戏收益', key: '结算支出', value: blockSettled.toString() },
    { section: '积木游戏收益', key: '塌方红包', value: blockEnvelope.toString() },
    { section: '积木游戏收益', key: '捣蛋奖励', value: blockReward.toString() },
    { section: '积木游戏收益', key: '净收益', value: blockEarning.toString() },

    { section: '支出记录(Expense + 邀请)', key: 'Expense 表笔数', value: expenseRows.length },
    { section: '支出记录(Expense + 邀请)', key: 'Expense 表总额', value: expenseTotal.toString() },
    { section: '支出记录(Expense + 邀请)', key: giftReferralExpenseRow.reason, value: giftReferralExpenseRow.amount.toString() },
    { section: '支出记录(Expense + 邀请)', key: `${giftReferralExpenseRow.reason}笔数`, value: giftReferralExpenseRow.count },
    { section: '支出记录(Expense + 邀请)', key: orderReferralExpenseRow.reason, value: orderReferralExpenseRow.amount.toString() },
    { section: '支出记录(Expense + 邀请)', key: `${orderReferralExpenseRow.reason}笔数`, value: orderReferralExpenseRow.count },
    { section: '支出记录(Expense + 邀请)', key: inviteRewardExpenseRow.reason, value: inviteRewardExpenseRow.amount.toString() },
    { section: '支出记录(Expense + 邀请)', key: `${inviteRewardExpenseRow.reason}笔数`, value: inviteRewardExpenseRow.count },
    { section: '支出记录(Expense + 邀请)', key: '扩展总支出', value: expenseBreakdown.totalAmount.toString() },
    { section: '支出记录(Expense + 邀请)', key: '扩展总支出笔数', value: expenseBreakdown.totalCount },
    { section: '支出记录(Expense + 邀请)', key: 'Coupon表格金额（手动送券）', value: manualGrantCouponAmount.toString() },
    { section: '支出记录(Expense + 邀请)', key: 'Coupon表格笔数（手动送券）', value: manualGrantCouponCount },
    { section: '支出记录(Expense + 邀请)', key: 'Coupon表格金额（VIP福利）', value: vipBenefitCouponAmount.toString() },
    { section: '支出记录(Expense + 邀请)', key: 'Coupon表格笔数（VIP福利）', value: vipBenefitCouponCount },
    { section: '支出记录(Expense + 邀请)', key: 'Coupon表格金额（彩蛋）', value: chatDropCouponAmount.toString() },
    { section: '支出记录(Expense + 邀请)', key: 'Coupon表格笔数（彩蛋）', value: chatDropCouponCount },
    { section: '支出记录(Expense + 邀请)', key: 'Coupon表格金额（开业活动）', value: openingCampaignCouponAmount.toString() },
    { section: '支出记录(Expense + 邀请)', key: 'Coupon表格笔数（开业活动）', value: openingCampaignCouponCount },
    ...redemptionExportRows(pointFlows),
    { section: '支出记录(Expense + 邀请)', key: '总支出', value: totalExpenseAmount.toString() },
    { section: '支出记录(Expense + 邀请)', key: '总支出笔数', value: totalExpenseCount },

    { section: '抽成详情', key: '打赏面值流水', value: giftGrossNet.toString() },
    { section: '抽成详情', key: '打赏实付流水', value: giftPaidNet.toString() },
    { section: '抽成详情', key: '打赏抽成', value: giftFeeNet.toString() },
    { section: '抽成详情', key: '打赏返利', value: giftReferralNet.toString() },
    { section: '抽成详情', key: '总撤回打赏金额', value: revertedGiftGross.toString() },
    { section: '抽成详情', key: '总撤回单子金额', value: revertedOrderGross.toString() },
    { section: '抽成详情', key: '订单返利', value: orderReferral.toString() },
    { section: '抽成详情', key: '打赏补贴(代金券原始)', value: giftSubsidy.toString() },
    { section: '抽成详情', key: '打赏补贴回退(打赏撤销)', value: revertedGiftSubsidy.toString() },
    { section: '抽成详情', key: '打赏补贴(代金券净额)', value: giftSubsidyNet.toString() },
    { section: '抽成详情', key: '打折券抵扣金额', value: discountDeductionTotal.toString() },
    { section: '抽成详情', key: '单子总数', value: orderRows.length },
    { section: '抽成详情', key: '订单流水', value: orderGross.toString() },
    { section: '抽成详情', key: '订单结算', value: orderNet.toString() },
    { section: '抽成详情', key: '订单抽成', value: orderFee.toString() },
    { section: '抽成详情', key: '总抽成', value: commissionTotalNetAll.toString() },
    { section: '抽成详情', key: '总面值原价流水', value: totalFaceFlow.toString() },
    { section: '抽成详情', key: '总实付流水', value: totalPaidFlow.toString() },
    { section: '抽成详情', key: '模型抽成合计（订单+打赏）', value: feeFromOrderAndGiftModel.toString() },
    { section: '抽成详情', key: '其他来源抽成', value: commissionOtherSources.toString() },
  ]);

  addObjectRowsSheet(
    workbook,
    '重铸规则分布',
    FUSION_COUNT_BUCKET_ORDER.map((bucket) => ({
      rule: LOTTERY_FUSION_COUNT_BUCKET_LABEL[bucket],
      rerollCount: fusionRevenue.fusionCountBreakdown[bucket],
      resultPools: formatBreakdownText(
        fusionRevenue.resultPoolByFusionCount[bucket],
        FUSION_POOL_LABEL,
      ),
    })),
  );
  addObjectRowsSheet(
    workbook,
    '重铸来源类型',
    FUSION_SOURCE_KIND_ORDER.map((kind) => ({
      sourceKind: LOTTERY_FUSION_SOURCE_KIND_LABEL[kind],
      count: fusionRevenue.sourceKindBreakdown[kind],
    })),
  );
  addObjectRowsSheet(
    workbook,
    '重铸来源池',
    Object.entries(fusionRevenue.sourcePoolBreakdown).map(([pool, count]) => ({
      pool,
      poolLabel: FUSION_POOL_LABEL[pool] ?? pool,
      count,
    })),
  );
  addObjectRowsSheet(
    workbook,
    '重铸待核销池',
    Object.entries(fusionRevenue.activeOutstandingPoolBreakdown).map(([pool, count]) => ({
      pool,
      poolLabel: FUSION_POOL_LABEL[pool] ?? pool,
      count,
    })),
  );

  addObjectRowsSheet(workbook, '排除ID映射', excludeMembers);
  addObjectRowsSheet(workbook, '积木游戏明细', blockStackRows);
  addObjectRowsSheet(workbook, '充值明细', rechargeRows);
  addObjectRowsSheet(workbook, '提现明细', withdrawRows);
  addObjectRowsSheet(workbook, '提现没收明细', withdrawalForfeitureExportRows(withdrawalSettlement.forfeitureRows));
  addObjectRowsSheet(workbook, 'ZPay已支付明细', zpayRows);
  addObjectRowsSheet(workbook, '微信原生已支付明细', wechatNativeRows);
  addObjectRowsSheet(workbook, 'Stripe已支付明细', stripeRows);
  addObjectRowsSheet(workbook, '会员汇总明细', memberRows);
  addObjectRowsSheet(workbook, '抽成明细_Commission', commissionRows);
  if (historicalManual.manualAdjustments.rows.length) addObjectRowsSheet(workbook, '人工钱包调整', historicalManual.manualAdjustments.rows);
  if (historicalManual.voucherRows.length) addObjectRowsSheet(workbook, '券撤销调整明细', historicalManual.voucherRows);
  addObjectRowsSheet(workbook, '打赏审计明细', giftAuditRows);
  addObjectRowsSheet(workbook, '打赏补贴回退明细', revertedGiftRows);
  addObjectRowsSheet(workbook, '订单明细_ENDED', orderRows);
  addObjectRowsSheet(workbook, '订单返利明细', referralPayoutRows);
  addObjectRowsSheet(workbook, '邀请进服奖励明细', inviteRewardRows);
  addObjectRowsSheet(workbook, '优惠返利流水', discountRebateRows);
  addObjectRowsSheet(workbook, '抽奖明细_创建时间', lotteryCreatedRows);
  addObjectRowsSheet(workbook, '抽奖明细_消耗时间', lotteryConsumeRows);
  addObjectRowsSheet(workbook, '重铸明细_创建时间', fusionCreatedRows);
  addObjectRowsSheet(workbook, '重铸明细_消耗时间', fusionConsumeRows);
  addObjectRowsSheet(workbook, '刮刮乐已刮开明细', scratchRows);
  addObjectRowsSheet(workbook, '支出明细', expenseRows);
  addObjectRowsSheet(
    workbook,
    '支出分类汇总',
    expenseBreakdown.byReasonRows.map((row) => ({ reason: row.reason, count: row.count, amount: row.amount.toString() })),
  );
  const buffer = await workbook.xlsx.writeBuffer();
  const fileName = toFileName('admin_revenue_data');

  return new NextResponse(Buffer.from(buffer), {
    status: 200,
    headers: {
      'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      'Content-Disposition': `attachment; filename="${fileName}"`,
      'Cache-Control': 'no-store',
    },
  });
}

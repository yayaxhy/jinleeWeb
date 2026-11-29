import { randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { NextRequest, NextResponse } from "next/server";
import {
  SettlementCashExpenseStatus,
  SettlementPayoutStatus,
  SettlementReconciliationStatus,
  SettlementTransferStatus,
} from "@prisma/client";
import { newEntityOnlyTime } from "@/lib/operating-entity-cutover";
import { parseActualPaidOn } from "@/lib/admin/settlement-cash-expense-date";
import { forfeitWithdrawalTx, lockSettlementWithdrawalTx, WithdrawalForfeitureError } from "@/lib/admin/withdrawal-forfeiture";
import {
  generateStoredMonthlyFinancialReports,
  readConfirmedMonthlyReport,
  withMonthlyReportLocks,
} from "@/lib/admin/monthly-financial-reports";
import {
  PRIOR_PERIOD_ADJUSTMENT_PREFIX,
  currentOpenFinancialMonthKey,
  priorPeriodAdjustmentNote,
  resolveManualExpenseBookingMonth,
} from "@/lib/admin/monthly-expense-adjustment";
import { getAdminDiscordIds } from "@/lib/admin";
import { formatCentralEuropeanMonthKey, getCentralEuropeanMonthParts } from "@/lib/centralEuropeanDateRange";
import { prisma } from "@/lib/prisma";
import {
  canOperateSettlementOwner,
  getSettlementReceiptStorageDir,
  isRmbCurrency,
  isSettlementFinance,
  normalizeCurrency,
  parsePositiveDecimal,
  resolveWithdrawalSettlementOwner,
  safeOriginalFileName,
  validateSettlementReceipt,
} from "@/lib/settlement-reconciliation";
import { getServerSession } from "@/lib/session";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const DEFAULT_REDIRECT = "/admin/cash-reconciliation";
const MANUAL_RECHARGE_OPERATOR_IDS = getAdminDiscordIds();

const readText = (formData: FormData, key: string) => {
  const value = formData.get(key);
  return typeof value === "string" ? value.trim() : "";
};

const redirectTo = (raw: string, kind: "error" | "notice", message: string) => {
  const target = raw.startsWith(DEFAULT_REDIRECT) ? raw : DEFAULT_REDIRECT;
  const url = new URL(target, "http://local");
  url.searchParams.set(kind, message);
  return new NextResponse(null, {
    status: 303,
    headers: { Location: `${url.pathname}${url.search}` },
  });
};

const financeOnly = (discordId?: string | null) => {
  if (!isSettlementFinance(discordId))
    throw new Error("只有财务管理员可以执行此操作。");
};

/** An owner identity may act on that owner's account; main finance may operate any queue. */
const assertOwnerOrFinance = (
  actualOwnerId: string | null | undefined,
  actorId: string,
) => {
  if (!actualOwnerId || !canOperateSettlementOwner(actorId, actualOwnerId))
    throw new Error("只能操作自己负责的账号，或由主财务代办。");
};

/** Automated ZPay/Stripe credits belong to revenue reporting, not cash reconciliation. */
async function isAutomatedRechargeReference(reference: string) {
  const [zpay, stripe] = await Promise.all([
    prisma.zPayRechargeOrder.findFirst({
      where: {
        OR: [{ outTradeNo: reference }, { gatewayTradeNo: reference }],
      },
      select: { id: true },
    }),
    prisma.stripePayment.findFirst({
      where: {
        OR: [
          { outTradeNo: reference },
          { paymentIntentId: reference },
          { checkoutSessionId: reference },
        ],
      },
      select: { id: true },
    }),
  ]);
  return Boolean(zpay || stripe);
}

async function saveEvidence(
  file: File,
  reconciliationId: string,
  uploadedBy: string,
) {
  const image = await validateSettlementReceipt(file);
  const storageFileName = `${reconciliationId}-${randomUUID()}${image.extension}`;
  const directory = getSettlementReceiptStorageDir();
  await fs.mkdir(directory, { recursive: true });
  await fs.writeFile(path.join(directory, storageFileName), image.buffer, {
    flag: "wx",
  });
  return {
    storageFileName,
    originalFileName: safeOriginalFileName(file.name),
    mimeType: image.mimeType,
    byteSize: image.buffer.length,
    uploadedBy,
  };
}

async function financeConfirm(formData: FormData, actorId: string) {
  financeOnly(actorId);
  const rechargeId = readText(formData, "rechargeId");
  const accountId = readText(formData, "accountId");
  const adjustmentNote = readText(formData, "adjustmentNote");
  const financeNote = readText(formData, "financeNote");
  const redirect = readText(formData, "redirectTo");
  const receipt = formData.get("receipt");

  if (!rechargeId || !accountId) throw new Error("请选择收款账号。");
  const [recharge, account, existing] = await Promise.all([
    prisma.recharge.findFirst({
      where: {
        RechargeID: rechargeId,
        amount: { not: 0 },
        fromWhom: { in: [...MANUAL_RECHARGE_OPERATOR_IDS] },
        createdAt: newEntityOnlyTime(),
      },
      select: { RechargeID: true, amount: true, fromWhom: true },
    }),
    prisma.settlementAccount.findFirst({
      where: { id: accountId, active: true },
    }),
    prisma.settlementRechargeReconciliation.findUnique({
      where: { rechargeId },
      include: {
        evidence: { select: { id: true, storageFileName: true } },
      },
    }),
  ]);
  if (!recharge)
    throw new Error("该 cash 记录不在新开业后的有效待处理列表中。");
  if (await isAutomatedRechargeReference(recharge.fromWhom)) {
    throw new Error(
      "ZPay 或 Stripe 自动充值由收益页统计，不能进入人工充值对账。",
    );
  }
  if (!account) throw new Error("请选择有效的收款账号。");
  if (existing?.status === SettlementReconciliationStatus.OWNER_CONFIRMED) {
    throw new Error("负责人已确认收款，不能重新分配账号。");
  }

  const isNegativeAdjustment = recharge.amount.lt(0);
  if (isNegativeAdjustment && !adjustmentNote) {
    throw new Error("请填写本笔负数 cash 的扣减或调整原因。");
  }

  const originalReceivedAmount = isRmbCurrency(account.currency)
    ? recharge.amount
    : parsePositiveDecimal(readText(formData, "originalReceivedAmount"))?.mul(
        isNegativeAdjustment ? -1 : 1,
      );
  if (!originalReceivedAmount) {
    throw new Error(
      `${account.name} 为外币账号，请填写本笔实际原币金额${isNegativeAdjustment ? "（填写绝对值）" : ""}。`,
    );
  }

  if (!(receipt instanceof File) || receipt.size === 0) {
    if (!existing?.evidence.length)
      throw new Error("首次财务确认必须上传转账截图。");
  }

  const reconciliationId = existing?.id ?? `settlement-recon-${randomUUID()}`;
  let savedEvidence: Awaited<ReturnType<typeof saveEvidence>> | null = null;
  if (receipt instanceof File && receipt.size > 0) {
    savedEvidence = await saveEvidence(receipt, reconciliationId, actorId);
  }
  const evidenceToReplace = savedEvidence ? (existing?.evidence ?? []) : [];

  try {
    await prisma.$transaction(async (tx) => {
      const priorStatus = existing?.status ?? null;
      const data = {
        accountId: account.id,
        ownerDiscordId: account.ownerDiscordId,
        status: SettlementReconciliationStatus.FINANCE_CONFIRMED,
        rmbAmount: recharge.amount,
        originalReceivedAmount,
        originalReceivedCurrency: account.currency,
        exceptionReason: null,
        invalidReason: null,
        financeNote: financeNote ? financeNote.slice(0, 500) : null,
        invalidatedBy: null,
        invalidatedAt: null,
        financeConfirmedBy: actorId,
        financeConfirmedAt: new Date(),
      };
      const reconciliation = existing
        ? await tx.settlementRechargeReconciliation.update({
            where: { id: existing.id },
            data,
          })
        : await tx.settlementRechargeReconciliation.create({
            data: { id: reconciliationId, rechargeId, ...data },
          });
      if (savedEvidence) {
        if (evidenceToReplace.length) {
          await tx.settlementReceiptEvidence.deleteMany({
            where: { reconciliationId: reconciliation.id },
          });
        }
        await tx.settlementReceiptEvidence.create({
          data: { reconciliationId: reconciliation.id, ...savedEvidence },
        });
      }
      await tx.settlementReconciliationEvent.create({
        data: {
          reconciliationId: reconciliation.id,
          fromStatus: priorStatus,
          toStatus: SettlementReconciliationStatus.FINANCE_CONFIRMED,
          actorDiscordId: actorId,
          note: isNegativeAdjustment
            ? `财务已独立处理负数 cash：${adjustmentNote.slice(0, 500)}${financeNote ? `；财务备注：${financeNote.slice(0, 500)}` : ""}`
            : priorStatus === SettlementReconciliationStatus.INVALIDATED
              ? `财务已撤销无效并重新确认实收。${financeNote ? `备注：${financeNote.slice(0, 500)}` : ""}`
              : `财务已上传凭证并分配收款账号。${financeNote ? `备注：${financeNote.slice(0, 500)}` : ""}`,
        },
      });
    });
  } catch (error) {
    if (savedEvidence)
      await fs
        .unlink(
          path.join(
            getSettlementReceiptStorageDir(),
            savedEvidence.storageFileName,
          ),
        )
        .catch(() => undefined);
    throw error;
  }

  if (evidenceToReplace.length) {
    await Promise.all(
      evidenceToReplace.map(({ storageFileName }) => {
        if (path.basename(storageFileName) !== storageFileName)
          return Promise.resolve();
        return fs
          .unlink(path.join(getSettlementReceiptStorageDir(), storageFileName))
          .catch(() => undefined);
      }),
    );
  }

  return redirectTo(
    redirect,
    "notice",
    isNegativeAdjustment
      ? `已独立计入本笔扣减 ${recharge.amount.toString()}，等待账号负责人确认。`
      : existing?.status === SettlementReconciliationStatus.INVALIDATED
        ? "已撤销无效并重新计入实收，等待账号负责人确认。"
        : "已计入实收并等待账号负责人确认。",
  );
}

async function financeInvalidate(formData: FormData, actorId: string) {
  financeOnly(actorId);
  const rechargeId = readText(formData, "rechargeId");
  const reason = readText(formData, "reason");
  const redirect = readText(formData, "redirectTo");
  if (!rechargeId || !reason) throw new Error("请填写无效原因。");

  const [recharge, existing] = await Promise.all([
    prisma.recharge.findFirst({
      where: {
        RechargeID: rechargeId,
        amount: { not: 0 },
        fromWhom: { in: [...MANUAL_RECHARGE_OPERATOR_IDS] },
        createdAt: newEntityOnlyTime(),
      },
      select: { RechargeID: true, fromWhom: true },
    }),
    prisma.settlementRechargeReconciliation.findUnique({
      where: { rechargeId },
    }),
  ]);
  if (!recharge) throw new Error("未找到有效的 cash 记录。");
  if (await isAutomatedRechargeReference(recharge.fromWhom)) {
    throw new Error(
      "ZPay 或 Stripe 自动充值由收益页统计，不能进入人工充值对账。",
    );
  }
  if (existing?.status === SettlementReconciliationStatus.INVALIDATED) {
    throw new Error("该充值已被标记为无效。");
  }

  await prisma.$transaction(async (tx) => {
    const priorStatus = existing?.status ?? null;
    const reconciliation = existing
      ? await tx.settlementRechargeReconciliation.update({
          where: { id: existing.id },
          data: {
            status: SettlementReconciliationStatus.INVALIDATED,
            invalidReason: reason.slice(0, 500),
            invalidatedBy: actorId,
            invalidatedAt: new Date(),
          },
        })
      : await tx.settlementRechargeReconciliation.create({
          data: {
            rechargeId,
            status: SettlementReconciliationStatus.INVALIDATED,
            invalidReason: reason.slice(0, 500),
            invalidatedBy: actorId,
            invalidatedAt: new Date(),
          },
        });
    await tx.settlementReconciliationEvent.create({
      data: {
        reconciliationId: reconciliation.id,
        fromStatus: priorStatus,
        toStatus: SettlementReconciliationStatus.INVALIDATED,
        actorDiscordId: actorId,
        note: reason.slice(0, 500),
      },
    });
  });

  return redirectTo(
    redirect,
    "notice",
    "已将本笔 cash 标为无效；不会改动老板的平台余额。",
  );
}

/** Finance may keep a disputed receipt counted, but it must return to the owner
 * queue for a fresh confirmation instead of silently clearing the dispute. */
async function financeRetryConfirm(formData: FormData, actorId: string) {
  financeOnly(actorId);
  const reconciliationId = readText(formData, "reconciliationId");
  const note = readText(formData, "note");
  const redirect = readText(formData, "redirectTo");
  if (!reconciliationId || !note) throw new Error("请填写财务复核说明。");

  const reconciliation =
    await prisma.settlementRechargeReconciliation.findUnique({
      where: { id: reconciliationId },
    });
  if (!reconciliation) throw new Error("未找到该异常对账记录。");
  if (reconciliation.status !== SettlementReconciliationStatus.OWNER_DISPUTED) {
    throw new Error("只有负责人提出异常的记录可以重新复核。");
  }

  const priorFinanceNote = reconciliation.financeNote?.trim();
  const financeNote = [priorFinanceNote, `复核：${note.slice(0, 500)}`]
    .filter(Boolean)
    .join("\n")
    .slice(0, 500);
  await prisma.$transaction(async (tx) => {
    await tx.settlementRechargeReconciliation.update({
      where: { id: reconciliationId },
      data: {
        status: SettlementReconciliationStatus.FINANCE_CONFIRMED,
        exceptionReason: null,
        financeNote,
        financeConfirmedBy: actorId,
        financeConfirmedAt: new Date(),
      },
    });
    await tx.settlementReconciliationEvent.create({
      data: {
        reconciliationId,
        fromStatus: SettlementReconciliationStatus.OWNER_DISPUTED,
        toStatus: SettlementReconciliationStatus.FINANCE_CONFIRMED,
        actorDiscordId: actorId,
        note: `财务复核后仍计入实收，等待负责人再次确认。${note.slice(0, 500)}`,
      },
    });
  });
  return redirectTo(
    redirect,
    "notice",
    "已完成财务复核，款项仍计入实收，等待负责人再次确认。",
  );
}

async function createAccount(formData: FormData, actorId: string) {
  financeOnly(actorId);
  const name = readText(formData, "name");
  const ownerDiscordId = readText(formData, "ownerDiscordId");
  const kind = readText(formData, "kind").toUpperCase();
  const currency = normalizeCurrency(readText(formData, "currency"));
  const redirect = readText(formData, "redirectTo");
  if (!name || !/^\d{17,20}$/.test(ownerDiscordId) || !kind || !currency) {
    throw new Error("请填写账号名称、负责人 Discord ID、类型和币种。");
  }
  await prisma.settlementAccount.create({
    data: {
      name: name.slice(0, 80),
      ownerDiscordId,
      kind: kind.slice(0, 32),
      currency,
    },
  });
  return redirectTo(redirect, "notice", "收款账号已创建并绑定负责人。");
}

async function ownerConfirm(formData: FormData, actorId: string) {
  const reconciliationId = readText(formData, "reconciliationId");
  const redirect = readText(formData, "redirectTo");
  const reconciliation =
    await prisma.settlementRechargeReconciliation.findUnique({
      where: { id: reconciliationId },
    });
  if (!reconciliation) throw new Error("未找到该对账记录。");
  assertOwnerOrFinance(reconciliation.ownerDiscordId, actorId);
  if (
    reconciliation.status !== SettlementReconciliationStatus.FINANCE_CONFIRMED
  ) {
    throw new Error("只有待负责人确认的记录可以确认收款。");
  }
  await prisma.$transaction(async (tx) => {
    await tx.settlementRechargeReconciliation.update({
      where: { id: reconciliationId },
      data: {
        status: SettlementReconciliationStatus.OWNER_CONFIRMED,
        ownerConfirmedBy: actorId,
        ownerConfirmedAt: new Date(),
      },
    });
    await tx.settlementReconciliationEvent.create({
      data: {
        reconciliationId,
        fromStatus: SettlementReconciliationStatus.FINANCE_CONFIRMED,
        toStatus: SettlementReconciliationStatus.OWNER_CONFIRMED,
        actorDiscordId: actorId,
        note: "账号负责人确认已收到款项。",
      },
    });
  });
  return redirectTo(redirect, "notice", "已确认收到款项。");
}

async function ownerRevokeConfirmation(formData: FormData, actorId: string) {
  const reconciliationId = readText(formData, "reconciliationId");
  const redirect = readText(formData, "redirectTo");
  const reconciliation =
    await prisma.settlementRechargeReconciliation.findUnique({
      where: { id: reconciliationId },
    });
  if (!reconciliation) throw new Error("未找到该对账记录。");
  assertOwnerOrFinance(reconciliation.ownerDiscordId, actorId);
  if (
    reconciliation.status !== SettlementReconciliationStatus.OWNER_CONFIRMED
  ) {
    throw new Error("只有已确认收款的记录可以撤回确认。");
  }

  await prisma.$transaction(async (tx) => {
    await tx.settlementRechargeReconciliation.update({
      where: { id: reconciliationId },
      data: {
        status: SettlementReconciliationStatus.FINANCE_CONFIRMED,
        ownerConfirmedBy: null,
        ownerConfirmedAt: null,
      },
    });
    await tx.settlementReconciliationEvent.create({
      data: {
        reconciliationId,
        fromStatus: SettlementReconciliationStatus.OWNER_CONFIRMED,
        toStatus: SettlementReconciliationStatus.FINANCE_CONFIRMED,
        actorDiscordId: actorId,
        note: "撤回已确认收款，重新等待负责人确认。",
      },
    });
  });
  return redirectTo(
    redirect,
    "notice",
    "已撤回确认；这笔款项已回到待确认收款，暂时仍计入实收。",
  );
}

async function ownerDispute(formData: FormData, actorId: string) {
  const reconciliationId = readText(formData, "reconciliationId");
  const reason = readText(formData, "reason");
  const redirect = readText(formData, "redirectTo");
  if (!reason) throw new Error("请填写异常原因。");
  const reconciliation =
    await prisma.settlementRechargeReconciliation.findUnique({
      where: { id: reconciliationId },
    });
  if (!reconciliation) throw new Error("未找到该对账记录。");
  assertOwnerOrFinance(reconciliation.ownerDiscordId, actorId);
  if (
    reconciliation.status !== SettlementReconciliationStatus.FINANCE_CONFIRMED
  ) {
    throw new Error("该记录当前不能提出异常。");
  }
  await prisma.$transaction(async (tx) => {
    await tx.settlementRechargeReconciliation.update({
      where: { id: reconciliationId },
      data: {
        status: SettlementReconciliationStatus.OWNER_DISPUTED,
        exceptionReason: reason.slice(0, 500),
        ownerDisputedBy: actorId,
        ownerDisputedAt: new Date(),
      },
    });
    await tx.settlementReconciliationEvent.create({
      data: {
        reconciliationId,
        fromStatus: SettlementReconciliationStatus.FINANCE_CONFIRMED,
        toStatus: SettlementReconciliationStatus.OWNER_DISPUTED,
        actorDiscordId: actorId,
        note: reason.slice(0, 500),
      },
    });
  });
  return redirectTo(
    redirect,
    "notice",
    "异常已反馈给财务；金额暂时仍计入应有总额。",
  );
}

async function createCashExpense(formData: FormData, actorId: string) {
  financeOnly(actorId);
  const accountId = readText(formData, "accountId");
  const amount = parsePositiveDecimal(readText(formData, "amount"));
  const note = readText(formData, "note");
  const actualPaidOn = parseActualPaidOn(readText(formData, "actualPaidOn"));
  const redirect = readText(formData, "redirectTo");
  if (!accountId || !amount || !note) {
    throw new Error("请选择支出账号，并填写金额和备注。");
  }
  if (note.startsWith(PRIOR_PERIOD_ADJUSTMENT_PREFIX)) {
    throw new Error('备注不能使用系统保留的“前期调整”前缀');
  }
  if (!actualPaidOn) throw new Error("请选择有效的实际付款日期。");
  const account = await prisma.settlementAccount.findFirst({
    where: { id: accountId, active: true },
  });
  if (!account) {
    throw new Error("请选择有效的收款账号。");
  }
  const savedNote = note.slice(0, 500);
  const originalMonthKey = actualPaidOn.monthKey;
  const bookedMonthKey = await resolveManualExpenseBookingMonth(originalMonthKey);
  await withMonthlyReportLocks([originalMonthKey, bookedMonthKey], async () => {
    if (await resolveManualExpenseBookingMonth(originalMonthKey) !== bookedMonthKey) {
      throw new Error("月份确认状态已变化，请刷新后重试。");
    }
    await prisma.$transaction(async (tx) => {
      const manualExpense = await tx.monthlyManualExpense.create({
        data: {
          monthKey: originalMonthKey,
          amount,
          note: savedNote,
          operatorId: actorId,
        },
      });
      if (bookedMonthKey !== originalMonthKey) {
        await tx.monthlyManualExpense.create({
          data: {
            monthKey: bookedMonthKey,
            amount,
            note: priorPeriodAdjustmentNote(originalMonthKey, savedNote, manualExpense.id),
            cashFlowCorrection: true,
            operatorId: actorId,
          },
        });
      }
      await tx.settlementCashExpense.create({
        data: {
          accountId: account.id,
          ownerDiscordId: account.ownerDiscordId,
          amount,
          note: savedNote,
          actualPaidOn: actualPaidOn.date,
          monthlyManualExpenseId: manualExpense.id,
          status: SettlementCashExpenseStatus.PENDING_OWNER_CONFIRMATION,
          createdBy: actorId,
        },
      });
    });
  });
  try {
    await generateStoredMonthlyFinancialReports({ monthKey: bookedMonthKey, force: true });
  } catch (error) {
    console.error("Failed to refresh monthly report after cash expense creation", error);
  }
  return redirectTo(
    redirect,
    "notice",
    "现金支出已登记并从负责人总额扣除，等待对应负责人确认。",
  );
}

async function confirmCashExpense(formData: FormData, actorId: string) {
  const expenseId = readText(formData, "expenseId");
  const redirect = readText(formData, "redirectTo");
  const expense = await prisma.settlementCashExpense.findUnique({
    where: { id: expenseId },
  });
  if (!expense) throw new Error("未找到该现金支出记录。");
  assertOwnerOrFinance(expense.ownerDiscordId, actorId);
  if (
    expense.status !== SettlementCashExpenseStatus.PENDING_OWNER_CONFIRMATION
  ) {
    throw new Error("该现金支出已经处理。");
  }
  await prisma.settlementCashExpense.update({
    where: { id: expenseId },
    data: {
      status: SettlementCashExpenseStatus.OWNER_CONFIRMED,
      ownerConfirmedBy: actorId,
      ownerConfirmedAt: new Date(),
    },
  });
  return redirectTo(
    redirect,
    "notice",
    "已确认现金支出；金额此前已在登记时从负责人应有总额扣除。",
  );
}

async function revokeCashExpenseConfirmation(formData: FormData, actorId: string) {
  const expenseId = readText(formData, "expenseId");
  const reason = readText(formData, "reason");
  const redirect = readText(formData, "redirectTo");
  if (!expenseId || !reason) throw new Error("撤回原因");
  const expense = await prisma.settlementCashExpense.findUnique({ where: { id: expenseId } });
  if (!expense) throw new Error("未找到该现金支出记录。");
  assertOwnerOrFinance(expense.ownerDiscordId, actorId);
  if (expense.status !== SettlementCashExpenseStatus.OWNER_CONFIRMED) {
    throw new Error("该现金支出已经处理。");
  }
  await prisma.$transaction(async (tx) => {
    const updated = await tx.settlementCashExpense.updateMany({
      where: { id: expenseId, status: SettlementCashExpenseStatus.OWNER_CONFIRMED, ownerConfirmedAt: expense.ownerConfirmedAt },
      data: { status: SettlementCashExpenseStatus.PENDING_OWNER_CONFIRMATION, ownerConfirmedBy: null, ownerConfirmedAt: null },
    });
    if (updated.count !== 1) throw new Error("该现金支出已经处理。");
    await tx.settlementReversal.create({
      data: {
        id: `cash-confirmation:${expense.id}:${randomUUID()}`,
        kind: "CASH_CONFIRMATION",
        targetId: expense.id,
        actorDiscordId: actorId,
        reason: reason.slice(0, 500),
        originalActorId: expense.ownerConfirmedBy,
        originalAt: expense.ownerConfirmedAt,
      },
    });
  });
  return redirectTo(redirect, "notice", "支出确认已撤回");
}

async function disputeCashExpense(formData: FormData, actorId: string) {
  const expenseId = readText(formData, "expenseId");
  const reason = readText(formData, "reason");
  const redirect = readText(formData, "redirectTo");
  if (!expenseId || !reason) throw new Error("请填写现金支出有误的原因。");
  const expense = await prisma.settlementCashExpense.findUnique({
    where: { id: expenseId },
  });
  if (!expense) throw new Error("未找到该现金支出记录。");
  assertOwnerOrFinance(expense.ownerDiscordId, actorId);
  if (
    expense.status !== SettlementCashExpenseStatus.PENDING_OWNER_CONFIRMATION
  ) {
    throw new Error("该现金支出已经处理。");
  }
  await prisma.settlementCashExpense.update({
    where: { id: expenseId },
    data: {
      status: SettlementCashExpenseStatus.OWNER_DISPUTED,
      ownerDisputedBy: actorId,
      ownerDisputedAt: new Date(),
      disputeReason: reason.slice(0, 500),
    },
  });
  return redirectTo(
    redirect,
    "notice",
    "已反馈现金支出错误给主财务；金额暂时仍从负责人总额扣除。",
  );
}

async function voidCashExpense(formData: FormData, actorId: string) {
  financeOnly(actorId);
  const expenseId = readText(formData, "expenseId");
  const reason = readText(formData, "reason");
  const redirect = readText(formData, "redirectTo");
  if (!expenseId || !reason) throw new Error("请填写撤销原因。");
  const expense = await prisma.settlementCashExpense.findUnique({
    where: { id: expenseId },
    include: { monthlyManualExpense: true },
  });
  if (!expense) throw new Error("该现金支出已经确认、撤销或不存在，不能再次撤销。");
  const original = expense.monthlyManualExpense;
  const confirmed = original ? await readConfirmedMonthlyReport(original.monthKey) : null;
  const bookedMonthKey = confirmed ? await currentOpenFinancialMonthKey() : original?.monthKey;
  const voidRecord = async () => {
    await prisma.$transaction(async (tx) => {
      const updated = await tx.settlementCashExpense.updateMany({
        where: {
          id: expenseId,
          status: {
            in: [
              SettlementCashExpenseStatus.PENDING_OWNER_CONFIRMATION,
              SettlementCashExpenseStatus.OWNER_DISPUTED,
              SettlementCashExpenseStatus.OWNER_CONFIRMED,
            ],
          },
        },
        data: {
          status: SettlementCashExpenseStatus.VOIDED,
          voidedBy: actorId,
          voidedAt: new Date(),
          voidReason: reason.slice(0, 500),
        },
      });
      if (!updated.count) throw new Error("该现金支出已经确认、撤销或不存在，不能再次撤销。");
      if (!original) return;
      const manualUpdated = await tx.monthlyManualExpense.updateMany({
        where: { id: original.id, voidedAt: null, updatedAt: original.updatedAt },
        data: { voidedAt: new Date(), operatorId: actorId },
      });
      if (manualUpdated.count !== 1) throw new Error("记录已被其他人修改，请刷新后重试。");
      if (confirmed && bookedMonthKey) {
        await tx.monthlyManualExpense.create({
          data: {
            monthKey: bookedMonthKey,
            amount: original.amount.neg(),
            note: priorPeriodAdjustmentNote(original.monthKey, original.note, original.id),
            cashFlowCorrection: true,
            operatorId: actorId,
          },
        });
      }
    });
  };
  if (original && bookedMonthKey) {
    await withMonthlyReportLocks([original.monthKey, bookedMonthKey], async () => {
      if (Boolean(await readConfirmedMonthlyReport(original.monthKey)) !== Boolean(confirmed) ||
          (confirmed && await currentOpenFinancialMonthKey() !== bookedMonthKey)) {
        throw new Error("月份确认状态已变化，请刷新后重试。");
      }
      await voidRecord();
    });
    try {
      await generateStoredMonthlyFinancialReports({ monthKey: bookedMonthKey, force: true });
    } catch (error) {
      console.error("Failed to refresh monthly report after cash expense void", error);
    }
  } else {
    await voidRecord();
  }
  return redirectTo(redirect, "notice", "已撤销现金支出，负责人总额已恢复。");
}

async function createTransfer(formData: FormData, actorId: string) {
  const fromAccountId = readText(formData, "fromAccountId");
  const toAccountId = readText(formData, "toAccountId");
  const amount = parsePositiveDecimal(readText(formData, "amount"));
  const redirect = readText(formData, "redirectTo");
  if (
    !fromAccountId ||
    !toAccountId ||
    fromAccountId === toAccountId ||
    !amount
  ) {
    throw new Error("请选择不同的转出、转入账号并填写有效金额。");
  }
  const accounts = await prisma.settlementAccount.findMany({
    where: { id: { in: [fromAccountId, toAccountId] }, active: true },
  });
  const from = accounts.find((account) => account.id === fromAccountId);
  const to = accounts.find((account) => account.id === toAccountId);
  if (
    !from ||
    !to ||
    !isRmbCurrency(from.currency) ||
    !isRmbCurrency(to.currency)
  ) {
    throw new Error("内部转账仅支持两个有效人民币账号。");
  }
  assertOwnerOrFinance(from.ownerDiscordId, actorId);
  if (from.ownerDiscordId === to.ownerDiscordId)
    throw new Error("仅支持转入其他负责人的账号。");
  await prisma.settlementAccountTransfer.create({
    data: { fromAccountId, toAccountId, amount, initiatedBy: actorId },
  });
  return redirectTo(redirect, "notice", "转账已提交，等待收款账号负责人确认。");
}

async function confirmTransfer(
  formData: FormData,
  actorId: string,
  disputed: boolean,
) {
  const transferId = readText(formData, "transferId");
  const reason = readText(formData, "reason");
  const redirect = readText(formData, "redirectTo");
  if (disputed && !reason) throw new Error("请填写未收到转账的原因。");
  const transfer = await prisma.settlementAccountTransfer.findUnique({
    where: { id: transferId },
    include: { toAccount: true },
  });
  if (!transfer) throw new Error("未找到转账记录。");
  assertOwnerOrFinance(transfer.toAccount.ownerDiscordId, actorId);
  if (
    transfer.status !== SettlementTransferStatus.PENDING_RECEIVER_CONFIRMATION
  ) {
    throw new Error("该转账已经处理。");
  }
  await prisma.settlementAccountTransfer.update({
    where: { id: transferId },
    data: disputed
      ? {
          status: SettlementTransferStatus.RECEIVER_DISPUTED,
          receiverDisputedBy: actorId,
          receiverDisputedAt: new Date(),
          disputeReason: reason.slice(0, 500),
        }
      : {
          status: SettlementTransferStatus.RECEIVER_CONFIRMED,
          receiverConfirmedBy: actorId,
          receiverConfirmedAt: new Date(),
        },
  });
  return redirectTo(
    redirect,
    "notice",
    disputed ? "已标记转账异常。" : "已确认收到内部转账。",
  );
}

async function revokeTransfer(formData: FormData, actorId: string) {
  financeOnly(actorId);
  const transferId = readText(formData, "transferId");
  const reason = readText(formData, "reason");
  const redirect = readText(formData, "redirectTo");
  if (!transferId || !reason) throw new Error("撤回原因");
  const transfer = await prisma.settlementAccountTransfer.findUnique({ where: { id: transferId } });
  if (!transfer || transfer.status !== SettlementTransferStatus.RECEIVER_CONFIRMED) {
    throw new Error("该转账已经处理。");
  }
  await prisma.$transaction(async (tx) => {
    const updated = await tx.settlementAccountTransfer.updateMany({
      where: { id: transferId, status: SettlementTransferStatus.RECEIVER_CONFIRMED },
      data: { status: SettlementTransferStatus.CANCELED, canceledAt: new Date(), canceledBy: actorId },
    });
    if (updated.count !== 1) throw new Error("该转账已经处理。");
    await tx.settlementReversal.create({
      data: {
        id: `transfer:${transfer.id}`,
        kind: "TRANSFER",
        targetId: transfer.id,
        actorDiscordId: actorId,
        reason: reason.slice(0, 500),
        originalActorId: transfer.receiverConfirmedBy,
        originalAt: transfer.receiverConfirmedAt,
      },
    });
  });
  return redirectTo(redirect, "notice", "转账已撤回");
}

async function recordForexRecovery(formData: FormData, actorId: string) {
  financeOnly(actorId);
  const fromAccountId = readText(formData, "fromAccountId");
  const toAccountId = readText(formData, "toAccountId");
  const foreignAmount = parsePositiveDecimal(
    readText(formData, "foreignAmount"),
  );
  const rmbAmount = parsePositiveDecimal(readText(formData, "rmbAmount"));
  const note = readText(formData, "note");
  const redirect = readText(formData, "redirectTo");
  if (!fromAccountId || !toAccountId || !foreignAmount || !rmbAmount) {
    throw new Error("请填写外币来源、人民币去向以及两种金额。");
  }
  const accounts = await prisma.settlementAccount.findMany({
    where: { id: { in: [fromAccountId, toAccountId] }, active: true },
  });
  const from = accounts.find((account) => account.id === fromAccountId);
  const to = accounts.find((account) => account.id === toAccountId);
  if (
    !from ||
    !to ||
    isRmbCurrency(from.currency) ||
    !isRmbCurrency(to.currency)
  ) {
    throw new Error("外汇归还必须从外币账号进入有效的人民币账号。");
  }
  await prisma.settlementForexRecovery.create({
    data: {
      fromAccountId,
      toAccountId,
      foreignAmount,
      foreignCurrency: from.currency,
      rmbAmount,
      recoveredAt: new Date(),
      note: note ? note.slice(0, 500) : null,
      recordedBy: actorId,
    },
  });
  return redirectTo(redirect, "notice", "外汇归还已记入目标人民币账号。");
}

async function revokeForexRecovery(formData: FormData, actorId: string) {
  financeOnly(actorId);
  const recoveryId = readText(formData, "recoveryId");
  const reason = readText(formData, "reason");
  const redirect = readText(formData, "redirectTo");
  if (!recoveryId || !reason) throw new Error("撤回原因");
  const recovery = await prisma.settlementForexRecovery.findUnique({ where: { id: recoveryId } });
  if (!recovery) throw new Error("操作失败，请稍后再试。");
  const created = await prisma.settlementReversal.createMany({
    data: [{
      id: `forex:${recovery.id}`,
      kind: "FOREX",
      targetId: recovery.id,
      actorDiscordId: actorId,
      reason: reason.slice(0, 500),
      originalActorId: recovery.recordedBy,
      originalAt: recovery.recoveredAt,
    }],
    skipDuplicates: true,
  });
  if (created.count !== 1) throw new Error("操作失败，请稍后再试。");
  return redirectTo(redirect, "notice", "外汇归还已撤回");
}

async function applyWithdrawalSettlementChange(action: (occurredAt: Date) => Promise<void>) {
  const occurredAt = new Date();
  const month = getCentralEuropeanMonthParts(occurredAt);
  const monthKey = formatCentralEuropeanMonthKey(month.year, month.month);
  await withMonthlyReportLocks([monthKey], async () => {
    if (await readConfirmedMonthlyReport(monthKey)) {
      throw new Error("月份确认状态已变化，请刷新后重试。");
    }
    await action(occurredAt);
  });
  try {
    await generateStoredMonthlyFinancialReports({ monthKey, force: true });
  } catch (error) {
    console.error("Failed to refresh monthly report after withdrawal settlement", error);
  }
}

async function markPayoutPaid(formData: FormData, actorId: string) {
  const withdrawalId = readText(formData, "withdrawalId");
  const redirect = readText(formData, "redirectTo");
  const withdrawal = await prisma.withdraw.findFirst({
    where: { id: withdrawalId, createdAt: newEntityOnlyTime() },
    select: { id: true, amount: true, method: true },
  });
  if (!withdrawal) throw new Error("未找到新开业后的提现申请。");
  const responsibleOwner = resolveWithdrawalSettlementOwner(withdrawal.method);
  if (!responsibleOwner)
    throw new Error("该提现方式不属于微信或支付宝负责人队列。");
  assertOwnerOrFinance(responsibleOwner, actorId);
  await applyWithdrawalSettlementChange(async (paidAt) => {
    await prisma.$transaction(async (tx) => {
      const locked = await lockSettlementWithdrawalTx(tx, withdrawalId);
      if (!locked) throw new Error("未找到新开业后的提现申请。");
      if (locked.forfeiture) throw new Error("这笔提现已没收，不能再发放。");
      const prior = locked.settlementPayout;
      if (!prior) {
        await tx.settlementWithdrawalPayout.create({
          data: {
            withdrawalId,
            ownerDiscordId: responsibleOwner,
            amount: locked.amount,
            status: SettlementPayoutStatus.PAID,
            paidBy: actorId,
            paidAt,
          },
        });
        return;
      }
      if (prior.status !== SettlementPayoutStatus.VOIDED) throw new Error("操作失败，请稍后再试。");
      const reversalId = `payout:${prior.id}:${prior.paidAt.getTime()}`;
      if (!await tx.settlementReversal.findUnique({ where: { id: reversalId } })) {
        await tx.settlementReversal.create({
          data: {
            id: reversalId,
            kind: "PAYOUT",
            targetId: prior.id,
            actorDiscordId: prior.voidedBy ?? actorId,
            reason: prior.voidReason ?? "",
            originalActorId: prior.paidBy,
            originalAt: prior.paidAt,
            createdAt: prior.voidedAt ?? new Date(),
          },
        });
      }
      const updated = await tx.settlementWithdrawalPayout.updateMany({
        where: { id: prior.id, status: SettlementPayoutStatus.VOIDED },
        data: {
          status: SettlementPayoutStatus.PAID,
          paidBy: actorId,
          paidAt,
          voidedBy: null,
          voidedAt: null,
          voidReason: null,
        },
      });
      if (updated.count !== 1) throw new Error("操作失败，请稍后再试。");
    });
  });
  return redirectTo(
    redirect,
    "notice",
    "已标记提现发放；金额已从负责人应有总额扣除。",
  );
}

async function voidPayout(formData: FormData, actorId: string) {
  financeOnly(actorId);
  const payoutId = readText(formData, "payoutId");
  const reason = readText(formData, "reason");
  const redirect = readText(formData, "redirectTo");
  if (!payoutId || !reason) throw new Error("请填写撤销原因。");
  const payout = await prisma.settlementWithdrawalPayout.findUnique({ where: { id: payoutId } });
  if (!payout || payout.status !== SettlementPayoutStatus.PAID) {
    throw new Error("该提现发放记录已经撤销或不存在。");
  }
  await applyWithdrawalSettlementChange(async (voidedAt) => {
    await prisma.$transaction(async (tx) => {
      await lockSettlementWithdrawalTx(tx, payout.withdrawalId);
      const updated = await tx.settlementWithdrawalPayout.updateMany({
        where: { id: payoutId, status: SettlementPayoutStatus.PAID, paidAt: payout.paidAt },
        data: {
          status: SettlementPayoutStatus.VOIDED,
          voidedBy: actorId,
          voidedAt,
          voidReason: reason.slice(0, 500),
        },
      });
      if (updated.count !== 1) throw new Error("该提现发放记录已经撤销或不存在。");
      await tx.settlementReversal.create({
        data: {
          id: `payout:${payout.id}:${payout.paidAt.getTime()}`,
          kind: "PAYOUT",
          targetId: payout.id,
          actorDiscordId: actorId,
          reason: reason.slice(0, 500),
          originalActorId: payout.paidBy,
          originalAt: payout.paidAt,
          createdAt: voidedAt,
        },
      });
    });
  });
  return redirectTo(
    redirect,
    "notice",
    "提现发放已撤回",
  );
}

async function forfeitWithdrawal(formData: FormData, actorId: string) {
  financeOnly(actorId);
  try {
    await applyWithdrawalSettlementChange(async (occurredAt) => {
      await prisma.$transaction(async (tx) => {
        await forfeitWithdrawalTx(tx, {
          withdrawalId: readText(formData, "withdrawalId"),
          actorId,
          reason: readText(formData, "reason"),
          occurredAt,
        });
      });
    });
  } catch (error) {
    if (!(error instanceof WithdrawalForfeitureError)) throw error;
    const messages: Record<WithdrawalForfeitureError["code"], string> = {
      FORBIDDEN: "只有财务管理员可以执行此操作。",
      REASON_REQUIRED: "请填写没收原因。",
      REASON_TOO_LONG: "没收原因不能超过500字。",
      NOT_FOUND: "未找到新开业后的提现申请。",
      ALREADY_PAID: "这笔提现已发放，不能没收。",
      ALREADY_FORFEITED: "这笔提现已经没收，请勿重复操作。",
    };
    throw new Error(messages[error.code]);
  }
  return redirectTo(readText(formData, "redirectTo"), "notice", "已没收提现，金额已计入本月收入。");
}

export async function POST(request: NextRequest) {
  const session = await getServerSession();
  if (!session?.discordId)
    return NextResponse.json({ error: "无权访问" }, { status: 403 });
  const formData = await request.formData();
  const action = readText(formData, "action");
  const redirect = readText(formData, "redirectTo");
  try {
    switch (action) {
      case "finance-confirm":
        return await financeConfirm(formData, session.discordId);
      case "finance-invalidate":
        return await financeInvalidate(formData, session.discordId);
      case "finance-retry-confirm":
        return await financeRetryConfirm(formData, session.discordId);
      case "account-create":
        return await createAccount(formData, session.discordId);
      case "owner-confirm":
        return await ownerConfirm(formData, session.discordId);
      case "owner-revoke-confirm":
        return await ownerRevokeConfirmation(formData, session.discordId);
      case "owner-dispute":
        return await ownerDispute(formData, session.discordId);
      case "cash-expense-create":
        return await createCashExpense(formData, session.discordId);
      case "cash-expense-confirm":
        return await confirmCashExpense(formData, session.discordId);
      case "cash-expense-revoke-confirm":
        return await revokeCashExpenseConfirmation(formData, session.discordId);
      case "cash-expense-dispute":
        return await disputeCashExpense(formData, session.discordId);
      case "cash-expense-void":
        return await voidCashExpense(formData, session.discordId);
      case "transfer-create":
        return await createTransfer(formData, session.discordId);
      case "transfer-confirm":
        return await confirmTransfer(formData, session.discordId, false);
      case "transfer-revoke":
        return await revokeTransfer(formData, session.discordId);
      case "transfer-dispute":
        return await confirmTransfer(formData, session.discordId, true);
      case "forex-recovery":
        return await recordForexRecovery(formData, session.discordId);
      case "forex-revoke":
        return await revokeForexRecovery(formData, session.discordId);
      case "payout-paid":
        return await markPayoutPaid(formData, session.discordId);
      case "payout-void":
        return await voidPayout(formData, session.discordId);
      case "payout-forfeit":
        return await forfeitWithdrawal(formData, session.discordId);
      default:
        throw new Error("未知操作。");
    }
  } catch (error) {
    const message =
      error instanceof Error ? error.message : "操作失败，请稍后再试。";
    return redirectTo(redirect, "error", message);
  }
}

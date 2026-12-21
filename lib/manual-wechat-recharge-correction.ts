import { type DlmAdminOperation, DlmAdminOperationStatus, DlmAdminOperationType, Prisma } from '@prisma/client';

import { applyDlmWalletDeltaTx, getDlmWalletSnapshotTx } from '@/lib/dlm-wallet';
import { lockDlmWalletsTx } from '@/lib/dlm-wallet-lock';
import { recordWalletTransaction } from '@/lib/wallet-ledger-write';
import { prisma } from '@/lib/prisma';
import { isManualRequestRace, MANUAL_WECHAT_REQUEST_CONFLICT, normalizeManualWechatRequestId } from './manual-wechat-request';

const DEC = (value: Prisma.Decimal | number | string) => new Prisma.Decimal(value);
const cleanText = (value: unknown, maxLength: number) => String(value ?? '').trim().slice(0, maxLength);
const CORRECTION_ACTION = 'CORRECT_WRONG_BOSS_RECHARGE';

const asPositiveMoney = (value: unknown) => {
  const raw = String(value ?? '').trim();
  if (!/^\d+(?:\.\d{1,2})?$/.test(raw)) return null;
  const amount = DEC(raw);
  return amount.gt(0) && amount.lte(1_000_000) ? amount : null;
};

/** Appends an auditable debit/credit pair; it never overwrites the original recharge. */
export const correctManualWechatBossRecharge = async (params: {
  requestId: string;
  operatorDiscordId: string;
  sourceOperationId: string;
  targetDlmId: string;
  reason: string;
}) => {
  const requestId = normalizeManualWechatRequestId(params.requestId);
  const operatorDiscordId = cleanText(params.operatorDiscordId, 32);
  const sourceOperationId = cleanText(params.sourceOperationId, 100);
  const targetDlmId = cleanText(params.targetDlmId, 100);
  const reason = cleanText(params.reason, 500);
  if (!requestId || !operatorDiscordId || !sourceOperationId || !targetDlmId || !reason) {
    throw new Error('请选择原充值记录和正确老板，并填写更正原因。');
  }

  const replay = (previous: DlmAdminOperation) => {
    const details = previous.details as Record<string, unknown> | null;
    const result = previous.result as Record<string, unknown> | null;
    if (previous.type !== DlmAdminOperationType.MANUAL_WECHAT_RECHARGE ||
        previous.sourceOperationId !== sourceOperationId || previous.operatorDiscordId !== operatorDiscordId ||
        previous.dlmId !== targetDlmId || details?.action !== CORRECTION_ACTION ||
        details.targetDlmId !== targetDlmId || details.reason !== reason) {
      throw new Error(MANUAL_WECHAT_REQUEST_CONFLICT);
    }
    if (previous.status !== DlmAdminOperationStatus.COMPLETED || !result) {
      throw new Error(`该请求已${previous.status === DlmAdminOperationStatus.PENDING ? '提交处理中' : '失败'}，请刷新页面后重新提交。`);
    }
    if (result.targetDlmId !== targetDlmId || typeof result.sourceDlmId !== 'string' ||
        result.sourceDlmId !== details.sourceDlmId || typeof result.originalRechargeId !== 'string' ||
        result.originalRechargeId !== details.originalRechargeId || !asPositiveMoney(result.amount)) {
      throw new Error(MANUAL_WECHAT_REQUEST_CONFLICT);
    }
    return { result: result as Record<string, string>, replayed: true };
  };

  try {
    return await prisma.$transaction(async (tx) => {
      // Check both unique keys in the same snapshot as the wallet transfer.
      const previous = await tx.dlmAdminOperation.findUnique({ where: { requestId } });
      if (previous) return replay(previous);
      const sourceOperation = await tx.dlmAdminOperation.findUnique({
        where: { id: sourceOperationId },
        select: { id: true, dlmId: true, type: true, status: true, sourceOperationId: true, receiptReference: true, result: true },
      });
      if (!sourceOperation || sourceOperation.type !== DlmAdminOperationType.MANUAL_WECHAT_RECHARGE ||
          sourceOperation.status !== DlmAdminOperationStatus.COMPLETED || sourceOperation.sourceOperationId) {
        throw new Error('未找到可更正的微信人工充值记录。');
      }
      if (sourceOperation.dlmId === targetDlmId) throw new Error('原老板和正确老板不能是同一个账户。');

      const sourceResult = sourceOperation.result as { amount?: unknown; rechargeId?: unknown } | null;
      const amount = asPositiveMoney(sourceResult?.amount);
      const originalRechargeId = cleanText(sourceResult?.rechargeId, 100);
      if (!amount || !originalRechargeId) throw new Error('原充值记录缺少有效金额或编号，无法自动更正。');

      const [sourceBoss, targetBoss, existingCorrection] = await Promise.all([
        tx.manualWechatBoss.findUnique({ where: { dlmId: sourceOperation.dlmId }, include: { dlmUser: { select: { discordUserId: true } } } }),
        tx.manualWechatBoss.findUnique({ where: { dlmId: targetDlmId }, include: { dlmUser: { select: { discordUserId: true } } } }),
        tx.dlmAdminOperation.findUnique({ where: { sourceOperationId } }),
      ]);
      if (!sourceBoss || !targetBoss) throw new Error('原老板或正确老板账户不存在。');
      if (existingCorrection) throw new Error('该笔充值已更正，不能重复操作。');

      await lockDlmWalletsTx(tx, [
        { dlmId: sourceOperation.dlmId, discordUserId: sourceBoss.dlmUser.discordUserId },
        { dlmId: targetDlmId, discordUserId: targetBoss.dlmUser.discordUserId },
      ]);

      const sourceBefore = await getDlmWalletSnapshotTx(tx, { dlmId: sourceOperation.dlmId, discordUserId: sourceBoss.dlmUser.discordUserId });
      if (sourceBefore.totalBalance.lt(amount)) throw new Error(`原老板当前余额不足 ¥${amount.toFixed(2)}，不能更正；请先人工核实已使用金额。`);
      if (sourceBefore.recharge.lt(amount)) throw new Error('原老板累计充值余额不足，无法安全更正该笔充值。');
      const targetBefore = await getDlmWalletSnapshotTx(tx, { dlmId: targetDlmId, discordUserId: targetBoss.dlmUser.discordUserId });
      const sourceAfter = await applyDlmWalletDeltaTx(tx, {
        dlmId: sourceOperation.dlmId, discordUserId: sourceBoss.dlmUser.discordUserId,
        rechargeDelta: amount.negated(), totalBalanceDelta: amount.negated(),
      });
      const targetAfter = await applyDlmWalletDeltaTx(tx, {
        dlmId: targetDlmId, discordUserId: targetBoss.dlmUser.discordUserId,
        rechargeDelta: amount, totalBalanceDelta: amount,
      });
      const [sourceRecharge, targetRecharge, sourceLedger, targetLedger] = await Promise.all([
        tx.recharge.create({ data: { amount: amount.negated(), dlmId: sourceOperation.dlmId, toWhom: sourceOperation.dlmId, fromWhom: operatorDiscordId }, select: { RechargeID: true } }),
        tx.recharge.create({ data: { amount, dlmId: targetDlmId, toWhom: targetDlmId, fromWhom: operatorDiscordId }, select: { RechargeID: true } }),
        recordWalletTransaction(tx, {
          discordId: sourceBoss.dlmUser.discordUserId, dlmId: sourceOperation.dlmId, thirdPartydiscordId: operatorDiscordId,
          balanceBefore: sourceBefore.totalBalance, amountChange: amount.negated(), balanceAfter: sourceAfter.totalBalance, typeOfTransaction: '充值回退',
        }, { walletBefore: sourceBefore, walletAfter: sourceAfter }),
        recordWalletTransaction(tx, {
          discordId: targetBoss.dlmUser.discordUserId, dlmId: targetDlmId, thirdPartydiscordId: operatorDiscordId,
          balanceBefore: targetBefore.totalBalance, amountChange: amount, balanceAfter: targetAfter.totalBalance, typeOfTransaction: '充值',
        }, { walletBefore: targetBefore, walletAfter: targetAfter }),
      ]);
      const resultPayload = {
        amount: amount.toFixed(2), originalRechargeId, sourceDlmId: sourceOperation.dlmId, targetDlmId,
        sourceBalanceAfter: sourceAfter.totalBalance.toFixed(2), targetBalanceAfter: targetAfter.totalBalance.toFixed(2),
        sourceRechargeId: sourceRecharge.RechargeID, targetRechargeId: targetRecharge.RechargeID,
        sourceTransactionId: sourceLedger.transactionId, targetTransactionId: targetLedger.transactionId,
      };
      await tx.dlmAdminOperation.create({
        data: {
          requestId, sourceOperationId, receiptReference: sourceOperation.receiptReference, dlmId: targetDlmId, operatorDiscordId,
          type: DlmAdminOperationType.MANUAL_WECHAT_RECHARGE, status: DlmAdminOperationStatus.COMPLETED,
          details: { action: CORRECTION_ACTION, reason, originalRechargeId, sourceDlmId: sourceOperation.dlmId, targetDlmId } as Prisma.InputJsonValue,
          result: resultPayload as Prisma.InputJsonValue,
        },
      });
      return { result: resultPayload, replayed: false };
    }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
  } catch (error: unknown) {
    if (isManualRequestRace(error)) {
      const racedRequest = await prisma.dlmAdminOperation.findUnique({ where: { requestId } });
      if (racedRequest) return replay(racedRequest);
      const correction = await prisma.dlmAdminOperation.findUnique({ where: { sourceOperationId } });
      if (correction?.requestId === requestId) return replay(correction);
      if (correction) throw new Error('该笔充值已更正，不能重复操作。');
    }
    throw error;
  }
};

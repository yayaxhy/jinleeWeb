import type { Prisma } from '@prisma/client';
import { lockDlmWalletsTx } from './dlm-wallet-lock';
import { lockDlmWalletForUpdateTx } from './dlm-wallet';
import { usesBonusWallet } from './order-discount-funding';

/** The caller holds the Order lock. Payment and receipt DLM IDs follow asset transfers. */
export async function verifyFundedOrderPaymentTx(
  tx: Prisma.TransactionClient,
  order: { id: string; grossAmount: Prisma.Decimal | null; workerId: string },
  ownerDlmId: string,
  requesterDiscordId?: string | null,
) {
  const audit = await tx.orderAudit.findUnique({ where: { orderId: order.id } });
  if (!audit?.hostIndividualTransactionId || !audit.workerIndividualTransactionId ||
      audit.hostIndividualTransactionId === audit.workerIndividualTransactionId ||
      audit.workerId !== order.workerId || !order.grossAmount?.eq(audit.gross)) return null;

  const identity = { dlmId: true, discordUserId: true } as const;
  const [owner, worker] = await Promise.all([
    tx.dlmUser.findUnique({ where: { dlmId: ownerDlmId }, select: identity }),
    tx.dlmUser.findUnique({ where: { discordUserId: order.workerId }, select: identity }),
  ]);
  if (!owner || !worker?.discordUserId ||
      (requesterDiscordId !== undefined && owner.discordUserId !== requesterDiscordId)) return null;
  await lockDlmWalletsTx(tx, [owner, worker]);
  // A detached owner may retain their original guild profile under a custody key.
  const memberKey = owner.discordUserId ?? (await lockDlmWalletForUpdateTx(tx, owner)).memberKey;
  const [payment, debit, credit] = await Promise.all([
    tx.transaction.findUnique({
      where: { Transid: audit.paymentTransactionId },
      include: { from: { select: { dlmId: true } }, to: { select: { dlmId: true } } },
    }),
    tx.individualTransaction.findUnique({ where: { transactionId: audit.hostIndividualTransactionId } }),
    tx.individualTransaction.findUnique({ where: { transactionId: audit.workerIndividualTransactionId } }),
  ]);
  if (!payment || !debit || !credit || payment.orderID !== audit.transactionOrderId) return null;
  // Only pre-split payments can rely on their original Member foreign keys.
  // Both individual DLM receipts and the immutable order facts must still match.
  if (payment.fromDlmId == null || payment.toDlmId == null) {
    if (usesBonusWallet(audit.referralLedgerFacts)) return null;
    const policy = await tx.loyaltyProgram.findUnique({ where: { id: 1 }, select: { launchedAt: true } });
    if (!policy || !(payment.createdAt < policy.launchedAt)) return null;
  }
  const from = payment.fromDlmId ?? payment.from?.dlmId;
  const to = payment.toDlmId ?? payment.to.dlmId;
  if (from !== owner.dlmId || to !== worker.dlmId ||
      payment.fromId !== audit.hostId || payment.toId !== audit.workerId ||
      !audit.gross.isFinite() || !audit.gross.gt(0) || !audit.netAmount.isFinite() || audit.netAmount.lt(0) ||
      !audit.feeAmount.isFinite() || audit.feeAmount.lt(0) || !audit.netAmount.add(audit.feeAmount).eq(audit.gross) ||
      !payment.amount.eq(audit.gross) || !payment.netAmount.eq(audit.netAmount) || !payment.feeAmount.eq(audit.feeAmount) ||
      debit.dlmId !== owner.dlmId || debit.discordId !== audit.hostId || debit.thirdPartydiscordId !== audit.workerId ||
      debit.typeOfTransaction !== '点单' || !debit.amountChange.eq(audit.gross) || !debit.balanceBefore.sub(debit.balanceAfter).eq(audit.gross) ||
      credit.dlmId !== worker.dlmId || credit.discordId !== audit.workerId || credit.thirdPartydiscordId !== (audit.hostId ?? 'SYSTEM') ||
      credit.typeOfTransaction !== '点单' || !credit.amountChange.eq(audit.netAmount) || !credit.balanceAfter.sub(credit.balanceBefore).eq(audit.netAmount)) return null;
  return { owner, memberKey, worker: { dlmId: worker.dlmId, discordUserId: worker.discordUserId }, gross: audit.gross, audit };
}

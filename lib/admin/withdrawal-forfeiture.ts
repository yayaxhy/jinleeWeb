import { Prisma, SettlementPayoutStatus } from '@prisma/client';
import { newEntityOnlyTime } from '@/lib/operating-entity-cutover';
import { isSettlementFinance, resolveWithdrawalSettlementOwner } from '@/lib/settlement-reconciliation';

type ForfeitureErrorCode = 'FORBIDDEN' | 'REASON_REQUIRED' | 'REASON_TOO_LONG' | 'NOT_FOUND' | 'ALREADY_PAID' | 'ALREADY_FORFEITED';

export class WithdrawalForfeitureError extends Error {
  constructor(public readonly code: ForfeitureErrorCode) {
    super(code);
    this.name = 'WithdrawalForfeitureError';
  }
}

/** Payout and forfeiture must take this same row lock before checking state. */
export async function lockSettlementWithdrawalTx(tx: Prisma.TransactionClient, withdrawalId: string) {
  await tx.$queryRaw(Prisma.sql`SELECT "id" FROM "Withdraw" WHERE "id" = ${withdrawalId} FOR UPDATE`);
  return tx.withdraw.findFirst({
    where: { id: withdrawalId, createdAt: newEntityOnlyTime() },
    include: { settlementPayout: true, forfeiture: true },
  });
}

/** No wallet, recharge or payout is written: the existing payable becomes income. */
export async function forfeitWithdrawalTx(tx: Prisma.TransactionClient, params: {
  withdrawalId: string;
  actorId: string;
  reason: string;
  occurredAt: Date;
}) {
  if (!isSettlementFinance(params.actorId)) throw new WithdrawalForfeitureError('FORBIDDEN');
  const reason = params.reason.trim();
  if (!reason) throw new WithdrawalForfeitureError('REASON_REQUIRED');
  if (reason.length > 500) throw new WithdrawalForfeitureError('REASON_TOO_LONG');
  const withdrawal = await lockSettlementWithdrawalTx(tx, params.withdrawalId);
  if (!withdrawal) throw new WithdrawalForfeitureError('NOT_FOUND');
  if (withdrawal.forfeiture) throw new WithdrawalForfeitureError('ALREADY_FORFEITED');
  if (withdrawal.settlementPayout?.status === SettlementPayoutStatus.PAID) {
    throw new WithdrawalForfeitureError('ALREADY_PAID');
  }
  return tx.withdrawalForfeiture.create({
    data: {
      withdrawalId: withdrawal.id,
      ownerDiscordId: resolveWithdrawalSettlementOwner(withdrawal.method),
      amount: withdrawal.amount,
      reason,
      operatorId: params.actorId,
      createdAt: params.occurredAt,
    },
  });
}

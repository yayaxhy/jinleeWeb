import { Prisma } from '@prisma/client';
import { prisma } from './prisma';
import { resolveAccountOwnerTx } from './account-ownership';
import { getDlmWalletSnapshotTx } from './dlm-wallet';
import { previewOrderFundingTx } from './order-funding';

export function getWithdrawalBalance(dlmId: string) {
  return prisma.$transaction(async tx => {
    const owner = await resolveAccountOwnerTx(tx, dlmId);
    const identity = { dlmId: owner.dlmId, discordUserId: owner.memberKey };
    const wallet = await getDlmWalletSnapshotTx(tx, identity);
    const { available } = await previewOrderFundingTx(tx, identity, wallet.totalBalance);
    return {
      totalBalance: wallet.totalBalance,
      income: wallet.income,
      availableToWithdraw: Prisma.Decimal.max(0, Prisma.Decimal.min(wallet.income, available)),
    };
  }, { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead });
}

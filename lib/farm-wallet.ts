import { Prisma } from '@prisma/client';
import { tagPointsTx } from './loyalty-spend';
import { lockDlmWalletForUpdateTx } from './dlm-wallet';

/** Hold the DLM wallet before the farm profile, as in settlement and checkout. */
export async function lockFarmWalletTx(tx: Prisma.TransactionClient, discordUserId: string, expectedDlmId: string) {
  const member = await tx.member.findUnique({
    where: { discordUserId, dlmUser: { discordUserId } },
    select: { dlmId: true },
  });
  if (!expectedDlmId || member?.dlmId !== expectedDlmId) throw new Error('未找到成员资料');
  const owner = await lockDlmWalletForUpdateTx(tx, member);
  if (owner.dlmId !== member.dlmId || owner.discordId !== discordUserId) throw new Error('未找到成员资料');
  return { dlmId: owner.dlmId, discordUserId };
}

/** Use the same source priority as orders, after active order holds. */
export function planFarmConversion(
  wallet: { income: Prisma.Decimal; bonusBalance: Prisma.Decimal; recharge: Prisma.Decimal },
  available: Prisma.Decimal,
  amount: Prisma.Decimal,
) {
  if (available.lt(amount) || wallet.income.add(wallet.bonusBalance).add(wallet.recharge).lt(amount)) {
    throw new Error('总余额不足');
  }
  const incomeDeduction = Prisma.Decimal.min(Prisma.Decimal.max(wallet.income, 0), amount);
  const remaining = amount.sub(incomeDeduction);
  const bonusDeduction = Prisma.Decimal.min(wallet.bonusBalance, remaining);
  return { incomeDeduction, bonusDeduction, rechargeDeduction: remaining.sub(bonusDeduction) };
}

export async function applyFarmPointsTx(
  tx: Prisma.TransactionClient,
  identity: { dlmId: string; discordUserId: string },
  delta: Prisma.Decimal,
  actionId: string,
) {
  const { dlmId, discordUserId } = identity;
  await tagPointsTx(tx, 'FARM', `farm:${actionId}`);
  const result = await tx.dlmUser.updateMany({
    where: { dlmId, discordUserId, ...(delta.lt(0) ? { loyaltyPoints: { gte: delta.abs() } } : {}) },
    data: { loyaltyPoints: { increment: delta } },
  });
  if (result.count !== 1) throw new Error('点了么积分不足');
  await tagPointsTx(tx, '');
}

import { resolveAccountOwnerTx } from './account-ownership';
import { DlmWalletIdentityChangedError } from './dlm-wallet-lock';
import { Prisma } from '@prisma/client';

const DEC = (value: Prisma.Decimal | number | string | null | undefined) =>
  value instanceof Prisma.Decimal ? value : new Prisma.Decimal(value ?? 0);

type WalletTx = Prisma.TransactionClient;

export type DlmWalletIdentity = {
  dlmId: string;
  discordUserId?: string | null;
};

type WalletDeltaInput = DlmWalletIdentity & {
  totalBalanceDelta?: Prisma.Decimal | number | string;
  incomeDelta?: Prisma.Decimal | number | string;
  bonusBalanceDelta?: Prisma.Decimal | number | string;
  rechargeDelta?: Prisma.Decimal | number | string;
  totalSpentDelta?: Prisma.Decimal | number | string;
  loyaltyPointsDelta?: Prisma.Decimal | number | string;
};

/** Lock the DLM wallet before its Member identity, in Bot settlement order.
 * A detached account can retain an internal Member key. The Member is used
 * for identity and references only, never as an alternate wallet.
 */
export const lockDlmWalletForUpdateTx = async (
  tx: WalletTx,
  identity: DlmWalletIdentity,
) => {
  const owner = await resolveAccountOwnerTx(tx, identity.dlmId);
  const [locked] = await tx.$queryRaw<Array<{ dlmId: string; discordUserId: string | null }>>`
    SELECT "dlmId", "discordUserId" FROM "DlmUser" WHERE "dlmId" = ${owner.dlmId} FOR UPDATE
  `;
  if (!locked || locked.discordUserId !== owner.discordId) throw new DlmWalletIdentityChangedError();
  if (owner.memberKey) {
    const [member] = await tx.$queryRaw<Array<{ discordUserId: string }>>`
      SELECT "discordUserId" FROM "Member" WHERE "discordUserId" = ${owner.memberKey} AND "dlmId" = ${owner.dlmId} FOR UPDATE
    `;
    if (!member) throw new DlmWalletIdentityChangedError();
  }
  const current = await resolveAccountOwnerTx(tx, identity.dlmId);
  if (current.dlmId !== owner.dlmId || current.discordId !== owner.discordId || current.memberKey !== owner.memberKey) {
    throw new DlmWalletIdentityChangedError();
  }
  return owner;
};

const walletSelect = {
  totalBalance: true,
  income: true,
  bonusBalance: true,
  recharge: true,
  totalSpent: true,
  loyaltyPoints: true,
} satisfies Prisma.DlmUserSelect;

export const getDlmWalletSnapshotTx = async (tx: WalletTx, identity: DlmWalletIdentity) => {
  const owner = await resolveAccountOwnerTx(tx, identity.dlmId);
  const wallet = await tx.dlmUser.findUnique({ where: { dlmId: owner.dlmId }, select: walletSelect });
  if (!wallet) throw new Error(`dlm_user_not_found:${owner.dlmId}`);
  return wallet;
};

export const applyDlmWalletDeltaTx = async (tx: WalletTx, params: WalletDeltaInput) => {
  const owner = await resolveAccountOwnerTx(tx, params.dlmId);
  const incomeDelta = DEC(params.incomeDelta);
  const rechargeDelta = DEC(params.rechargeDelta);
  const bonusBalanceDelta = DEC(params.bonusBalanceDelta);
  // Only the components are writable. PostgreSQL derives the DLM total.
  const totalBalanceDelta = incomeDelta.add(bonusBalanceDelta).add(rechargeDelta);
  if (params.totalBalanceDelta !== undefined && !totalBalanceDelta.eq(DEC(params.totalBalanceDelta))) {
    throw new Error('wallet_ledger_components_mismatch');
  }
  return tx.dlmUser.update({
    where: { dlmId: owner.dlmId },
    data: {
      income: { increment: incomeDelta },
      bonusBalance: { increment: bonusBalanceDelta },
      recharge: { increment: rechargeDelta },
      totalSpent: { increment: DEC(params.totalSpentDelta) },
      loyaltyPoints: { increment: DEC(params.loyaltyPointsDelta) },
    },
    select: walletSelect,
  });
};

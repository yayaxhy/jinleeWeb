import { randomUUID } from 'node:crypto';
import { AccountProvider, type Prisma } from '@prisma/client';
import { migrationDelegate, migrationExtraOwnerFields, migrationJson } from './account-migration-records';
import { migrationHash } from './account-migration-policy';
import { DlmWalletIdentityChangedError } from './dlm-wallet-lock';
import { isDiscordSnowflake } from './discord-id';

type Tx = Prisma.TransactionClient;
type Identity = { dlmId: string; discordUserId: string };

// Discord OAuth registration and the retired-identity trigger take this lock
// before the DLM and guild-profile locks. Cover both ends of a rename.
export async function lockDiscordIdentitiesTx(tx: Tx, ids: string[]) {
  for (const id of [...new Set(ids)].sort()) {
    await tx.$queryRaw`SELECT 1 FROM pg_advisory_xact_lock(hashtextextended(${'discord-identity:' + id}, 0))`;
  }
}

// Only fill missing DLM references while the current Discord identity still
// belongs to the locked account. Never alter the original receipt amounts,
// immutable audit participants or historical IndividualTransaction.discordId.
async function preserveCurrentOwnershipTx(tx: Tx, { dlmId, discordUserId }: Identity) {
  const owners = [
    ['Coupon', 'discordId'], ['Recharge', 'toWhom'], ['Withdraw', 'discordId'],
    ['IndividualTransaction', 'discordId'], ['LotteryDraw', 'userId'],
    ['LoyaltyPoint', 'discordUserId'], ['WithdrawalAccount', 'discordUserId'],
    ['PointShopCart', 'discordUserId'], ['PointShopOrder', 'discordUserId'],
    ['PointShopGrant', 'discordUserId'], ['PointShopPointLedger', 'discordUserId'],
    ['ZPayRechargeOrder', 'discordUserId'], ['StripePayment', 'discordUserId'],
    ['WechatNativePayment', 'discordUserId'], ['Order', 'hostId', 'hostDlmId'],
    ['Transaction', 'fromId', 'fromDlmId'], ['Transaction', 'toId', 'toDlmId'],
    ['Commission', 'fromId', 'fromDlmId'], ['Commission', 'toId', 'toDlmId'],
    ['DispatchRequest', 'ownerDiscordUserId', 'ownerDlmId'],
    ['DispatchCandidate', 'workerDiscordUserId', 'workerDlmId'],
  ];
  for (const [model, field, id = 'dlmId'] of owners) {
    await migrationDelegate(tx, model).updateMany({
      where: { [field]: discordUserId, [id]: null }, data: { [id]: dlmId },
    });
  }
}

// The caller already holds both identities, wallets and quota locks. A move
// keeps the same Member.dlmId and never posts wallet, point or income changes.
export async function moveDiscordMemberTx(tx: Tx, input: Identity & {
  nextDiscordId: string | null;
  actorDiscordId: string | null;
  actorDlmId?: string | null;
}) {
  const { dlmId, discordUserId: oldId, nextDiscordId } = input;
  const memberKey = nextDiscordId ?? `detached:${randomUUID()}`;
  const id = randomUUID();
  const user = await tx.dlmUser.findUnique({
    where: { dlmId, discordUserId: oldId },
    select: {
      discordDisplayName: true, discordAvatarUrl: true, sessionVersion: true,
      member: true, accountBindings: { where: { provider: AccountProvider.DISCORD } },
    },
  });
  if (!isDiscordSnowflake(oldId) || (nextDiscordId !== null && !isDiscordSnowflake(nextDiscordId)) ||
      !user || user.member?.discordUserId !== oldId || user.member.dlmId !== dlmId ||
      user.accountBindings.some(binding => binding.providerUserId !== oldId)) {
    throw new DlmWalletIdentityChangedError();
  }
  const snapshot = migrationJson(user);
  const peiwan = await tx.pEIWAN.findUnique({ where: { discordUserId: oldId }, select: { PEIWANID: true } });
  const changes: Record<string, number> = {};
  await tx.$executeRaw`SELECT set_config('app.suppress_peiwan_notifications','on',true)`;
  await preserveCurrentOwnershipTx(tx, input);
  const binding = { provider: AccountProvider.DISCORD, providerUserId: oldId, dlmId };
  if (nextDiscordId === null) {
    changes['AccountBinding.DISCORD'] = (await tx.accountBinding.deleteMany({ where: binding })).count;
    await tx.detachedDiscordAccount.create({ data: { ownerDlmId: dlmId, memberKey, originalDiscordId: oldId } });
    // Live orders and requests continue on the same DLM wallet. They must
    // never try to notify the internal custody key as a public Discord ID.
    await tx.order.updateMany({
      where: { hostDlmId: dlmId, hostId: oldId, status: { in: ['PENDING', 'RUNNING'] } },
      data: { hostId: null },
    });
    await tx.dispatchRequest.updateMany({
      where: { ownerDlmId: dlmId, ownerDiscordUserId: oldId, status: 'OPEN' }, data: { ownerDiscordUserId: null },
    });
  } else {
    changes['AccountBinding.DISCORD'] = (await tx.accountBinding.updateMany({
      where: binding, data: { providerUserId: nextDiscordId },
    })).count;
  }
  // Member FKs cascade on this statement. The profile trigger updates the
  // DLM login ID, using NULL for a private custody key. Verify both together.
  const updated = await tx.member.update({
    where: { discordUserId: oldId, dlmId },
    data: { discordUserId: memberKey, ...(nextDiscordId ? { discordUsername: null, avatarUrl: null } : {}) },
    select: { dlmId: true, discordUserId: true },
  });
  if (updated.dlmId !== dlmId || updated.discordUserId !== memberKey) throw new DlmWalletIdentityChangedError();
  changes['Member.discordUserId'] = 1;
  const owner = await tx.dlmUser.updateMany({
    where: { dlmId, discordUserId: nextDiscordId, sessionVersion: user.sessionVersion },
    data: { discordDisplayName: null, discordAvatarUrl: null, sessionVersion: { increment: 1 } },
  });
  if (owner.count !== 1) throw new DlmWalletIdentityChangedError();
  changes['DlmUser.discordUserId'] = changes['DlmUser.sessionVersion'] = 1;

  // These current-owner keys do not all have database foreign keys.
  const extra = { ...migrationExtraOwnerFields, ReferralPolicy: { member: ['inviterId'] } };
  for (const [model, fields] of Object.entries(extra)) {
    for (const field of fields.member ?? []) {
      const where: Record<string, unknown> = { [field]: oldId };
      if (['Coupon', 'Recharge', 'Withdraw'].includes(model)) where.dlmId = dlmId;
      if (model === 'RedEnvelope') where.OR = [{ creatorDlmId: dlmId }, { creatorDlmId: null }];
      if (model === 'RedEnvelopeClaim') where.claimerDlmId = dlmId;
      const changed = await migrationDelegate(tx, model).updateMany({ where, data: { [field]: memberKey } });
      changes[`${model}.${field}`] = changed.count;
    }
  }
  const alias = { identityKind: 'DISCORD', identityKey: oldId, originalDlmId: dlmId };
  const current = { currentDlmId: dlmId, currentDiscordId: nextDiscordId,
    currentPeiwanId: peiwan?.PEIWANID ?? null, migrationId: id };
  await tx.accountMigration.create({ data: {
    id, mode: nextDiscordId ? 'RENAME' : 'DETACH', sourceDlmId: dlmId, targetDlmId: dlmId,
    sourceDiscordId: oldId, targetDiscordId: nextDiscordId,
    actorDlmId: input.actorDlmId ?? null, actorDiscordId: input.actorDiscordId,
    sourcePeiwanId: current.currentPeiwanId, targetPeiwanId: current.currentPeiwanId,
    snapshot, previewHash: migrationHash(snapshot), result: { dlmId, memberKey, changes },
    rolePlan: {}, rolesStatus: 'COMPLETED',
  } });
  changes['AccountOwnership.currentDiscordId'] = (await tx.accountOwnership.updateMany({
    where: { currentDlmId: dlmId }, data: { currentDiscordId: nextDiscordId },
  })).count;
  await tx.accountOwnership.upsert({
    where: { identityKind_identityKey_originalDlmId: alias },
    create: { ...alias, ...current, retiredAt: new Date() },
    update: current,
  });
  return { memberKey, changes };
}

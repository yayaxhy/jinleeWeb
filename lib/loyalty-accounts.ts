import { Prisma, type PrismaClient } from '@prisma/client';
import { lockDlmWalletsTx, DlmWalletIdentityChangedError } from './dlm-wallet-lock';
import {
  decimal,
  fingerprint,
  LoyaltyError,
  requireValue,
  runOperation,
  text,
  type Input,
  type Tx,
} from './loyalty-actions';
import { messages as m, tabs, type OwnerInfo } from './loyalty-console';
import { tagPointsTx } from './loyalty-spend';

export async function lookupAccount(tx: Tx, query: unknown, type?: unknown): Promise<OwnerInfo> {
  const key = text(query);
  requireValue(key && key.length <= 128 && !key.includes('\0'), m.missing);
  const direct = await tx.dlmUser.findMany({
    where:
      type === 'DLM'
        ? { dlmId: key }
        : type === 'DISCORD'
          ? { discordUserId: key }
          : { OR: [{ dlmId: key }, { discordUserId: key }] },
    select: { dlmId: true, discordUserId: true },
    take: 2,
  });
  const ids = new Set(direct.map((r) => r.dlmId));
  // A recycled Discord ID always names the current binding. Only resolve
  // retired identifiers if that kind has no live match.
  const kinds = [
    ...(type !== 'DISCORD' && !direct.some((d) => d.dlmId === key) ? ['DLM'] : []),
    ...(type !== 'DLM' && !direct.some((d) => d.discordUserId === key) ? ['DISCORD'] : []),
  ];
  if (kinds.length) {
    const aliases = await tx.accountOwnership.findMany({
      where: { identityKey: key, identityKind: { in: kinds } },
      distinct: ['currentDlmId'],
      select: { currentDlmId: true },
    });
    for (const a of aliases) ids.add(a.currentDlmId);
  }
  requireValue(ids.size, m.missing);
  requireValue(ids.size === 1, m.multiple);
  const user = await tx.dlmUser.findUnique({
    where: { dlmId: [...ids][0] },
    select: {
      dlmId: true,
      discordUserId: true,
      loyaltyPoints: true,
      updatedAt: true,
      sessionVersion: true,
      discordDisplayName: true,
      wechatDisplayName: true,
      member: { select: { serverDisplayName: true, discordUserId: true } },
    },
  });
  requireValue(user, m.missing);
  const displayName =
    user.member?.serverDisplayName?.trim() ||
    user.discordDisplayName?.trim() ||
    user.wechatDisplayName?.trim() ||
    user.dlmId;
  const points = user.loyaltyPoints.toFixed();
  const identity = { dlmId: user.dlmId, discordUserId: user.discordUserId, displayName, points };
  const stamp = fingerprint({
    ...identity,
    updatedAt: user.updatedAt.toISOString(),
    version: user.sessionVersion,
  });
  return { ...identity, stamp, merged: !direct.length };
}

export async function adjustPoints(client: PrismaClient, actor: string, input: Input) {
  const action = input.action;
  requireValue(action === 'ADD' || action === 'DEBIT' || action === 'CORRECT');
  const dlmId = text(input.dlmId);
  return runOperation(
    client,
    actor,
    input,
    { module: tabs[5], action, subject: dlmId },
    async (tx, _day, audit) => {
      const id = text(input.id);
      const owner = await lookupAccount(tx, dlmId, 'DLM');
      requireValue(owner.dlmId === dlmId, m.merged);
      try {
        await lockDlmWalletsTx(tx, [owner]);
      } catch (error) {
        if (error instanceof DlmWalletIdentityChangedError) throw new LoyaltyError(m.stale);
        throw error;
      }
      const fresh = await lookupAccount(tx, dlmId, 'DLM');
      requireValue(fresh.dlmId === dlmId, m.merged);
      requireValue(fresh.stamp === input.stamp, m.stale);
      const before = new Prisma.Decimal(fresh.points);
      let delta = decimal(input.amount, 4, '999999999999999.9999', m.points, '0.0001');
      if (action === 'DEBIT') delta = delta.negated();
      if (action === 'CORRECT') {
        const source = text(input.original);
        requireValue(source, m.correction);
        audit.related = source;
        const original = await tx.loyaltyOperation.findUnique({ where: { id: source } });
        requireValue(
          original?.status === 'SUCCESS' && (original.action === 'ADD' || original.action === 'DEBIT'),
          m.correction,
        );
        requireValue(!(await tx.loyaltyOperation.findUnique({ where: { corrects: source } })), m.correction);
        const rows = await tx.loyaltyLedger.findMany({
          where: { dlmId, reason: 'MANUAL_' + original.action, sourceKey: source },
          take: 2,
        });
        requireValue(rows.length === 1 && rows[0].delta.abs().eq(delta), m.correction);
        delta = rows[0].delta.negated();
        audit.corrects = source;
      } else requireValue(!input.original, m.correction);
      const after = before.add(delta);
      audit.before = { points: before.toFixed() };
      requireValue(delta.gt(0) || after.gte(0), m.debit);
      requireValue(after.lt('1000000000000000'), m.points);
      await tagPointsTx(tx, 'MANUAL_' + action, id);
      const updated = await tx.dlmUser.update({
        where: { dlmId, AND: { discordUserId: fresh.discordUserId } },
        data: { loyaltyPoints: { increment: delta } },
        select: { loyaltyPoints: true },
      });
      const ledger = await tx.loyaltyLedger.findFirst({
        where: { dlmId, reason: 'MANUAL_' + action, sourceKey: id },
      });
      requireValue(
        ledger && updated.loyaltyPoints.eq(after) && ledger.balanceAfter.eq(after) && ledger.delta.eq(delta),
        m.adjustFailed,
      );
      audit.after = { points: after.toFixed(), delta: delta.toFixed(), ledger: ledger.id.toString() };
      const message =
        action === 'CORRECT'
          ? `已更正，当前积分为 ${after.toFixed()} 分。`
          : `已${action === 'DEBIT' ? '扣除' : '补发'} ${delta.abs().toFixed()} 分，当前积分为 ${after.toFixed()} 分。`;
      return { message, balance: after.toFixed(), delta: delta.toFixed() };
    },
  );
}

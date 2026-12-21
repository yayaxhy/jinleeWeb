import { AccountProvider, Prisma } from '@prisma/client';
import { NextRequest, NextResponse } from 'next/server';
import { migrationActiveBusinessError } from '@/lib/account-migration';
import { canManageGuildOperations } from '@/lib/admin';
import { lockDiscordIdentitiesTx, moveDiscordMemberTx } from '@/lib/discord-member-identity';
import { DlmWalletIdentityChangedError, lockDlmWalletsTx } from '@/lib/dlm-wallet-lock';
import { lockManualQuotaOwnersTx } from '@/lib/manual-quota-transfer';
import { lockWechatOwnersTx } from '@/lib/wechat-identity-transaction';
import { isDiscordSnowflake } from '@/lib/discord-id';
import { prisma } from '@/lib/prisma';
import { getServerSession } from '@/lib/session';

const ensureAdminSession = async () => {
  const session = await getServerSession();
  if (!session?.discordId || !canManageGuildOperations(session.discordId)) {
    return null;
  }
  return session;
};

// Keep the existing operator report stable. The complete movement is recorded
// in AccountMigration, including fields without a legacy label. Historical
// audit and actor IDs remain unchanged, so their entries stay at zero.
const reportLabels = [
  'AccountBinding.DISCORD', 'FarmPlot.lastStolenBy', 'FarmVisit.viewerDiscordId', 'FarmVisit.targetDiscordId',
  'OrderAudit.hostId', 'OrderAudit.workerId', 'OrderAudit.bossReferralInviterId',
  'OrderAudit.workerReferralInviterId', 'PeiwanDeletion.discordUserId', 'PeiwanDeletion.deletedBy',
  'RedEnvelope.creatorId', 'GiftAudit.giverId', 'GiftAudit.receiverId', 'GiftAudit.bossReferralInviterId',
  'GiftAudit.workerReferralInviterId', 'Recharge.toWhom', 'Recharge.fromWhom', 'Withdraw.discordId',
  'IndividualTransaction.discordId', 'IndividualTransaction.thirdPartydiscordId', 'Coupon.discordId',
  'RedEnvelopeClaim.claimerDiscordId', 'InteractionLog.memberId', 'CommissionBuff', 'ManualQuotaBatch',
  'ManualQuotaRestoration', 'AccountOwnership.currentDiscordId', 'FlowBuff', 'SpendBuff', 'AutoCommissionBuff',
  'Revert.operatorId', 'ReferralPolicy.inviterId', 'ReferralPayout.referralId', 'GuildJoinRecord.userId',
  'BossChannelBinding.ownerId', 'PeiwanGameProfile.discordUserId', 'BlockStackPlayer.userId',
  'BlockStackDraw.userId', 'BlockStackGame.creatorId', 'BlockStackGame.settledById',
  'BlockStackGame.collapsedById', 'BlockStackGame.collapseRewardUserId',
];
const migrationReport = (changes: Record<string, number>, archived: boolean) => {
  const keys = archived
    ? ['DlmUser.sessionVersion', 'Member.discordUserId', 'DlmUser.discordUserId', ...reportLabels]
    : ['Member.discordUserId', 'DlmUser.sessionVersion', ...reportLabels];
  return Object.fromEntries(keys.map(key => [key, changes[key] ?? changes[key + '.userId'] ?? 0]));
};

type MigrateBody = { oldDiscordId?: string; newDiscordId?: string; forceTakeover?: boolean };

type TakeoverClient = Pick<typeof prisma, 'member' | 'dlmUser' | 'accountBinding'>;

type TakeoverSummary = {
  occupied: boolean;
  occupiedDlmIds: string[];
  member: {
    discordUserId: string;
    linkedDlmId: string | null;
    status: string;
    totalBalance: string;
    income: string;
    bonusBalance: string;
    recharge: string;
    totalSpent: string;
    serverDisplayName: string | null;
  } | null;
  dlmUser: {
    dlmId: string;
    discordUserId: string | null;
    sessionVersion: number;
    totalBalance: string;
    income: string;
    bonusBalance: string;
    recharge: string;
    totalSpent: string;
    loyaltyPoints: string;
    createdAt: string;
    updatedAt: string;
  } | null;
  discordBinding: {
    id: string;
    dlmId: string;
    providerUserId: string;
    lastLoginAt: string | null;
    createdAt: string;
    updatedAt: string;
  } | null;
};

const toIsoString = (value: Date | null) => value?.toISOString() ?? null;

const collectTakeoverDlmIds = (summary: TakeoverSummary) =>
  Array.from(
    new Set(
      [
        summary.member?.linkedDlmId ?? null,
        summary.dlmUser?.dlmId ?? null,
        summary.discordBinding?.dlmId ?? null,
      ].filter((value): value is string => Boolean(value)),
    ),
  );

const loadTakeoverSummary = async (client: TakeoverClient, discordId: string): Promise<TakeoverSummary> => {
  const [member, dlmUser, discordBinding] = await Promise.all([
    client.member.findUnique({
      where: { discordUserId: discordId },
      select: {
        discordUserId: true,
        status: true,
        serverDisplayName: true,
        dlmId: true,
      },
    }),
    client.dlmUser.findUnique({
      where: { discordUserId: discordId },
      select: {
        dlmId: true,
        discordUserId: true,
        sessionVersion: true,
        totalBalance: true,
        income: true,
        bonusBalance: true,
        recharge: true,
        totalSpent: true,
        loyaltyPoints: true,
        createdAt: true,
        updatedAt: true,
      },
    }),
    client.accountBinding.findUnique({
      where: {
        provider_providerUserId: {
          provider: AccountProvider.DISCORD,
          providerUserId: discordId,
        },
      },
      select: {
        id: true,
        dlmId: true,
        providerUserId: true,
        lastLoginAt: true,
        createdAt: true,
        updatedAt: true,
      },
    }),
  ]);

  const summary: TakeoverSummary = {
    occupied: Boolean(member || dlmUser || discordBinding),
    occupiedDlmIds: [],
    member: member
      ? {
          discordUserId: member.discordUserId,
          linkedDlmId: member.dlmId,
          status: member.status,
          totalBalance: dlmUser?.totalBalance.toString() ?? '0',
          income: dlmUser?.income.toString() ?? '0',
          bonusBalance: dlmUser?.bonusBalance.toString() ?? '0',
          recharge: dlmUser?.recharge.toString() ?? '0',
          totalSpent: dlmUser?.totalSpent.toString() ?? '0',
          serverDisplayName: member.serverDisplayName ?? null,
        }
      : null,
    dlmUser: dlmUser
      ? {
          dlmId: dlmUser.dlmId,
          discordUserId: dlmUser.discordUserId ?? null,
          sessionVersion: dlmUser.sessionVersion,
          totalBalance: dlmUser.totalBalance.toString(),
          income: dlmUser.income.toString(),
          bonusBalance: dlmUser.bonusBalance.toString(),
          recharge: dlmUser.recharge.toString(),
          totalSpent: dlmUser.totalSpent.toString(),
          loyaltyPoints: dlmUser.loyaltyPoints.toString(),
          createdAt: dlmUser.createdAt.toISOString(),
          updatedAt: dlmUser.updatedAt.toISOString(),
        }
      : null,
    discordBinding: discordBinding
      ? {
          id: discordBinding.id,
          dlmId: discordBinding.dlmId,
          providerUserId: discordBinding.providerUserId,
          lastLoginAt: toIsoString(discordBinding.lastLoginAt),
          createdAt: discordBinding.createdAt.toISOString(),
          updatedAt: discordBinding.updatedAt.toISOString(),
        }
      : null,
  };

  summary.occupiedDlmIds = collectTakeoverDlmIds(summary);
  return summary;
};

export async function POST(request: NextRequest) {
  const session = await ensureAdminSession();
  if (!session) {
    return NextResponse.json({ error: '无权访问' }, { status: 403 });
  }

  let body: MigrateBody;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: '请求体无效' }, { status: 400 });
  }

  const oldId = String(body?.oldDiscordId ?? '').trim();
  const newId = String(body?.newDiscordId ?? '').trim();
  const forceTakeover = body?.forceTakeover === true;
  if (!oldId || !newId) {
    return NextResponse.json({ error: 'oldDiscordId 与 newDiscordId 均不能为空' }, { status: 400 });
  }
  if (!isDiscordSnowflake(oldId) || !isDiscordSnowflake(newId)) {
    return NextResponse.json({ error: 'Discord ID 格式无效，必须为 17-20 位纯数字雪花 ID' }, { status: 400 });
  }
  if (oldId === newId) {
    return NextResponse.json({ error: '新旧 Discord ID 不能相同' }, { status: 400 });
  }

  const oldMember = await prisma.member.findUnique({ where: { discordUserId: oldId }, select: { dlmId: true } });
  if (!oldMember) {
    return NextResponse.json({ error: '未找到旧账号，无法迁移' }, { status: 404 });
  }

  const takeover = await loadTakeoverSummary(prisma, newId);
  if (takeover.occupied && !forceTakeover) {
    return NextResponse.json(
      {
        error: '目标 Discord ID 已被占用。确认后会先归档当前目标账号，再将旧账号迁移过去。',
        requiresForceTakeover: true,
        takeover,
      },
      { status: 409 },
    );
  }

  try {
    const changed: Record<string, number> = {};
    let archiveDiscordId: string | null = null;
    let finalTakeover: TakeoverSummary | null = takeover.occupied ? takeover : null;

    await prisma.$transaction(
      async (tx) => {
        await lockWechatOwnersTx(tx, [oldMember.dlmId, ...takeover.occupiedDlmIds]);
        await lockDiscordIdentitiesTx(tx, [oldId, newId]);
        if (!await tx.member.findUnique({ where: { discordUserId: oldId, dlmId: oldMember.dlmId }, select: { dlmId: true } })) {
          throw new Error('旧账号不存在或已被其他事务修改，请刷新后重试');
        }
        const targetTakeover = await loadTakeoverSummary(tx as TakeoverClient, newId);
        const target = targetTakeover.dlmUser;
        if (targetTakeover.occupied && !forceTakeover) {
          throw new Error('目标 Discord ID 已被占用，请确认覆盖迁移');
        }
        if (targetTakeover.occupied && (!target || targetTakeover.occupiedDlmIds.length !== 1 ||
            targetTakeover.member?.linkedDlmId !== target.dlmId || target.dlmId !== takeover.dlmUser?.dlmId)) {
          throw new Error('目标 Discord ID 已被占用，请确认覆盖迁移');
        }
        await lockDlmWalletsTx(tx, [
          { dlmId: oldMember.dlmId, discordUserId: oldId },
          ...(target ? [{ dlmId: target.dlmId, discordUserId: newId }] : []),
        ]);
        await lockManualQuotaOwnersTx(tx, target ? [oldId, newId] : [oldId]);
        if (target) {
          // Archiving the active worker would leave the order with a private
          // custody key that can neither fulfil nor settle the assignment.
          if (await tx.order.findFirst({
            where: { workerId: newId, status: { in: ['PENDING', 'RUNNING'] } }, select: { id: true },
          })) throw migrationActiveBusinessError();
          finalTakeover = targetTakeover;
          const archived = await moveDiscordMemberTx(tx, {
            dlmId: target.dlmId, discordUserId: newId, nextDiscordId: null,
            actorDiscordId: session.discordId ?? null, actorDlmId: session.dlmId,
          });
          archiveDiscordId = archived.memberKey;
          for (const [field, count] of Object.entries(migrationReport(archived.changes, true))) changed['ArchivedTarget.' + field] = count;
        } else {
          changed['ArchivedTarget.DlmUser.sessionVersion'] = 0;
          changed['ArchivedTarget.Member.discordUserId'] = 0;
          changed['ArchivedTarget.DlmUser.discordUserId'] = 0;
        }
        const moved = await moveDiscordMemberTx(tx, {
          dlmId: oldMember.dlmId, discordUserId: oldId, nextDiscordId: newId,
          actorDiscordId: session.discordId ?? null, actorDlmId: session.dlmId,
        });
        Object.assign(changed, migrationReport(moved.changes, false));

        await tx.discordMigrationAudit.create({
          data: {
            operatorDiscordId: session.discordId ?? null,
            oldDiscordId: oldId,
            newDiscordId: newId,
            archiveDiscordId,
            sourceDlmId: oldMember.dlmId,
            forceTakeover: Boolean(archiveDiscordId),
            takeoverSnapshot: finalTakeover ? (finalTakeover as Prisma.InputJsonValue) : undefined,
            changed: changed as Prisma.InputJsonValue,
          },
        });
      },
      { isolationLevel: Prisma.TransactionIsolationLevel.Serializable, timeout: 60000 },
    );

    return NextResponse.json(
      {
        success: true,
        message: archiveDiscordId ? '账号覆盖迁移完成，原目标账号已归档' : '账号迁移完成',
        changed,
        archiveDiscordId,
      },
      { status: 200 },
    );
  } catch (error) {
    const message = error instanceof DlmWalletIdentityChangedError
      ? '旧账号不存在或已被其他事务修改，请刷新后重试'
      : (error as Error).message;
    return NextResponse.json({ error: message }, { status: 400 });
  }
}

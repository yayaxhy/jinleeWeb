import { AccountProvider, Prisma } from '@prisma/client';
import { prisma } from '@/lib/prisma';
import { isDiscordSnowflake } from './discord-id';
import { resolveDiscordLoginDisplayName } from './discord-login-display-name';
import { lockWechatIdentitiesTx } from './wechat-identity-transaction';
import { generateDlmId } from '@/lib/dlm-id';
import { getHighestVipLevelByTotalSpent, getVipLevelLabel } from '@/lib/vip-levels';

export const dlmUserWithMember = {
  member: { select: { discordUserId: true, serverDisplayName: true, avatarUrl: true, status: true } },
} satisfies Prisma.DlmUserInclude;

export type DlmUserWithMember = Prisma.DlmUserGetPayload<{
  include: typeof dlmUserWithMember;
}>;

type EnsureDiscordDlmUserInput = {
  discordUserId: string;
  username: string;
  guildNickname?: string | null;
  guildAvatarUrl?: string | null;
  displayName: string;
  avatarUrl?: string | null;
  profile?: Prisma.InputJsonValue;
};

type EnsureWechatProgramDlmUserInput = {
  openId: string;
  unionId?: string | null;
  displayName?: string | null;
  avatarUrl?: string | null;
  profile?: Prisma.InputJsonValue;
};

type EnsureWechatWebDlmUserInput = EnsureWechatProgramDlmUserInput;

type DlmProfilePatch = {
  discordDisplayName?: string | null;
  discordAvatarUrl?: string | null;
  wechatDisplayName?: string | null;
  wechatAvatarUrl?: string | null;
};

const buildDiscordProfilePatch = (
  displayName?: string | null,
  avatarUrl?: string | null,
): DlmProfilePatch => {
  const data: DlmProfilePatch = {};

  if (displayName !== undefined) {
    data.discordDisplayName = displayName;
  }
  if (avatarUrl !== undefined) {
    data.discordAvatarUrl = avatarUrl;
  }

  return data;
};

const buildWechatProfilePatch = (
  displayName?: string | null,
  avatarUrl?: string | null,
): DlmProfilePatch => {
  const data: DlmProfilePatch = {};

  if (displayName !== undefined) {
    data.wechatDisplayName = displayName;
  }
  if (avatarUrl !== undefined) {
    data.wechatAvatarUrl = avatarUrl;
  }

  return data;
};

const buildBindingPatch = (
  profile?: Prisma.InputJsonValue,
  unionId?: string | null,
): Prisma.AccountBindingUpdateInput => {
  const data: Prisma.AccountBindingUpdateInput = {
    lastLoginAt: new Date(),
  };

  if (profile !== undefined) {
    data.profile = profile;
  }
  if (unionId !== undefined) {
    data.unionId = unionId;
  }

  return data;
};

export const summarizeDlmUser = (user: DlmUserWithMember) => {
  // Custody records are still attached by DLM ID. A detached profile never
  // supplies a Discord login identity or a public guild profile.
  const member = user.discordUserId && user.member?.discordUserId === user.discordUserId ? user.member : null;
  const discordDisplayName = member?.serverDisplayName ?? user.discordDisplayName ?? null;
  const discordAvatarUrl = member?.avatarUrl ?? user.discordAvatarUrl ?? null;
  const displayName = discordDisplayName ?? user.wechatDisplayName ?? null;
  const avatarUrl = discordAvatarUrl ?? user.wechatAvatarUrl ?? null;
  const { totalBalance, income, bonusBalance, recharge, totalSpent, loyaltyPoints } = user;
  const vipLevel = getHighestVipLevelByTotalSpent(totalSpent.toString());

  return {
    displayName,
    avatarUrl,
    discordDisplayName,
    discordAvatarUrl,
    wechatDisplayName: user.wechatDisplayName ?? null,
    wechatAvatarUrl: user.wechatAvatarUrl ?? null,
    memberLinked: Boolean(user.discordUserId),
    discordUserId: user.discordUserId ?? null,
    memberStatus: member?.status ?? null,
    totalBalance: totalBalance.toString(),
    income: income.toString(),
    bonusBalance: bonusBalance.toString(),
    recharge: recharge.toString(),
    totalSpent: totalSpent.toString(),
    loyaltyPoints: loyaltyPoints.toString(),
    vipLevel,
    vipLevelLabel: getVipLevelLabel(vipLevel),
    miniAvailability: user.miniAvailability,
    miniCriticalNotifications: user.miniCriticalNotifications,
    miniMessageNotifications: user.miniMessageNotifications,
    miniDispatchNotifications: user.miniDispatchNotifications,
  };
};

// Call only after verifying the Discord OAuth identity. Background member
// creation links a zero-balance DLM account without granting login credentials.
export const ensureDlmUserForDiscordMember = async ({
  discordUserId, username, displayName, avatarUrl, guildNickname, guildAvatarUrl, profile,
}: EnsureDiscordDlmUserInput): Promise<DlmUserWithMember> => {
  if (!isDiscordSnowflake(discordUserId)) throw new Error('discord_oauth');
  return prisma.$transaction(async (tx) => {
    const lock = 'discord-identity:' + discordUserId;
    await tx.$queryRaw`SELECT 1 FROM pg_advisory_xact_lock(hashtextextended(${lock}, 0))`;
    const [owner] = await tx.$queryRaw<{ dlmId: string }[]>`
      SELECT "dlmId" FROM "DlmUser" WHERE "discordUserId" = ${discordUserId} FOR UPDATE
    `;
    const member = await tx.member.findUnique({
      where: { discordUserId },
      select: {
        dlmId: true, serverDisplayName: true, discordUsername: true, avatarUrl: true,
        dlmUser: { select: { discordDisplayName: true, discordAvatarUrl: true } },
        peiwan: { select: { serverDisplayName: true } },
      },
    });
    const key = { provider: AccountProvider.DISCORD, providerUserId: discordUserId };
    const binding = await tx.accountBinding.findUnique({
      where: { provider_providerUserId: key }, select: { id: true, dlmId: true },
    });
    if (member?.dlmId !== owner?.dlmId || (binding && binding.dlmId !== owner?.dlmId)) {
      throw new Error('discord_oauth');
    }
    const serverDisplayName = resolveDiscordLoginDisplayName({
      guildNickname, memberDisplayName: member?.serverDisplayName,
      dlmDisplayName: member?.dlmUser.discordDisplayName,
      peiwanDisplayName: member?.peiwan?.serverDisplayName, globalName: displayName, username,
    });
    const guildProfile = {
      serverDisplayName, discordUsername: username,
      ...(guildAvatarUrl === undefined ? {} : { avatarUrl: guildAvatarUrl }),
    };
    let dlmId: string;
    if (!member) {
      // Explicit login may register a new identity after retirement. The
      // insert trigger allocates the account, never a duplicate wallet.
      await tx.$executeRaw`SELECT set_config('app.allow_retired_discord_registration', 'on', true)`;
      const created = await tx.member.create({
        data: { discordUserId, ...guildProfile }, select: { dlmId: true },
      });
      dlmId = created.dlmId;
    } else {
      dlmId = member.dlmId;
      if (member.serverDisplayName !== serverDisplayName || member.discordUsername !== username ||
          (guildAvatarUrl !== undefined && guildAvatarUrl !== member.avatarUrl)) {
        await tx.member.update({
          where: { discordUserId, dlmId }, data: guildProfile,
        });
      }
    }
    if (binding) {
      await tx.accountBinding.update({
        where: { id: binding.id, dlmId }, data: buildBindingPatch(profile),
      });
    } else {
      await tx.accountBinding.create({ data: {
        dlmId, ...key, lastLoginAt: new Date(), ...(profile !== undefined ? { profile } : {}),
      } });
    }
    const where = { dlmId, discordUserId };
    if (member && member.dlmUser.discordDisplayName === displayName &&
        (avatarUrl === undefined || member.dlmUser.discordAvatarUrl === avatarUrl)) {
      return tx.dlmUser.findUniqueOrThrow({ where, include: dlmUserWithMember });
    }
    return tx.dlmUser.update({
      where, data: buildDiscordProfilePatch(displayName, avatarUrl), include: dlmUserWithMember,
    });
  });
};

export const ensureDlmUserForWechatProgram = async ({
  openId,
  unionId,
  displayName,
  avatarUrl,
  profile,
}: EnsureWechatProgramDlmUserInput): Promise<{ dlmUser: DlmUserWithMember; bindingId: string }> => {
  return prisma.$transaction(async (tx) => {
    await lockWechatIdentitiesTx(tx, {
      providerKeys: [{ provider: AccountProvider.WECHAT_MINIPROGRAM, providerUserId: openId }], unionIds: [unionId],
    });
    const existingBinding = await tx.accountBinding.findUnique({
      where: {
        provider_providerUserId: {
          provider: AccountProvider.WECHAT_MINIPROGRAM,
          providerUserId: openId,
        },
      },
      include: {
        dlmUser: {
          include: dlmUserWithMember,
        },
      },
    });

    if (existingBinding) {
      await tx.accountBinding.update({
        where: { id: existingBinding.id },
        data: buildBindingPatch(profile, unionId),
      });

      const dlmUser = await tx.dlmUser.update({
        where: { dlmId: existingBinding.dlmId },
        data: buildWechatProfilePatch(displayName, avatarUrl),
        include: dlmUserWithMember,
      });

      return { dlmUser, bindingId: existingBinding.id };
    }

    const reusableBinding =
      unionId != null
        ? await tx.accountBinding.findFirst({
            where: {
              provider: {
                in: [AccountProvider.WECHAT_MINIPROGRAM, AccountProvider.WECHAT_WEB],
              },
              unionId,
            },
            include: {
              dlmUser: {
                include: dlmUserWithMember,
              },
            },
          })
        : null;

    const dlmUser = reusableBinding
      ? await tx.dlmUser.update({
          where: { dlmId: reusableBinding.dlmId },
          data: buildWechatProfilePatch(displayName, avatarUrl),
          include: dlmUserWithMember,
        })
      : await tx.dlmUser.create({
          data: {
            dlmId: generateDlmId(),
            ...buildWechatProfilePatch(displayName, avatarUrl),
          },
          include: dlmUserWithMember,
        });

    const binding = await tx.accountBinding.create({
      data: {
        dlmId: dlmUser.dlmId,
        provider: AccountProvider.WECHAT_MINIPROGRAM,
        providerUserId: openId,
        unionId: unionId ?? null,
        lastLoginAt: new Date(),
        ...(profile !== undefined ? { profile } : {}),
      },
    });

    return { dlmUser, bindingId: binding.id };
  });
};

/**
 * Connect a WeChat Open Platform website login to the same DLM account as the
 * mini program. `unionId` is the only stable cross-application identifier, so
 * callers must require it before creating a first binding. An existing website
 * binding can still log in if WeChat temporarily omits profile fields.
 */
export const ensureDlmUserForWechatWeb = async ({
  openId,
  unionId,
  displayName,
  avatarUrl,
  profile,
}: EnsureWechatWebDlmUserInput): Promise<{ dlmUser: DlmUserWithMember; bindingId: string }> => {
  return prisma.$transaction(async (tx) => {
    await lockWechatIdentitiesTx(tx, {
      providerKeys: [{ provider: AccountProvider.WECHAT_WEB, providerUserId: openId }], unionIds: [unionId],
    });
    const existingBinding = await tx.accountBinding.findUnique({
      where: {
        provider_providerUserId: {
          provider: AccountProvider.WECHAT_WEB,
          providerUserId: openId,
        },
      },
      include: {
        dlmUser: {
          include: dlmUserWithMember,
        },
      },
    });

    if (existingBinding) {
      if (unionId && existingBinding.unionId && existingBinding.unionId !== unionId) {
        throw new Error('WECHAT_WEB_ACCOUNT_MISMATCH');
      }

      await tx.accountBinding.update({
        where: { id: existingBinding.id },
        data: buildBindingPatch(profile, unionId),
      });

      const dlmUser = await tx.dlmUser.update({
        where: { dlmId: existingBinding.dlmId },
        data: buildWechatProfilePatch(displayName, avatarUrl),
        include: dlmUserWithMember,
      });

      return { dlmUser, bindingId: existingBinding.id };
    }

    if (!unionId) {
      throw new Error('WECHAT_WEB_UNIONID_REQUIRED');
    }

    const reusableBinding = await tx.accountBinding.findFirst({
      where: {
        provider: {
          in: [AccountProvider.WECHAT_MINIPROGRAM, AccountProvider.WECHAT_WEB],
        },
        unionId,
      },
      include: {
        dlmUser: {
          include: dlmUserWithMember,
        },
      },
      orderBy: { createdAt: 'asc' },
    });

    const dlmUser = reusableBinding
      ? await tx.dlmUser.update({
          where: { dlmId: reusableBinding.dlmId },
          data: buildWechatProfilePatch(displayName, avatarUrl),
          include: dlmUserWithMember,
        })
      : await tx.dlmUser.create({
          data: {
            dlmId: generateDlmId(),
            ...buildWechatProfilePatch(displayName, avatarUrl),
          },
          include: dlmUserWithMember,
        });

    const binding = await tx.accountBinding.create({
      data: {
        dlmId: dlmUser.dlmId,
        provider: AccountProvider.WECHAT_WEB,
        providerUserId: openId,
        unionId,
        lastLoginAt: new Date(),
        ...(profile !== undefined ? { profile } : {}),
      },
    });

    return { dlmUser, bindingId: binding.id };
  });
};

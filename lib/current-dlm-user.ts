import { Prisma } from '@prisma/client';
import { prisma } from '@/lib/prisma';
import { generateDlmId } from '@/lib/dlm-id';
import { getServerSession } from '@/lib/session';
import { getWechatProgramSessionFromRequest } from '@/lib/wechat-program-session';

const dlmUserWithMember = {
  member: true,
} satisfies Prisma.DlmUserInclude;

export type CurrentDlmUser = {
  sessionSource: 'wechat_program' | 'web';
  dlmUser: Prisma.DlmUserGetPayload<{ include: typeof dlmUserWithMember }>;
  dlmId: string;
  discordUserId: string | null;
};

const buildDiscordAvatarUrl = (discordId: string, avatar?: string | null) => {
  if (!avatar) return null;
  return `https://cdn.discordapp.com/avatars/${discordId}/${avatar}.${avatar.startsWith('a_') ? 'gif' : 'png'}`;
};

export const getCurrentDlmUser = async (request?: Request): Promise<CurrentDlmUser | null> => {
  if (request) {
    const wechatProgramSession = await getWechatProgramSessionFromRequest(request);
    if (wechatProgramSession) {
      return {
        sessionSource: 'wechat_program',
        dlmUser: wechatProgramSession.dlmUser,
        dlmId: wechatProgramSession.dlmUser.dlmId,
        discordUserId: wechatProgramSession.dlmUser.discordUserId ?? null,
      };
    }
  }

  const webSession = await getServerSession();
  if (!webSession) {
    return null;
  }

  if (webSession.dlmId) {
    const dlmUser = await prisma.dlmUser.findUnique({
      where: { dlmId: webSession.dlmId },
      include: dlmUserWithMember,
    });

    if (!dlmUser) {
      return null;
    }

    // The web WeChat callback has already refreshed the WeChat profile. Do
    // not treat its display name as a Discord name if this user later binds
    // Discord as well.
    if (webSession.authProvider === 'wechat_web') {
      return {
        sessionSource: 'web',
        dlmUser,
        dlmId: dlmUser.dlmId,
        discordUserId: dlmUser.discordUserId ?? null,
      };
    }
  }

  if (!webSession.discordId) {
    return null;
  }

  const discordUserId = webSession.discordId;
  const fallbackDiscordAvatar = buildDiscordAvatarUrl(discordUserId, webSession.avatar);
  const ensured = await prisma.$transaction(async tx => {
    // Take the DLM lock before reading the Member mirror. An older snapshot here
    // can otherwise overwrite a payment made concurrently by the bot.
    let dlmId = webSession.dlmId;
    if (dlmId) {
      const locked = await tx.dlmUser.updateMany({ where: { dlmId }, data: { discordUserId } });
      if (!locked.count) return null;
    } else {
      const identity = await tx.dlmUser.upsert({
        where: { discordUserId },
        create: { dlmId: generateDlmId(), discordUserId },
        update: { discordUserId },
        select: { dlmId: true },
      });
      dlmId = identity.dlmId;
    }
    const [member] = await tx.$queryRaw<Array<{
      serverDisplayName: string | null;
      totalBalance: Prisma.Decimal;
      income: Prisma.Decimal;
      recharge: Prisma.Decimal;
      totalSpent: Prisma.Decimal;
    }>>`SELECT "serverDisplayName", "totalBalance", "income", "recharge", "totalSpent"
        FROM "Member" WHERE "discordUserId" = ${discordUserId} FOR UPDATE`;
    return tx.dlmUser.update({
      where: { dlmId },
      data: {
        discordDisplayName: member?.serverDisplayName ?? webSession.username,
        discordAvatarUrl: fallbackDiscordAvatar,
        ...(member && {
          totalBalance: member.totalBalance,
          income: member.income,
          recharge: member.recharge,
          totalSpent: member.totalSpent,
        }),
      },
      include: dlmUserWithMember,
    });
  });
  if (!ensured) return null;

  return {
    sessionSource: 'web',
    dlmUser: ensured,
    dlmId: ensured.dlmId,
    discordUserId: ensured.discordUserId ?? null,
  };
};

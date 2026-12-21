import { prisma } from '@/lib/prisma';
import { dlmUserWithMember, type DlmUserWithMember } from '@/lib/dlm-user';
import { getServerSession } from '@/lib/session';
import { getWechatProgramSessionFromRequest } from '@/lib/wechat-program-session';

export type CurrentDlmUser = {
  sessionSource: 'wechat_program' | 'web';
  dlmUser: DlmUserWithMember;
  dlmId: string;
  discordUserId: string | null;
};

// The membership relation can now contain a private custody record even
// without a Discord login. Do not expose that internal key to API callers.
function publicProfile(user: DlmUserWithMember): DlmUserWithMember {
  return user.member && user.member.discordUserId !== user.discordUserId ? { ...user, member: null } : user;
}

export const getCurrentDlmUser = async (request?: Request): Promise<CurrentDlmUser | null> => {
  if (request) {
    const wechatProgramSession = await getWechatProgramSessionFromRequest(request);
    if (wechatProgramSession) {
      return {
        sessionSource: 'wechat_program',
        dlmUser: publicProfile(wechatProgramSession.dlmUser),
        dlmId: wechatProgramSession.dlmUser.dlmId,
        discordUserId: wechatProgramSession.dlmUser.discordUserId ?? null,
      };
    }
  }

  const webSession = await getServerSession();
  // Session validation resolves even an old Discord cookie to a DLM owner.
  // A login refresh must never relink a retired account or restore old funds.
  if (!webSession?.dlmId) return null;
  const dlmUser = await prisma.dlmUser.findUnique({
    where: { dlmId: webSession.dlmId },
    include: dlmUserWithMember,
  });
  if (!dlmUser || dlmUser.discordUserId !== webSession.discordId ||
      dlmUser.sessionVersion !== (webSession.sessionVersion ?? 1)) return null;

  // A cookie is never authoritative for live guild or OAuth profile data.
  if (webSession.authProvider !== 'wechat_web' && !webSession.discordId) return null;

  return {
    sessionSource: 'web',
    dlmUser: publicProfile(dlmUser),
    dlmId: dlmUser.dlmId,
    discordUserId: dlmUser.discordUserId,
  };
};

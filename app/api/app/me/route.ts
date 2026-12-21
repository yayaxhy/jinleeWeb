import { NextResponse } from 'next/server';
import { getCurrentDlmUser } from '@/lib/current-dlm-user';
import { summarizeDlmUser, type DlmUserWithMember } from '@/lib/dlm-user';
import { revokeWechatProgramSession } from '@/lib/wechat-program-session';
import { getHomePendingTask, getHomeRecommendationIds, getMiniAvailability, getMiniNotificationSettings } from '@/lib/mini-program-account';

// Preserve the older app response shape using the same DLM wallet as user.
const buildMemberPayload = (wallet: DlmUserWithMember) => {
  const { member } = wallet;
  if (!member || !wallet.discordUserId || member.discordUserId !== wallet.discordUserId) {
    return { linked: false };
  }

  return {
    linked: true,
    discordUserId: wallet.discordUserId,
    status: member.status,
    serverDisplayName: member.serverDisplayName ?? null,
    totalBalance: wallet.totalBalance.toString(),
    income: wallet.income.toString(),
    bonusBalance: wallet.bonusBalance.toString(),
    recharge: wallet.recharge.toString(),
    totalSpent: wallet.totalSpent.toString(),
  };
};

export async function GET(request: Request) {
  const currentUser = await getCurrentDlmUser(request);
  if (!currentUser) {
    return NextResponse.json({ ok: false, error: 'unauthorized' }, { status: 401 });
  }

  const [availability, pendingTask, recommendedPeiwanIds] = await Promise.all([
    getMiniAvailability(currentUser),
    getHomePendingTask(currentUser),
    getHomeRecommendationIds(currentUser),
  ]);

  return NextResponse.json({
    ok: true,
    sessionSource: currentUser.sessionSource,
    user: summarizeDlmUser(currentUser.dlmUser),
    member: buildMemberPayload(currentUser.dlmUser),
    availability,
    pendingTask,
    notificationSettings: getMiniNotificationSettings(currentUser),
    recommendedPeiwanIds,
  });
}

export async function DELETE(request: Request) {
  await revokeWechatProgramSession(request);
  return NextResponse.json({ ok: true });
}

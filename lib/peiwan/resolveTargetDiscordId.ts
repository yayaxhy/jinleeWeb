import { prisma } from '@/lib/prisma';

// A retired Member key can preserve historical foreign keys, but it cannot
// receive a new voucher or gift. Check the live DLM identity on both paths.
export async function resolveTargetDiscordId(raw?: string | null) {
  const value = raw?.trim();
  if (!value) return null;
  const member = await prisma.member.findUnique({
    where: { discordUserId: value, dlmUser: { discordUserId: value } },
    select: { discordUserId: true },
  });
  if (member) return member.discordUserId;

  const numeric = Number(value);
  if (!Number.isInteger(numeric) || numeric < 1 || numeric > 2147483647) return null;
  const peiwan = await prisma.pEIWAN.findUnique({
    where: { PEIWANID: numeric },
    select: { discordUserId: true, member: { select: { dlmUser: { select: { discordUserId: true } } } } },
  });
  return peiwan && peiwan.member.dlmUser.discordUserId === peiwan.discordUserId ? peiwan.discordUserId : null;
}

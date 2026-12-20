import { MemberStatus, type Prisma } from '@prisma/client';
import { prisma } from '@/lib/prisma';

export async function getNextPeiwanId(db: Pick<Prisma.TransactionClient, 'pEIWAN'>) {
  const latest = await db.pEIWAN.findFirst({
    orderBy: [{ createdAt: 'desc' }, { PEIWANID: 'desc' }],
    select: { PEIWANID: true },
  });
  if (!latest) return 1;

  // A manually assigned ID can start a run of already occupied numbers.
  let candidate = latest.PEIWANID + 1;
  const batchSize = 128;
  while (true) {
    const occupied = await db.pEIWAN.findMany({
      where: { PEIWANID: { gte: candidate } },
      orderBy: { PEIWANID: 'asc' },
      select: { PEIWANID: true },
      take: batchSize,
    });
    for (const { PEIWANID } of occupied) {
      if (PEIWANID !== candidate) return candidate;
      candidate++;
    }
    if (occupied.length < batchSize) return candidate;
  }
}

export async function registerPeiwanProfile(discordUserId: string) {
  return prisma.$transaction(async (tx) => {
    await tx.member.upsert({
      where: { discordUserId },
      update: {},
      create: { discordUserId },
    });

    await tx.member.update({
      where: { discordUserId },
      data: {
        status: MemberStatus.PEIWAN,
      },
    });

    const peiwan = await tx.pEIWAN.findUnique({
      where: { discordUserId },
      select: { PEIWANID: true, defaultQuotationCode: true },
    });

    if (!peiwan) {
      throw new Error('尚未在陪玩表中找到该用户，请先写入数据。');
    }

    return peiwan;
  });
}

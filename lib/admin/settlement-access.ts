import { cache } from 'react';
import { prisma } from '@/lib/prisma';

// The reconciliation page also shows historical accounts for existing backoffice users.
export const hasSettlementAccount = cache(
  async (discordId: string) =>
    (await prisma.settlementAccount.count({ where: { ownerDiscordId: discordId } })) > 0,
);

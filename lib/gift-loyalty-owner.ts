import type { Prisma } from '@prisma/client';
import { postInternalBot } from './internal-bot';

// Store only the stable DLM account, even when the administrator supplies a
// Discord ID. An empty selection removes the binding; a miss must not clear it.
export async function resolveGiftOwner(
  db: Pick<Prisma.TransactionClient, 'dlmUser'>, category: string, input: string,
) {
  const value = input.trim();
  if (category !== '老板' || !value) return { valid: true as const, dlmId: null };
  if (value.length > 128) return { valid: false as const };
  const match = await db.dlmUser.findMany({
    where: { OR: [{dlmId: value}, {discordUserId: value}] },
    select: {dlmId: true}, take: 2,
  });
  return match.length === 1 ? {valid: true as const, dlmId: match[0].dlmId} : {valid: false as const};
}

export const giftOwnerSelection = {
  dlmId: true,
  owner: {select: {
    discordUserId: true, discordDisplayName: true,
    member: {select: {serverDisplayName: true}},
  }},
} satisfies Prisma.GiftLoyaltyOwnerSelect;

export function giftOwnerView(rows: Prisma.GiftLoyaltyOwnerGetPayload<{select: typeof giftOwnerSelection}>[]) {
  const binding = rows[0];
  const user = binding?.owner;
  return {
    ownerId: binding?.dlmId ?? '',
    ownerDisplayName: user?.discordUserId
      ? user.member?.serverDisplayName?.trim() || user.discordDisplayName?.trim() || ''
      : '',
  };
}

// Resolve the server nickname only when binding. Never hold an open database
// transaction while waiting for Discord. A stale result cannot relabel a new owner.
export async function boundGiftOwnerView(
  rows: Parameters<typeof giftOwnerView>[0],
  lookup = (discordId: string) => postInternalBot<{isMember: boolean; displayName?: string | null}>(
    '/internal/discord/membership', {discordId, includeDisplayName: true}, {timeoutMs: 2500},
  ),
  cache?: Pick<Prisma.TransactionClient, 'member'>,
) {
  const cached = giftOwnerView(rows);
  const discordId = rows[0]?.owner.discordUserId;
  if (!discordId) return cached;
  const profile = await lookup(discordId).catch(() => null);
  const name = profile?.isMember && profile.displayName?.trim();
  if (!name) return cached;
  const member = rows[0].owner.member;
  if (cache && member && member.serverDisplayName !== name) {
    // Only a successful bind refreshes the cached name. A concurrent nickname
    // change or account move must win over this earlier Discord lookup.
    await cache.member.updateMany({
      where: { dlmId: rows[0].dlmId, discordUserId: discordId, serverDisplayName: member.serverDisplayName },
      data: { serverDisplayName: name },
    }).catch(() => console.warn('[gift-owner] nickname cache refresh failed'));
  }
  return {...cached, ownerDisplayName: name};
}

import type { Prisma } from '@prisma/client';
import { prisma } from './prisma';

const guildId = 'master-controls:v1';

async function readSettings(db: Prisma.TransactionClient, activeVersion: number): Promise<Prisma.JsonObject> {
  if (activeVersion === 0) return {};
  const version = await db.botRuntimeConfigVersion.findUnique({
    where: { guildId_version: { guildId, version: activeVersion } },
    select: { settings: true },
  });
  const settings = version?.settings;
  if (!settings || typeof settings !== 'object' || Array.isArray(settings)) {
    throw new Error('Invalid active master controls version');
  }
  return settings;
}

function profileDmEnabled(settings: Prisma.JsonObject) {
  const value = settings.peiwanProfileDmEnabled;
  if (value === undefined) return true;
  if (typeof value !== 'boolean') throw new Error('Invalid peiwanProfileDmEnabled setting');
  return value;
}

export async function getMasterControls() {
  const config = await prisma.botRuntimeConfig.findUnique({ where: { guildId }, select: { activeVersion: true } });
  const settings = await readSettings(prisma, config?.activeVersion ?? 0);
  return { peiwanProfileDmEnabled: profileDmEnabled(settings) };
}

export async function setPeiwanProfileDmEnabled(enabled: boolean, actorId: string) {
  return prisma.$transaction(async (tx) => {
    await tx.botRuntimeConfig.createMany({ data: [{ guildId }], skipDuplicates: true });
    const [config] = await tx.$queryRaw<{ activeVersion: number }[]>`
      SELECT "activeVersion" FROM "BotRuntimeConfig" WHERE "guildId" = ${guildId} FOR UPDATE
    `;
    const settings = await readSettings(tx, config.activeVersion);
    if (profileDmEnabled(settings) !== enabled) {
      const version = config.activeVersion + 1;
      await tx.botRuntimeConfigVersion.create({
        data: {
          guildId, version, settings: { ...settings, peiwanProfileDmEnabled: enabled },
          createdBy: actorId, reason: 'peiwan_profile_dm_enabled',
        },
      });
      await tx.botRuntimeConfig.update({
        where: { guildId },
        data: { activeVersion: version, revision: { increment: 1 } },
      });
    }
    return { peiwanProfileDmEnabled: enabled };
  });
}

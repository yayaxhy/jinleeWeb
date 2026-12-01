import {
  KnowledgeAccessError, defaultKnowledgeAccessSettings, isDiscordUserId,
  knowledgeAccessConfigKey, normalizeKnowledgeAccessSettings, parseKnowledgeAccessUpdate,
  type KnowledgeAccessSettings, type KnowledgeAccessState,
} from './knowledge-access-contract';

type ConfigRow = { revision: number; activeVersion: number };
export type KnowledgeAccessStore = {
  botRuntimeConfig: {
    findUnique(args: { where: { guildId: string }; select: { revision: true; activeVersion: true } }): Promise<ConfigRow | null>;
    createMany(args: { data: Array<{ guildId: string }>; skipDuplicates: boolean }): Promise<unknown>;
    updateMany(args: { where: { guildId: string; revision: number; activeVersion: number }; data: { revision: { increment: number }; activeVersion: number } }): Promise<{ count: number }>;
  };
  botRuntimeConfigVersion: {
    findUnique(args: { where: { guildId_version: { guildId: string; version: number } }; select: { settings: true } }): Promise<{ settings: unknown } | null>;
    create(args: { data: { guildId: string; version: number; settings: KnowledgeAccessSettings; createdBy: string; reason: string } }): Promise<unknown>;
  };
};
export type KnowledgeAccessDb = KnowledgeAccessStore & {
  $transaction<T>(callback: (tx: KnowledgeAccessStore) => Promise<T>): Promise<T>;
};

/** Shared runtime tables, isolated namespaced row. GET never creates defaults. */
export function createKnowledgeAccessService(db: KnowledgeAccessDb, guildId: string) {
  const key = knowledgeAccessConfigKey(guildId);
  const select = { revision: true, activeVersion: true } as const;

  async function load(): Promise<KnowledgeAccessState> {
    const config = await db.botRuntimeConfig.findUnique({ where: { guildId: key }, select });
    if (!config) return { revision: 0, settings: defaultKnowledgeAccessSettings() };
    if (!Number.isSafeInteger(config.revision) || config.revision < 0
      || !Number.isSafeInteger(config.activeVersion) || config.activeVersion < 0) {
      throw new KnowledgeAccessError(503, 'knowledge_access_unavailable');
    }
    if (!config.activeVersion) {
      if (config.revision !== 0) throw new KnowledgeAccessError(503, 'knowledge_access_unavailable');
      return { revision: 0, settings: defaultKnowledgeAccessSettings() };
    }
    const version = await db.botRuntimeConfigVersion.findUnique({
      where: { guildId_version: { guildId: key, version: config.activeVersion } },
      select: { settings: true },
    });
    if (!version) throw new KnowledgeAccessError(503, 'knowledge_access_unavailable');
    try { return { revision: config.revision, settings: normalizeKnowledgeAccessSettings(version.settings) }; }
    catch { throw new KnowledgeAccessError(503, 'knowledge_access_unavailable'); }
  }

  async function save(value: unknown, actorId: string): Promise<KnowledgeAccessState> {
    const update = parseKnowledgeAccessUpdate(value);
    if (!isDiscordUserId(actorId)) throw new KnowledgeAccessError(403, 'knowledge_access_forbidden');
    try {
      return await db.$transaction(async tx => {
        await tx.botRuntimeConfig.createMany({ data: [{ guildId: key }], skipDuplicates: true });
        const current = await tx.botRuntimeConfig.findUnique({ where: { guildId: key }, select });
        if (!current || current.revision !== update.revision) {
          throw new KnowledgeAccessError(409, 'knowledge_access_conflict');
        }
        if (!Number.isSafeInteger(current.activeVersion) || current.activeVersion < 0
          || current.activeVersion >= 2_147_483_647) {
          throw new KnowledgeAccessError(503, 'knowledge_access_unavailable');
        }
        const version = current.activeVersion + 1;
        const updated = await tx.botRuntimeConfig.updateMany({
          where: { guildId: key, revision: current.revision, activeVersion: current.activeVersion },
          data: { revision: { increment: 1 }, activeVersion: version },
        });
        if (updated.count !== 1) throw new KnowledgeAccessError(409, 'knowledge_access_conflict');
        await tx.botRuntimeConfigVersion.create({ data: {
          guildId: key, version, settings: update.settings, createdBy: actorId, reason: 'knowledge_access_settings',
        } });
        // Return the committed snapshot without a second read that could fail
        // after a successful save or race a newer administrator's version.
        return { revision: current.revision + 1, settings: update.settings };
      });
    } catch (error) {
      if (error instanceof KnowledgeAccessError) throw error;
      if (['P2002', 'P2034'].includes(String((error as { code?: string })?.code))) {
        throw new KnowledgeAccessError(409, 'knowledge_access_conflict');
      }
      throw new KnowledgeAccessError(503, 'knowledge_access_unavailable');
    }
  }
  return { load, save };
}

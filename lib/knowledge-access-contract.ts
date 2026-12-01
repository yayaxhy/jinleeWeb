export const KNOWLEDGE_ACCESS_SCHEMA_VERSION = 1 as const;
export const KNOWLEDGE_ACCESS_MAX_IDS = 1_000;
export const KNOWLEDGE_ACCESS_MAX_BODY_BYTES = 64 * 1024;
export const DEFAULT_KNOWLEDGE_GUILD_ID = '1551704194438922310';

export type KnowledgeAudience = 'all' | 'selected';
export type KnowledgeAccessSettings = {
  schemaVersion: 1;
  enabled: boolean;
  audience: KnowledgeAudience;
  allowedDiscordIds: string[];
  blockedDiscordIds: string[];
};
export type KnowledgeAccessState = { revision: number; settings: KnowledgeAccessSettings };
export class KnowledgeAccessError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    readonly field?: 'allowedDiscordIds' | 'blockedDiscordIds',
  ) { super(code); }
}

export function isDiscordUserId(value: unknown): value is string {
  return typeof value === 'string' && /^[1-9]\d{16,19}$/.test(value)
    && BigInt(value) <= BigInt('18446744073709551615');
}

export function knowledgeAccessConfigKey(guildId: string): string {
  if (!isDiscordUserId(guildId)) throw new KnowledgeAccessError(503, 'knowledge_access_guild_invalid');
  // A separate row never changes or reactivates historical business routing.
  return `knowledge-access:v1:${guildId}`;
}

export function getKnowledgeAccessGuildId(env: Readonly<Record<string, string | undefined>>): string {
  return env.DISCORD_BUSINESS_GUILD_ID?.trim() || DEFAULT_KNOWLEDGE_GUILD_ID;
}

export function defaultKnowledgeAccessSettings(): KnowledgeAccessSettings {
  return { schemaVersion: 1, enabled: false, audience: 'selected', allowedDiscordIds: [], blockedDiscordIds: [] };
}

function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new KnowledgeAccessError(400, 'knowledge_access_invalid_settings');
  }
  return value as Record<string, unknown>;
}

function normalizeIds(value: unknown, field: 'allowedDiscordIds' | 'blockedDiscordIds'): string[] {
  if (!Array.isArray(value)) throw new KnowledgeAccessError(400, 'knowledge_access_invalid_ids', field);
  if (value.length > KNOWLEDGE_ACCESS_MAX_IDS) throw new KnowledgeAccessError(400, 'knowledge_access_too_many_ids', field);
  const result: string[] = [];
  for (const item of value) {
    if (typeof item !== 'string' || !isDiscordUserId(item.trim())) {
      throw new KnowledgeAccessError(400, 'knowledge_access_invalid_ids', field);
    }
    result.push(item.trim());
  }
  return [...new Set(result)];
}

export function parseDiscordIdText(text: string, field: 'allowedDiscordIds' | 'blockedDiscordIds'): string[] {
  return normalizeIds(text.split(/\r?\n/).map(id => id.trim()).filter(Boolean), field);
}

export function normalizeKnowledgeAccessSettings(value: unknown): KnowledgeAccessSettings {
  const body = record(value);
  const keys = ['schemaVersion', 'enabled', 'audience', 'allowedDiscordIds', 'blockedDiscordIds'];
  if (Object.keys(body).some(key => !keys.includes(key))
    || body.schemaVersion !== KNOWLEDGE_ACCESS_SCHEMA_VERSION
    || typeof body.enabled !== 'boolean'
    || (body.audience !== 'all' && body.audience !== 'selected')) {
    throw new KnowledgeAccessError(400, 'knowledge_access_invalid_settings');
  }
  return {
    schemaVersion: KNOWLEDGE_ACCESS_SCHEMA_VERSION, enabled: body.enabled, audience: body.audience,
    allowedDiscordIds: normalizeIds(body.allowedDiscordIds, 'allowedDiscordIds'),
    blockedDiscordIds: normalizeIds(body.blockedDiscordIds, 'blockedDiscordIds'),
  };
}

export function normalizeKnowledgeAccessState(value: unknown): KnowledgeAccessState {
  const body = record(value);
  if (!Number.isSafeInteger(body.revision) || Number(body.revision) < 0) {
    throw new KnowledgeAccessError(400, 'knowledge_access_invalid_revision');
  }
  return { revision: Number(body.revision), settings: normalizeKnowledgeAccessSettings(body.settings) };
}

export function parseKnowledgeAccessUpdate(value: unknown): KnowledgeAccessState {
  const body = record(value);
  if (Object.keys(body).some(key => !['expectedRevision', 'settings'].includes(key))) {
    throw new KnowledgeAccessError(400, 'knowledge_access_invalid_settings');
  }
  if (!Number.isSafeInteger(body.expectedRevision) || Number(body.expectedRevision) < 0
    || Number(body.expectedRevision) >= 2_147_483_647) {
    throw new KnowledgeAccessError(400, 'knowledge_access_invalid_revision');
  }
  return { revision: Number(body.expectedRevision), settings: normalizeKnowledgeAccessSettings(body.settings) };
}

export function isKnowledgeAccessAllowed(settings: KnowledgeAccessSettings, userId: string): boolean {
  if (!settings.enabled || !isDiscordUserId(userId)) return false;
  if (settings.blockedDiscordIds.includes(userId)) return false;
  return settings.audience === 'all' || settings.allowedDiscordIds.includes(userId);
}

import { createHash } from 'node:crypto';
import { Prisma, type PrismaClient } from '@prisma/client';
import { ArticleError, articleId } from './knowledge-article-contract';
import { isDiscordUserId } from './knowledge-access-contract';
import type {
  KnowledgeOption,
  SourceCatalog,
  SourceCommand,
  SourceJob,
  SourceView,
  SourcesView,
} from './knowledge-source-contract';

type ApiPath = 'catalog' | 'analyze-code' | 'sync' | 'status';
type Internal = (
  path: ApiPath,
  data?: Record<string, unknown>,
  id?: string,
) => Promise<Record<string, unknown>>;
type Db = Pick<PrismaClient, 'knowledgeSource' | 'knowledgeQuestion' | 'knowledgeSyncRun' | '$transaction'>;

export const callKnowledgeBot: Internal = async (path, data, id) => {
  const token = process.env.INTERNAL_API_TOKEN;
  if (!token) throw new ArticleError(503, 'bot_unavailable');
  const host = process.env.INTERNAL_API_HOST ?? '127.0.0.1';
  const port = process.env.INTERNAL_API_PORT ?? '3710';
  const url = new URL('/internal/knowledge/' + path, 'http://' + host + ':' + port);
  if (id) url.searchParams.set('id', id);
  const response = await fetch(url, {
    method: data ? 'POST' : 'GET',
    cache: 'no-store',
    redirect: 'error',
    signal: AbortSignal.timeout(12_000),
    headers: { 'X-Internal-Token': token, 'Content-Type': 'application/json' },
    ...(data ? { body: JSON.stringify(data) } : {}),
  });
  if (!response.ok) throw new ArticleError(response.status === 409 ? 409 : 503, 'bot_unavailable');
  const result: unknown = await response.json();
  if (!result || typeof result !== 'object' || !('ok' in result) || result.ok !== true)
    throw new ArticleError(503, 'bot_unavailable');
  return result as Record<string, unknown>;
};

const select = {
  id: true,
  channelId: true,
  channelName: true,
  trustedRoleIds: true,
  enabled: true,
  syncStatus: true,
  updatedAt: true,
} as const;
type Source = Prisma.KnowledgeSourceGetPayload<{ select: typeof select }>;
function view(row: Source): SourceView {
  const token = createHash('sha256')
    .update(JSON.stringify([row.id, row.enabled, [...row.trustedRoleIds].sort()]))
    .digest('hex');
  const { updatedAt, ...source } = row;
  const expired = source.syncStatus === 'RUNNING' && updatedAt.getTime() < Date.now() - 2 * 3600_000;
  return { ...source, syncStatus: expired ? 'FAILED' : source.syncStatus, token };
}
export function parseSourceCommand(raw: unknown): SourceCommand {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new ArticleError(400, 'invalid_request');
  const data = raw as Record<string, unknown>;
  if (data.action === 'sync') return { action: 'sync', sourceId: articleId(data.sourceId) };
  if (data.action === 'analyze') return { action: 'analyze' };
  if (
    data.action !== 'configure' ||
    !isDiscordUserId(data.channelId) ||
    typeof data.enabled !== 'boolean' ||
    !(data.token === null || (typeof data.token === 'string' && /^[a-f0-9]{64}$/.test(data.token))) ||
    !Array.isArray(data.trustedRoleIds) ||
    data.trustedRoleIds.length > 250 ||
    !data.trustedRoleIds.every(isDiscordUserId)
  ) {
    throw new ArticleError(400, 'invalid_source');
  }
  return {
    action: 'configure',
    channelId: data.channelId,
    enabled: data.enabled,
    trustedRoleIds: [...new Set(data.trustedRoleIds)].sort(),
    token: data.token,
  };
}
function namedOptions(raw: unknown, guild: string): KnowledgeOption[] {
  if (!Array.isArray(raw)) throw new ArticleError(503, 'catalog_unavailable');
  return raw.flatMap((v) =>
    v &&
    typeof v === 'object' &&
    isDiscordUserId(v.id) &&
    v.id !== guild &&
    v.managed !== true &&
    typeof v.name === 'string'
      ? [{ id: v.id, name: v.name.slice(0, 120) }]
      : [],
  );
}
function asJob(data: Record<string, unknown>): SourceJob {
  if (
    typeof data.id !== 'string' ||
    !['IDLE', 'RUNNING', 'SUCCEEDED', 'FAILED'].includes(String(data.status))
  )
    throw new ArticleError(503, 'bot_unavailable');
  return {
    id: articleId(data.id),
    status: data.status as SourceJob['status'],
    ...(typeof data.processedCount === 'number' ? { processedCount: data.processedCount } : {}),
  };
}

export function createSourceService(db: Db, guildId: string, bot: Internal = callKnowledgeBot) {
  async function catalog(): Promise<SourceCatalog> {
    const data = await bot('catalog');
    if (data.guildId !== guildId) throw new ArticleError(503, 'guild_mismatch');
    return { channels: namedOptions(data.channels, guildId), roles: namedOptions(data.roles, guildId) };
  }
  async function overview(after?: string): Promise<SourcesView> {
    const cutoff = new Date(Date.now() - 30 * 24 * 3600 * 1000);
    const [sources, options, rows, latestAnalysis] = await Promise.all([
      db.knowledgeSource.findMany({ where: { guildId }, orderBy: { channelId: 'asc' }, select }),
      catalog().catch(() => null),
      db.knowledgeQuestion.findMany({
        where: { status: 'OPEN', createdAt: { gte: cutoff }, guildId },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        ...(after ? { cursor: { id: after }, skip: 1 } : {}),
        take: 16,
        select: { id: true, question: true, createdAt: true },
      }),
      db.knowledgeSyncRun.findFirst({
        where: { kind: 'code', sourceId: null },
        orderBy: { startedAt: 'desc' },
        select: { id: true, status: true, processedCount: true, startedAt: true },
      }),
    ]);
    return {
      sources: sources.map(view),
      catalog: options,
      questions: rows.slice(0, 15).map((q) => ({ ...q, createdAt: q.createdAt.toISOString() })),
      nextCursor: rows.length > 15 ? rows[14].id : null,
      latestAnalysis: latestAnalysis
        ? {
            id: latestAnalysis.id,
            processedCount: latestAnalysis.processedCount,
            status:
              latestAnalysis.status === 'RUNNING' &&
              latestAnalysis.startedAt.getTime() < Date.now() - 10 * 60_000
                ? 'FAILED'
                : latestAnalysis.status,
          }
        : null,
    };
  }
  async function configure(command: Extract<SourceCommand, { action: 'configure' }>, actorId: string) {
    const { channelId, enabled, trustedRoleIds, token } = command;
    // Emergency disabling must still work if Discord or the bot is offline.
    const disabling = !enabled && token !== null;
    const choices = disabling ? null : await catalog();
    const channel = choices?.channels.find((c) => c.id === channelId);
    if (
      !disabling &&
      (!channel ||
        !trustedRoleIds.length ||
        trustedRoleIds.some((id) => !choices!.roles.some((r) => r.id === id)))
    ) {
      throw new ArticleError(400, 'invalid_source');
    }
    try {
      return await db.$transaction(
        async (tx) => {
          const current = await tx.knowledgeSource.findUnique({
            where: { guildId_channelId: { guildId, channelId } },
            select,
          });
          if ((current ? view(current).token : null) !== token) throw new ArticleError(409, 'source_changed');
          const roles = disabling && current ? current.trustedRoleIds : trustedRoleIds;
          const changed =
            current &&
            (current.enabled !== enabled ||
              [...current.trustedRoleIds].sort().join(',') !== [...roles].sort().join(','));
          if (current && !changed) return view(current);
          const config = {
            enabled,
            trustedRoleIds: roles,
            channelName: channel?.name ?? current?.channelName ?? null,
            syncStatus: 'IDLE' as const,
            lastSyncedAt: null,
            lastSyncError: null,
          };
          const row = current
            ? await tx.knowledgeSource.update({ where: { id: current.id }, data: config, select })
            : await tx.knowledgeSource.create({
                data: { ...config, guildId, channelId, createdByDiscordId: actorId },
                select,
              });
          if (changed) {
            const where = { sourceId: row.id, kind: 'DISCORD' as const };
            await tx.knowledgeEntryRevision.updateMany({
              where: { entry: where, status: 'PUBLISHED' },
              data: { status: 'REMOVED' },
            });
            await tx.knowledgeEntry.updateMany({
              where: { ...where, status: 'PUBLISHED' },
              data: { status: 'REMOVED' },
            });
          }
          return view(row);
        },
        { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
      );
    } catch (error) {
      if (['P2002', 'P2034'].includes(String((error as { code?: string }).code)))
        throw new ArticleError(409, 'source_changed');
      throw error;
    }
  }
  async function execute(command: SourceCommand, actorId: string) {
    if (command.action === 'configure') return { source: await configure(command, actorId) };
    if (command.action === 'analyze') return { job: asJob(await bot('analyze-code', {})) };
    const source = await db.knowledgeSource.findFirst({
      where: { id: command.sourceId, guildId, enabled: true },
      select: { id: true },
    });
    if (!source) throw new ArticleError(404, 'source_not_found');
    return { job: asJob(await bot('sync', { sourceId: source.id })) };
  }
  return {
    overview,
    execute,
    status: async (id: string) => asJob(await bot('status', undefined, articleId(id))),
  };
}

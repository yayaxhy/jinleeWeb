import { createHash } from 'node:crypto';
import { Prisma, type PrismaClient } from '@prisma/client';
import { DEFAULT_KNOWLEDGE_GUILD_ID } from './knowledge-access-contract';
import {
  ArticleError,
  ARTICLE_CONTENT_LIMIT,
  type ArticleCommand,
  type ArticleDetail,
  type ArticlePage,
} from './knowledge-article-contract';

const editableKinds = ['MANUAL', 'CODE'] as const;
const includeLatest = {
  revisions: { orderBy: { version: 'desc' }, take: 1 },
} satisfies Prisma.KnowledgeEntryInclude;
type Entry = Prisma.KnowledgeEntryGetPayload<{ include: typeof includeLatest }>;

function belongsToGuild(value: Prisma.JsonValue, guildId: string) {
  if (value && typeof value === 'object' && !Array.isArray(value) && 'guildId' in value)
    return value.guildId === guildId;
  return guildId === DEFAULT_KNOWLEDGE_GUILD_ID;
}
function codeEvidence(hash: string | null, value: Prisma.JsonValue) {
  if (!hash || !value || typeof value !== 'object' || Array.isArray(value) || !Array.isArray(value.files))
    return null;
  const files = value.files.flatMap((item) =>
    item &&
    typeof item === 'object' &&
    !Array.isArray(item) &&
    typeof item.path === 'string' &&
    typeof item.hash === 'string'
      ? [item.path + ' · ' + item.hash]
      : [],
  );
  if (!files.length) return null;
  const points = Array.isArray(value.entryPoints)
    ? value.entryPoints.flatMap((point) => {
        if (
          !point ||
          typeof point !== 'object' ||
          Array.isArray(point) ||
          typeof point.path !== 'string' ||
          typeof point.line !== 'number' ||
          typeof point.symbol !== 'string'
        )
          return [];
        return [point.path + ':' + point.line + ' · ' + point.symbol];
      })
    : [];
  return { hash, files: [...files, ...points] };
}
function detail(entry: Entry): ArticleDetail {
  const latest = entry.revisions[0];
  const text = latest ?? entry;
  const token = createHash('sha256')
    .update(
      JSON.stringify([
        entry.status,
        entry.updatedAt,
        latest?.id,
        latest?.status,
        text.title,
        text.content,
        text.sourceHash,
        text.sourceFiles,
      ]),
    )
    .digest('hex');
  const evidence = entry.kind === 'CODE' ? codeEvidence(text.sourceHash, text.sourceFiles) : null;
  return {
    id: entry.id,
    title: text.title,
    status: entry.status,
    hasDraft: latest?.status === 'DRAFT',
    token,
    publishable:
      latest?.status === 'DRAFT' &&
      text.content.length <= ARTICLE_CONTENT_LIMIT &&
      (entry.kind === 'MANUAL' || evidence !== null),
    text: { title: text.title, content: text.content },
    published: entry.status === 'PUBLISHED' ? { title: entry.title, content: entry.content } : null,
    evidence,
  };
}

export function createArticleService(
  db: Pick<PrismaClient, 'knowledgeEntry' | '$transaction'>,
  guildId: string,
) {
  async function find(dbRead: Pick<Prisma.TransactionClient, 'knowledgeEntry'>, id: string) {
    const entry = await dbRead.knowledgeEntry.findFirst({
      where: { id, kind: { in: [...editableKinds] } },
      include: includeLatest,
    });
    if (
      !entry ||
      !belongsToGuild(entry.sourceFiles, guildId) ||
      (entry.revisions[0] && !belongsToGuild(entry.revisions[0].sourceFiles, guildId))
    )
      throw new ArticleError(404, 'article_not_found');
    return entry;
  }
  async function list(after?: string): Promise<ArticlePage> {
    // Filtering all authorized rows before the cursor would require a schema change
    // for legacy unscoped cards. Scan bounded pages and discard foreign rows.
    let cursor = after;
    const visible = [];
    while (visible.length < 13) {
      const rows = await db.knowledgeEntry.findMany({
        where: { kind: { in: [...editableKinds] } },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
        take: 30,
        select: {
          id: true,
          title: true,
          status: true,
          sourceFiles: true,
          revisions: { ...includeLatest.revisions, select: { title: true, status: true, sourceFiles: true } },
        },
      });
      for (const row of rows) {
        const rev = row.revisions[0];
        if (!belongsToGuild(row.sourceFiles, guildId) || (rev && !belongsToGuild(rev.sourceFiles, guildId)))
          continue;
        visible.push({
          id: row.id,
          title: rev?.title ?? row.title,
          status: row.status,
          hasDraft: rev?.status === 'DRAFT',
        });
        if (visible.length === 13) break;
      }
      if (rows.length < 30) break;
      cursor = rows[rows.length - 1].id;
    }
    return { items: visible.slice(0, 12), nextCursor: visible.length > 12 ? visible[11].id : null };
  }
  async function execute(command: ArticleCommand, actorId: string): Promise<ArticleDetail> {
    try {
      return await db.$transaction(
        async (tx) => {
          const { id, action } = command;
          if (action === 'create') {
            const { title, content } = command;
            const normalizedText = (title + '\n' + content).normalize('NFKC').toLowerCase();
            const fields = {
              title,
              content,
              normalizedText,
              createdByDiscordId: actorId,
              sourceFiles: { guildId },
            };
            const entry = await tx.knowledgeEntry.create({
              data: {
                ...fields,
                id,
                kind: 'MANUAL',
                priority: 100,
                updatedByDiscordId: actorId,
                revisions: { create: { ...fields, version: 1 } },
              },
              include: includeLatest,
            });
            return detail(entry);
          }

          const entry = await find(tx, id);
          const snapshot = detail(entry);
          if (snapshot.token !== command.token) throw new ArticleError(409, 'article_changed');
          const latest = entry.revisions[0];
          if (action === 'save') {
            const { title, content } = command;
            const reference = latest ?? entry;
            const sourceFiles = reference.sourceFiles === null ? Prisma.DbNull : reference.sourceFiles;
            const normalizedText = (title + '\n' + content).normalize('NFKC').toLowerCase();
            await tx.knowledgeEntryRevision.updateMany({
              where: { entryId: id, status: 'DRAFT' },
              data: { status: 'ARCHIVED' },
            });
            await tx.knowledgeEntryRevision.create({
              data: {
                entryId: id,
                version: (latest?.version ?? 0) + 1,
                title,
                content,
                normalizedText,
                sourceHash: reference.sourceHash,
                sourceFiles,
                createdByDiscordId: actorId,
              },
            });
            await tx.knowledgeEntry.update({
              where: { id },
              data: {
                updatedByDiscordId: actorId,
                ...(entry.status === 'PUBLISHED' ? {} : { status: 'DRAFT', title, content, normalizedText }),
              },
            });
          } else if (action === 'publish') {
            if (!latest || latest.status !== 'DRAFT') throw new ArticleError(409, 'article_changed');
            if (latest.content.length > ARTICLE_CONTENT_LIMIT) throw new ArticleError(400, 'invalid_text');
            if (entry.kind === 'CODE' && !snapshot.evidence)
              throw new ArticleError(409, 'missing_code_evidence');
            const now = new Date();
            await tx.knowledgeEntryRevision.updateMany({
              where: { entryId: id, status: 'PUBLISHED' },
              data: { status: 'ARCHIVED' },
            });
            await tx.knowledgeEntryRevision.update({
              where: { id: latest.id },
              data: { status: 'PUBLISHED', approvedAt: now, approvedByDiscordId: actorId },
            });
            await tx.knowledgeEntry.update({
              where: { id },
              data: {
                title: latest.title,
                content: latest.content,
                normalizedText: latest.normalizedText,
                sourceHash: latest.sourceHash,
                sourceFiles: latest.sourceFiles === null ? Prisma.DbNull : latest.sourceFiles,
                status: 'PUBLISHED',
                updatedByDiscordId: actorId,
                publishedAt: now,
              },
            });
          } else {
            if (entry.status !== 'PUBLISHED') throw new ArticleError(409, 'article_changed');
            await tx.knowledgeEntryRevision.updateMany({
              where: { entryId: id, status: { in: ['DRAFT', 'PUBLISHED'] } },
              data: { status: 'ARCHIVED' },
            });
            await tx.knowledgeEntry.update({
              where: { id },
              data: { status: 'ARCHIVED', publishedAt: null, updatedByDiscordId: actorId },
            });
          }
          return detail(await find(tx, id));
        },
        { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
      );
    } catch (error) {
      if (['P2002', 'P2034'].includes(String((error as { code?: string })?.code)))
        throw new ArticleError(409, 'article_changed');
      throw error;
    }
  }
  return { list, get: async (id: string) => detail(await find(db, id)), execute };
}

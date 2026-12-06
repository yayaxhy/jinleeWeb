import { canManageGuildOperations } from '@/lib/admin';
import { getKnowledgeAccessGuildId } from '@/lib/knowledge-access-contract';
import { handleKnowledgeArticles } from '@/lib/knowledge-article-admin';
import { createArticleService } from '@/lib/knowledge-article-service';
import { prisma } from '@/lib/prisma';
import { getServerSession } from '@/lib/session';

export const dynamic = 'force-dynamic';
function handle(request: Request) {
  return handleKnowledgeArticles(request, {
    session: getServerSession,
    isAdmin: canManageGuildOperations,
    service: () => createArticleService(prisma, getKnowledgeAccessGuildId(process.env)),
    publicUrl: process.env.NEXT_PUBLIC_SITE_URL ?? process.env.NEXTAUTH_URL,
  });
}
export const GET = handle;
export const POST = handle;

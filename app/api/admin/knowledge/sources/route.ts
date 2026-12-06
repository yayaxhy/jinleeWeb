import { canManageGuildOperations } from '@/lib/admin';
import { getKnowledgeAccessGuildId } from '@/lib/knowledge-access-contract';
import { handleKnowledgeSources } from '@/lib/knowledge-source-admin';
import { createSourceService } from '@/lib/knowledge-source-service';
import { prisma } from '@/lib/prisma';
import { getServerSession } from '@/lib/session';

export const dynamic = 'force-dynamic';
function handle(request: Request) {
  return handleKnowledgeSources(request, {
    session: getServerSession,
    isAdmin: canManageGuildOperations,
    service: () => createSourceService(prisma, getKnowledgeAccessGuildId(process.env)),
    publicUrl: process.env.NEXT_PUBLIC_SITE_URL ?? process.env.NEXTAUTH_URL,
  });
}
export const GET = handle;
export const POST = handle;

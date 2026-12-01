import { handleKnowledgeAccessAdmin } from '@/lib/knowledge-access-admin';
import { getKnowledgeAccessService } from '@/lib/knowledge-access-store';
import { getServerSession } from '@/lib/session';
import { canManageGuildOperations } from '@/lib/admin';

export const dynamic = 'force-dynamic';
function handle(request: Request) {
  return handleKnowledgeAccessAdmin(request, {
    session: getServerSession,
    isAdmin: canManageGuildOperations,
    load: () => getKnowledgeAccessService().load(),
    save: (value, actorId) => getKnowledgeAccessService().save(value, actorId),
    publicUrl: process.env.NEXT_PUBLIC_SITE_URL ?? process.env.NEXTAUTH_URL,
  });
}
export const GET = handle;
export const POST = handle;

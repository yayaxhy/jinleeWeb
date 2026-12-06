import { redirect } from 'next/navigation';
import { KnowledgeAccessManager } from '@/components/admin/KnowledgeAccessManager';
import { KnowledgeLibrary } from '@/components/admin/KnowledgeLibrary';
import { canManageGuildOperations } from '@/lib/admin';
import { getServerSession } from '@/lib/session';

export const dynamic = 'force-dynamic';

export default async function KnowledgeAccessPage() {
  const session = await getServerSession();
  if (!session?.discordId || !canManageGuildOperations(session.discordId)) redirect('/');
  return (
    <>
      <KnowledgeAccessManager />
      <KnowledgeLibrary />
    </>
  );
}

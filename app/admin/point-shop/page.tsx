import { redirect } from 'next/navigation';
import { canManagePointShop } from '@/lib/admin';
import { getServerSession } from '@/lib/session';

export const dynamic = 'force-dynamic';
export default async function PointShopAdminPage() {
  const session = await getServerSession();
  redirect(canManagePointShop(session?.discordId) ? '/admin/loyalty?tab=shop' : '/');
}

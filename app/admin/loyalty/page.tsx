import { redirect } from 'next/navigation';
import { canManagePointShop } from '@/lib/admin';
import { getServerSession } from '@/lib/session';
import { LoyaltyWorkspace } from '@/components/admin/loyalty/LoyaltyWorkspace';
import './loyalty.css';

export const metadata = { title: '积分运营' };
export const dynamic = 'force-dynamic';
export default async function LoyaltyPage({ searchParams }: { searchParams: Promise<{ tab?: string }> }) {
  const session = await getServerSession();
  if (!canManagePointShop(session?.discordId)) redirect('/');
  return <LoyaltyWorkspace tab={(await searchParams).tab} />;
}

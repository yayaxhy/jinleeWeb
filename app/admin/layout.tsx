import type { ReactNode } from 'react';
import type { Viewport } from 'next';
import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';
import { canViewAdminHome, isBackofficeDiscordId } from '@/lib/admin';
import { adminMenu } from '@/lib/admin/navigation';
import { hasSettlementAccount } from '@/lib/admin/settlement-access';
import { prisma } from '@/lib/prisma';
import { getSettlementOperableOwnerIds, isSettlementFinance } from '@/lib/settlement-reconciliation';
import { getServerSession } from '@/lib/session';
import { AdminFrame } from './_components/AdminFrame';
import { ADMIN_THEME_COOKIE } from './_components/AdminTheme';
import './admin.css';
import './workspace.css';
import './dashboard.css';
import './metrics.css';
import './sections.css';

export const metadata = {
  title: '点了么管理后台',
  robots: { index: false, follow: false },
};

export const viewport: Viewport = {
  width: 'device-width',
  initialScale: 1,
  maximumScale: 5,
  userScalable: true,
};

export const dynamic = 'force-dynamic';
export const revalidate = 0;

export default async function AdminLayout({ children }: { children: ReactNode }) {
  const session = await getServerSession();
  if (!session?.discordId) redirect('/');
  const { discordId } = session;
  const backoffice = isBackofficeDiscordId(discordId);
  const delegated = getSettlementOperableOwnerIds(discordId).length > 0;
  const activeOwner =
    !backoffice &&
    !delegated &&
    (await prisma.settlementAccount.count({
      where: { ownerDiscordId: discordId, active: true },
    })) > 0;
  if (!backoffice && !activeOwner && !delegated) redirect('/');
  const settlement =
    activeOwner ||
    delegated ||
    isSettlementFinance(discordId) ||
    (await hasSettlementAccount(discordId).catch(() => false));

  const theme = (await cookies()).get(ADMIN_THEME_COOKIE)?.value;
  return (
    <AdminFrame
      groups={adminMenu(discordId, settlement)}
      home={canViewAdminHome(discordId)}
      name={discordId === '525770714574225408' ? '鸭鸭' : session.username}
      initialTheme={theme === 'park' ? 'park' : 'rainbow'}
    >
      {children}
    </AdminFrame>
  );
}

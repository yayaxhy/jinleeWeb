import { headers } from 'next/headers';
import { redirect } from 'next/navigation';
import { FarmClient } from '@/components/farm/FarmClient';
import { getFarmDashboard } from '@/lib/farm';
import { resolveFarmSession } from '@/lib/farmDevSession';
import { getServerSession } from '@/lib/session';

export const metadata = {
  title: '点了么庄园',
  robots: {
    index: false,
    follow: false,
  },
};

export const dynamic = 'force-dynamic';
export const revalidate = 0;

export default async function FarmPage() {
  const baseSession = await getServerSession().catch(() => null);
  const session = await resolveFarmSession(baseSession, (await headers()).get('host'));
  if (!session?.discordId || !session.dlmId) {
    redirect('/accounts/discord/login?callbackUrl=%2Ffarm');
  }

  const dashboard = await getFarmDashboard(session.discordId, session.discordId, session.dlmId);

  return <FarmClient initialDashboard={dashboard} />;
}

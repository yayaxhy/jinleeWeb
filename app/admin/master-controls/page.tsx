import { redirect } from 'next/navigation';
import { PeiwanProfileDmSwitch } from '@/components/admin/PeiwanProfileDmSwitch';
import { isAdminDiscordId } from '@/lib/admin';
import { getMasterControls } from '@/lib/master-controls';
import { getServerSession } from '@/lib/session';

export const dynamic = 'force-dynamic';

export default async function MasterControlsPage() {
  const session = await getServerSession();
  if (!isAdminDiscordId(session?.discordId)) redirect('/');

  const { peiwanProfileDmEnabled } = await getMasterControls();
  return (
    <section className="max-w-3xl space-y-6 text-white">
      <h2 className="text-2xl font-semibold">总控</h2>
      <PeiwanProfileDmSwitch initialEnabled={peiwanProfileDmEnabled} />
    </section>
  );
}

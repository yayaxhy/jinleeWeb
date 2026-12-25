import { redirect } from 'next/navigation';
import { GuildBroadcastManager } from '@/components/admin/GuildBroadcastManager';
import { canManageGuildBroadcast } from '@/lib/admin';
import { broadcastLabels } from '@/lib/admin/guild-broadcast-labels';
import { getServerSession } from '@/lib/session';
import './broadcast.css';
import './editor.css';
import './message.css';

export const dynamic = 'force-dynamic';

export default async function GuildBroadcastPage() {
  const actorId = (await getServerSession())?.discordId;
  if (!actorId || !canManageGuildBroadcast(actorId)) redirect('/');
  return <GuildBroadcastManager key={actorId} actorId={actorId} labels={broadcastLabels} />;
}

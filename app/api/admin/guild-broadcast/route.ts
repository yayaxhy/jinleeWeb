import { handleGuildBroadcast } from '@/lib/guild-broadcast-admin';
import { postInternalBot } from '@/lib/internal-bot';
import { getServerSession } from '@/lib/session';

export const dynamic = 'force-dynamic';

export function POST(request: Request) {
  return handleGuildBroadcast(request, {
    session: getServerSession,
    publicUrl: process.env.SITE_ORIGIN ?? process.env.NEXT_PUBLIC_SITE_URL ?? process.env.NEXTAUTH_URL,
    dispatch: (command) => postInternalBot('/internal/guild-broadcast', command, {
      timeoutMs: command.action === 'preview' ? 45_000 : 15_000,
    }),
  });
}

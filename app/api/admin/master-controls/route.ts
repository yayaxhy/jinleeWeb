import { isAdminDiscordId } from '@/lib/admin';
import { isSameOriginKnowledgeWrite } from '@/lib/knowledge-validation';
import { getMasterControls, setPeiwanProfileDmEnabled } from '@/lib/master-controls';
import { getServerSession } from '@/lib/session';

export const dynamic = 'force-dynamic';

function json(value: unknown, status = 200) {
  return Response.json(value, { status, headers: { 'Cache-Control': 'private, no-store' } });
}

async function handle(request: Request) {
  const session = await getServerSession();
  if (!session?.discordId || !isAdminDiscordId(session.discordId)) return json({ error: 'forbidden' }, 403);

  try {
    if (request.method === 'GET') return json(await getMasterControls());
    const publicUrl = process.env.NEXT_PUBLIC_SITE_URL ?? process.env.NEXTAUTH_URL;
    if (!isSameOriginKnowledgeWrite(request, publicUrl)) return json({ error: 'invalid_origin' }, 403);
    if (request.headers.get('content-type')?.split(';')[0].trim().toLowerCase() !== 'application/json') {
      return json({ error: 'invalid_content_type' }, 415);
    }
    const body = await request.json().catch(() => null);
    if (typeof body?.peiwanProfileDmEnabled !== 'boolean' || Object.keys(body).length !== 1) {
      return json({ error: 'invalid_settings' }, 400);
    }
    return json(await setPeiwanProfileDmEnabled(body.peiwanProfileDmEnabled, session.discordId));
  } catch (error) {
    console.error('[master-controls] settings request failed', error);
    return json({ error: 'settings_unavailable' }, 503);
  }
}

export const GET = handle;
export const PATCH = handle;

import { canManageGuildBroadcast } from './admin';
import { BROADCAST_LIMIT, type BroadcastCommand } from './guild-broadcast';
import { InternalBotError } from './internal-bot';
import { readKnowledgeAdminJson } from './knowledge-access-admin';
import { isDiscordUserId, KnowledgeAccessError } from './knowledge-access-contract';
import { isSameOriginKnowledgeWrite } from './knowledge-validation';

type Dependencies = {
  session: () => Promise<{ discordId?: string | null } | null>;
  dispatch: (command: BroadcastCommand & { actorId: string }) => Promise<unknown>;
  publicUrl?: string;
};

function parseCommand(body: unknown): BroadcastCommand | null {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return null;
  const { action, roleId, roleName, content, id } = body as Record<string, unknown>;
  const size = Object.keys(body).length;
  if (action === 'catalog' && size === 1) return { action };
  if (action === 'preview' && size === 4 && isDiscordUserId(roleId)
    && typeof roleName === 'string' && roleName.length > 0 && roleName.length <= 200
    && typeof content === 'string' && content.trim() && content.length <= BROADCAST_LIMIT) {
    return { action, roleId, roleName, content };
  }
  // A confirmation can only reference a snapshot held by the bot.
  if ((action === 'send' || action === 'status') && size === 2 && typeof id === 'string'
    && /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(id)) {
    return { action, id };
  }
  return null;
}

const respond = (body: unknown, status = 200) => Response.json(body, {
  status, headers: { 'Cache-Control': 'private, no-store' },
});

export async function handleGuildBroadcast(request: Request, deps: Dependencies) {
  try {
    const actorId = (await deps.session())?.discordId;
    if (!actorId || !canManageGuildBroadcast(actorId)) return respond({ error: 'forbidden' }, 403);
    if (request.method !== 'POST') return respond({ error: 'method_not_allowed' }, 405);
    if (!isSameOriginKnowledgeWrite(request, deps.publicUrl)) return respond({ error: 'invalid_origin' }, 403);
    if (new URL(request.url).search) return respond({ error: 'invalid_request' }, 400);
    const command = parseCommand(await readKnowledgeAdminJson(request));
    if (!command) return respond({ error: 'invalid_request' }, 400);
    return respond(await deps.dispatch({ ...command, actorId }));
  } catch (error) {
    if (error instanceof KnowledgeAccessError) return respond({ error: 'invalid_request' }, error.status);
    if (error instanceof InternalBotError &&
      ['catalog_changed', 'preview_expired', 'job_not_found', 'busy', 'invalid_request'].includes(error.code)) {
      return respond({ error: error.code }, error.status);
    }
    return respond({ error: 'unavailable' }, 503);
  }
}

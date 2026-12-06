import { KnowledgeAccessError, KNOWLEDGE_ACCESS_MAX_BODY_BYTES, type KnowledgeAccessState } from './knowledge-access-contract';
import { isSameOriginKnowledgeWrite } from './knowledge-validation';

type Dependencies = {
  session: () => Promise<{ discordId?: string | null } | null>;
  isAdmin: (id: string) => boolean;
  load: () => Promise<KnowledgeAccessState>;
  save: (value: unknown, actorId: string) => Promise<KnowledgeAccessState>;
  publicUrl?: string;
};
const json = (value: unknown, status = 200) => Response.json(value, {
  status, headers: { 'Cache-Control': 'private, no-store' },
});

export async function readKnowledgeAdminJson(request: Request): Promise<unknown> {
  if (request.headers.get('content-type')?.split(';')[0].trim().toLowerCase() !== 'application/json') {
    throw new KnowledgeAccessError(415, 'invalid_content_type');
  }
  if (!request.body) throw new KnowledgeAccessError(400, 'invalid_json');
  const reader = request.body.getReader();
  const decoder = new TextDecoder('utf-8', { fatal: true });
  let text = ''; let bytes = 0;
  try {
    while (true) {
      const chunk = await reader.read();
      if (chunk.done) break;
      bytes += chunk.value.byteLength;
      if (bytes > KNOWLEDGE_ACCESS_MAX_BODY_BYTES) {
        await reader.cancel();
        throw new KnowledgeAccessError(413, 'payload_too_large');
      }
      text += decoder.decode(chunk.value, { stream: true });
    }
    return JSON.parse(text + decoder.decode()) as unknown;
  } catch (error) {
    if (error instanceof KnowledgeAccessError) throw error;
    throw new KnowledgeAccessError(400, 'invalid_json');
  } finally { reader.releaseLock(); }
}

export async function handleKnowledgeAccessAdmin(request: Request, deps: Dependencies): Promise<Response> {
  try {
    if (!['GET', 'POST'].includes(request.method)) return json({ ok: false, error: 'method_not_allowed' }, 405);
    const session = await deps.session();
    if (!session?.discordId || !deps.isAdmin(session.discordId)) return json({ ok: false, error: 'forbidden' }, 403);
    if ([...new URL(request.url).searchParams.keys()].length) throw new KnowledgeAccessError(400, 'invalid_query');
    if (request.method === 'GET') return json({ ok: true, ...await deps.load() });
    if (!isSameOriginKnowledgeWrite(request, deps.publicUrl)) return json({ ok: false, error: 'invalid_origin' }, 403);
    return json({ ok: true, ...await deps.save(await readKnowledgeAdminJson(request), session.discordId) });
  } catch (error) {
    if (error instanceof KnowledgeAccessError) {
      return json({ ok: false, error: error.code, ...(error.field ? { field: error.field } : {}) }, error.status);
    }
    console.error('[knowledge-access] management request failed');
    return json({ ok: false, error: 'knowledge_access_unavailable' }, 503);
  }
}

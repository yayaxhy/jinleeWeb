import { KnowledgeAccessError } from './knowledge-access-contract';
import { readKnowledgeAdminJson } from './knowledge-access-admin';
import { ArticleError, articleId } from './knowledge-article-contract';
import { isSameOriginKnowledgeWrite } from './knowledge-validation';
import { parseSourceCommand, type createSourceService } from './knowledge-source-service';

export async function handleKnowledgeSources(
  request: Request,
  deps: {
    session: () => Promise<{ discordId?: string | null } | null>;
    isAdmin: (id: string) => boolean;
    service: () => ReturnType<typeof createSourceService>;
    publicUrl?: string;
  },
) {
  const json = (value: unknown, status = 200) =>
    Response.json(value, { status, headers: { 'Cache-Control': 'private, no-store' } });
  try {
    const session = await deps.session();
    if (!session?.discordId || !deps.isAdmin(session.discordId)) return json({ error: 'forbidden' }, 403);
    const params = new URL(request.url).searchParams;
    if (request.method === 'GET') {
      if (!params.size) return json(await deps.service().overview());
      if (params.size === 1 && params.has('after'))
        return json(await deps.service().overview(articleId(params.get('after'))));
      if (params.size === 1 && params.has('job'))
        return json(await deps.service().status(articleId(params.get('job'))));
      throw new ArticleError(400, 'invalid_query');
    }
    if (request.method !== 'POST') return json({ error: 'method_not_allowed' }, 405);
    if (params.size) throw new ArticleError(400, 'invalid_query');
    if (!isSameOriginKnowledgeWrite(request, deps.publicUrl)) return json({ error: 'invalid_origin' }, 403);
    const command = parseSourceCommand(await readKnowledgeAdminJson(request));
    return json(await deps.service().execute(command, session.discordId));
  } catch (error) {
    if (error instanceof ArticleError || error instanceof KnowledgeAccessError)
      return json({ error: error.code }, error.status);
    return json({ error: 'knowledge_unavailable' }, 503);
  }
}

import { ArticleError, articleId, parseArticleCommand } from './knowledge-article-contract';
import type { createArticleService } from './knowledge-article-service';
import { KnowledgeAccessError } from './knowledge-access-contract';
import { readKnowledgeAdminJson } from './knowledge-access-admin';
import { isSameOriginKnowledgeWrite } from './knowledge-validation';

export async function handleKnowledgeArticles(
  request: Request,
  deps: {
    session: () => Promise<{ discordId?: string | null } | null>;
    isAdmin: (id: string) => boolean;
    service: () => ReturnType<typeof createArticleService>;
    publicUrl?: string;
  },
) {
  const json = (body: unknown, status = 200) =>
    Response.json(body, { status, headers: { 'Cache-Control': 'private, no-store' } });
  try {
    const session = await deps.session();
    if (!session?.discordId || !deps.isAdmin(session.discordId)) return json({ error: 'forbidden' }, 403);
    const params = new URL(request.url).searchParams;
    if (request.method === 'GET') {
      if (params.size === 0) return json(await deps.service().list());
      if (params.size === 1 && params.has('after'))
        return json(await deps.service().list(articleId(params.get('after'))));
      if (params.size === 1 && params.has('id'))
        return json(await deps.service().get(articleId(params.get('id'))));
      throw new ArticleError(400, 'invalid_query');
    }
    if (request.method !== 'POST') return json({ error: 'method_not_allowed' }, 405);
    if (params.size) throw new ArticleError(400, 'invalid_query');
    if (!isSameOriginKnowledgeWrite(request, deps.publicUrl)) return json({ error: 'invalid_origin' }, 403);
    const command = parseArticleCommand(await readKnowledgeAdminJson(request));
    return json(await deps.service().execute(command, session.discordId));
  } catch (error) {
    if (error instanceof ArticleError || error instanceof KnowledgeAccessError)
      return json({ error: error.code }, error.status);
    return json({ error: 'article_unavailable' }, 503);
  }
}

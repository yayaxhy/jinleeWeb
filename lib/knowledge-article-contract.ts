export type ArticleStatus = 'DRAFT' | 'PUBLISHED' | 'ARCHIVED' | 'REMOVED';
export type ArticleSummary = {
  id: string;
  title: string;
  status: ArticleStatus;
  hasDraft: boolean;
};
export type ArticleText = { title: string; content: string };
export type ArticleDetail = ArticleSummary & {
  token: string;
  publishable: boolean;
  text: ArticleText;
  published: ArticleText | null;
  evidence: { hash: string; files: string[] } | null;
};
export type ArticlePage = { items: ArticleSummary[]; nextCursor: string | null };
export type ArticleCommand =
  | { action: 'create'; id: string; title: string; content: string }
  | { action: 'save'; id: string; token: string; title: string; content: string }
  | { action: 'publish' | 'withdraw'; id: string; token: string };

export const ARTICLE_TITLE_LIMIT = 240;
export const ARTICLE_CONTENT_LIMIT = 5000;
export class ArticleError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
  ) {
    super(code);
  }
}
export function articleId(value: unknown): string {
  if (typeof value !== 'string' || !/^[a-z0-9_-]{1,80}$/i.test(value))
    throw new ArticleError(400, 'invalid_id');
  return value;
}
export function parseArticleCommand(input: unknown): ArticleCommand {
  if (!input || typeof input !== 'object' || Array.isArray(input))
    throw new ArticleError(400, 'invalid_request');
  const data = input as Record<string, unknown>;
  const id = articleId(data.id);
  const action = data.action;
  if (action !== 'create' && action !== 'save' && action !== 'publish' && action !== 'withdraw')
    throw new ArticleError(400, 'invalid_action');
  const token = data.token;
  if (action !== 'create' && (typeof token !== 'string' || !/^[a-f0-9]{64}$/.test(token)))
    throw new ArticleError(400, 'invalid_token');
  if (action === 'publish' || action === 'withdraw') return { id, action, token: token as string };
  const title = typeof data.title === 'string' ? data.title.trim() : '';
  const content = typeof data.content === 'string' ? data.content.trim() : '';
  if (!title || title.length > ARTICLE_TITLE_LIMIT || !content || content.length > ARTICLE_CONTENT_LIMIT)
    throw new ArticleError(400, 'invalid_text');
  if (action === 'create') return { id, action, title, content };
  return { id, action, token: token as string, title, content };
}

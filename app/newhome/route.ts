import { renderHtmlDocument } from '@/lib/render-html-document';
import { pixelPage } from './_source/pixel-page';

export const dynamic = 'force-dynamic';
export const revalidate = 0;

export async function GET() {
  const html = renderHtmlDocument(pixelPage);

  return new Response(html, {
    headers: {
      'cache-control': 'no-store',
      'content-type': 'text/html; charset=utf-8',
      'x-robots-tag': 'noindex, nofollow',
    },
  });
}

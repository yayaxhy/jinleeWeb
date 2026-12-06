import { loadPodiumNames } from '@/lib/home-page-data';

const periods = { day: '日榜', week: '周榜', month: '月榜' } as const;

export async function GET(request: Request) {
  const key = new URL(request.url).searchParams.get('period');
  if (key !== 'day' && key !== 'week' && key !== 'month') return new Response(null, { status: 400 });
  try {
    return Response.json(await loadPodiumNames(periods[key]), {
      headers: { 'Cache-Control': 'public, max-age=30, s-maxage=60' },
    });
  } catch {
    return new Response(null, { status: 503, headers: { 'Cache-Control': 'no-store' } });
  }
}

import Link from 'next/link';
import { redirect } from 'next/navigation';
import { SiteText } from '@/components/SiteCopyProvider';
import { getCurrentDlmUser } from '@/lib/current-dlm-user';
import { loyaltyHistory, parseCursor } from '@/lib/loyalty-history';
import { prisma } from '@/lib/prisma';
import { LoyaltyRows } from '@/components/profile/LoyaltyRows';

export const dynamic = 'force-dynamic';

export default async function LoyaltyPage({searchParams}: {
  searchParams: Promise<{before?: string; after?: string}>;
}) {
  const current = await getCurrentDlmUser();
  if (!current) redirect('/');
  const params = await searchParams;
  const before = parseCursor(params.before);
  const page = await loyaltyHistory(prisma, current.dlmId, before, before ? undefined : parseCursor(params.after));
  const button = 'rounded-full border border-black/10 px-4 py-2 text-sm hover:border-[#c18400] hover:bg-amber-50';
  return (
    <main className="min-h-screen bg-[#f7f3ef] px-3 py-10 text-[#171717] sm:px-6 sm:py-16">
      <section className="mx-auto max-w-4xl space-y-6">
        <div className="flex items-center justify-between">
          <h1 className="text-2xl font-semibold tracking-wide">积分明细</h1>
          <Link href="/profile" className={button}><SiteText copyKey="site.app.profile.point.shop.page.425652af65a9" /></Link>
        </div>
        <div className="overflow-hidden rounded-3xl border border-black/5 bg-white">
          <table className="w-full table-fixed text-left text-xs sm:text-sm">
            <thead className="bg-[#faf7f0] text-[#645746]">
              <tr>{['时间','来源','积分变动','剩余积分'].map((name, i) =>
                <th key={name} scope="col" className={`px-2 py-4 font-medium sm:px-5 ${i > 1 ? 'text-right' : ''}`}>{name}</th>
              )}</tr>
            </thead>
            <LoyaltyRows key={params.before ?? params.after ?? 'initial'} rows={page.entries} />
          </table>
        </div>
        <nav className="flex justify-between">
          {page.previous && <Link className={button} href={`/profile/loyalty?after=${page.previous}`}>上一页</Link>}
          {page.next && <Link className={button+' ml-auto'} href={`/profile/loyalty?before=${page.next}`}>下一页</Link>}
        </nav>
      </section>
    </main>
  );
}

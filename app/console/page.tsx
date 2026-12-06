import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';
import { GuildConsole } from './GuildConsole';
import { getCurrentDlmUser } from '@/lib/current-dlm-user';
import { validDispatchDraft, type DispatchDraft } from '@/lib/dispatch-draft';

export const metadata = {
  title: '公会工作台｜点了么娱乐公会',
  description: '在一个网页内找陪玩、派单、接单、管理订单与查询账户。',
};

export const dynamic = 'force-dynamic';
export const revalidate = 0;

const consoleTabs = ['home', 'companions', 'dispatches', 'orders', 'messages', 'wallet'] as const;

async function readDraft(id: string): Promise<DispatchDraft | null> {
  const encoded = (await cookies()).get('guild_order_draft')?.value;
  if (!encoded) return null;
  try {
    const draft = JSON.parse(Buffer.from(encoded, 'base64url').toString());
    return draft?.id === id && validDispatchDraft(draft)
      ? { game: draft.game, requirement: draft.requirement } : null;
  } catch {
    return null;
  }
}

export default async function ConsolePage({ searchParams }: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const params = await searchParams;
  const tab = consoleTabs.find((value) => value === params.tab);
  const draftId = tab === 'dispatches' && typeof params.draft === 'string' && /^[a-f0-9-]{36}$/.test(params.draft)
    ? params.draft : null;
  const currentUser = await getCurrentDlmUser();
  if (!currentUser) {
    const query = new URLSearchParams();
    if (tab) query.set('tab', tab);
    if (draftId) query.set('draft', draftId);
    if (params.notifications === '1') query.set('notifications', '1');
    const destination = query.size ? '/console?' + query : '/console';
    redirect('/accounts/login?callbackUrl=' + encodeURIComponent(destination));
  }
  return <GuildConsole initialTab={tab ?? 'home'} draft={draftId ? await readDraft(draftId) : null} />;
}

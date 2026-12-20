import Image from 'next/image';
import Link from 'next/link';
import { redirect } from 'next/navigation';
import {
  ChatBubbleLeftRightIcon,
  ChevronRightIcon,
  ShieldCheckIcon,
  WalletIcon,
} from '@heroicons/react/24/outline';
import { canViewAdminHome, canViewRevenue, canViewTransactions } from '@/lib/admin';
import { getAdminDashboard } from '@/lib/admin/dashboard';
import { getSettlementOperableOwnerIds, isSettlementFinance } from '@/lib/settlement-reconciliation';
import { getServerSession } from '@/lib/session';
import { DashboardMetrics } from './_components/DashboardMetrics';
import { QuickLinks } from './_components/QuickLinks';
import { RunningOrders } from './_components/RunningOrders';

export default async function AdminHomePage() {
  const session = await getServerSession();
  if (!session?.discordId) redirect('/');
  const id = session.discordId;
  if (!canViewAdminHome(id)) {
    const [owner] = getSettlementOperableOwnerIds(id);
    redirect(owner ? `/admin/cash-reconciliation?owner=${encodeURIComponent(owner)}` : '/');
  }
  const now = new Date();
  const data = await getAdminDashboard(id, now);
  const { support, reconciliation, moderation } = data.todos;
  const finance = isSettlementFinance(id);
  const tasks = [
    { label: '公会客服', href: '/admin/support', count: support, Icon: ChatBubbleLeftRightIcon },
    ...(finance || reconciliation !== null
      ? [
          {
            label: '人工充值与账户对账',
            href: '/admin/cash-reconciliation?tab=' + (finance ? 'recharges' : 'confirmations'),
            count: reconciliation,
            Icon: WalletIcon,
          },
        ]
      : []),
    ...(canViewTransactions(id)
      ? [{ label: '小程序聊天审核', href: '/admin/mini-moderation', count: moderation, Icon: ShieldCheckIcon }]
      : []),
  ];
  return (
    <div className="admin-dashboard">
      <DashboardMetrics data={data} showRevenue={canViewRevenue(id)} />
      <QuickLinks userId={id} />
      <RunningOrders running={data.running} asOf={now.getTime()} />
      <section
        className="todo panel"
        id="admin-todos"
        data-pending={tasks.some(({ count }) => count !== null && count > 0)}
      >
        <h2>
          待处理事项
          <span className="drawing">
            <svg viewBox="0 0 180 90" className="doodle" aria-hidden="true">
              <path
                d="M10 28Q11 37 18 39Q11 41 10 50Q8 41 2 39Q8 37 10 28Z"
                fill="#ffd364"
                stroke="#765236"
                strokeWidth="1.8"
              />
              <path
                d="M17 15L13 9M24 13L23 4"
                fill="none"
                stroke="#ed8aa0"
                strokeWidth="2.5"
                strokeLinecap="round"
              />
            </svg>
            <Image width={320} height={180} loading="eager" src="/brand/admin/raccoon.svg" unoptimized alt="" />
          </span>
        </h2>
        {tasks.map(({ label, href, count, Icon }) => (
          <Link key={href} href={href} prefetch={false}>
            <i>
              <Icon />
            </i>
            {label}
            <em>{count ?? '—'}</em>
            <ChevronRightIcon />
          </Link>
        ))}
      </section>
    </div>
  );
}

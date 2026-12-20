import Link from 'next/link';
import { redirect } from 'next/navigation';
import { AdminPeiwanActions } from '@/components/admin/AdminPeiwanActions';
import { DeletePeiwanCard } from '@/components/admin/DeletePeiwanCard';
import { SyncDlmPeiwanCardsCard } from '@/components/admin/SyncDlmPeiwanCardsCard';
import { SyncAllPeiwanTagsCard } from '@/components/admin/SyncAllPeiwanTagsCard';
import { getServerSession } from '@/lib/session';
import { canEditPeiwanInfo, canViewAdminHome, isAdminDiscordId } from '@/lib/admin';

export default async function PeiwanToolsPage() {
  const session = await getServerSession();
  if (!session?.discordId || !canViewAdminHome(session.discordId) || !canEditPeiwanInfo(session.discordId))
    redirect('/');
  const admin = isAdminDiscordId(session.discordId);
  return (
    <div className="space-y-6">
      <h2 className="text-2xl font-semibold">陪玩管理</h2>
      <AdminPeiwanActions editAnchor="edit" />
      {admin && (
        <>
          <div className="grid gap-5 xl:grid-cols-3">
            <div id="tags">
              <SyncAllPeiwanTagsCard />
            </div>
            <div id="cards">
              <SyncDlmPeiwanCardsCard />
            </div>
            <div id="delete">
              <DeletePeiwanCard />
            </div>
          </div>
          <p className="text-xs text-white/60">
            如需更多菜单，可手动访问 <code className="bg-white/10 px-1">/admin/peiwan/new</code> 或{' '}
            <code className="bg-white/10 px-1">/admin/peiwan/&lt;DiscordID&gt;</code>。
          </p>
        </>
      )}
      <div className="space-y-4 rounded-3xl border border-white/10 bg-white/5 p-6">
        <div className="space-y-1">
          <h3 className="text-xl font-semibold">管理陪玩名片</h3>
          <p className="text-sm text-white/70">上传或更新陪玩名片与推荐位名片，文件会直接写入 public 目录。</p>
        </div>
        <div className="grid gap-4 md:grid-cols-2">
          <div className="rounded-2xl border border-white/10 bg-white/5 p-4 space-y-3">
            <div>
              <p className="text-lg font-semibold">陪玩列表名片</p>
              <p className="text-sm text-white/60">批量上传陪玩列表名片，遇到同名文件会覆盖。</p>
            </div>
            <Link
              href="/admin/cards/list"
              className="inline-flex w-full items-center justify-center rounded-full bg-white/15 px-4 py-2 text-sm text-white hover:bg-white/25"
            >
              前往上传
            </Link>
          </div>

          <div className="rounded-2xl border border-white/10 bg-white/5 p-4 space-y-3">
            <div>
              <p className="text-lg font-semibold">陪玩推荐名片</p>
              <p className="text-sm text-white/60">上传前会清空推荐位文件夹，最多 8 张。</p>
            </div>
            <Link
              href="/admin/cards/recommend"
              className="inline-flex w-full items-center justify-center rounded-full bg-[#5c43a3] px-4 py-2 text-sm text-white hover:bg-[#4a3388]"
            >
              前往上传
            </Link>
          </div>
        </div>
      </div>
    </div>
  );
}

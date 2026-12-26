import {
  canEditPeiwanInfo,
  canManageBossProfiles,
  canManageGifts,
  canManageGuildBroadcast,
  canManageGuildOperations,
  canManageOrderChannelBindings,
  canManagePeiwanCards,
  canManagePointShop,
  canViewAdminHome,
  canViewKefuTransactions,
  canViewKefuWorkspace,
  canViewOrderRequests,
  canViewReferrals,
  canViewRefundableGifts,
  canViewRevenue,
  canViewStripePricing,
  canViewTraffic,
  canViewTransactions,
  isAdminDiscordId,
} from '@/lib/admin';
import { broadcastLabels } from './guild-broadcast-labels';

export type MenuEntry = { label: string; href: string; description?: string };
export type MenuGroup = {
  key: 'orders' | 'finance' | 'peiwan' | 'operations' | 'settings';
  label: string;
  entries: MenuEntry[];
};

export function adminMenu(id: string, settlement: boolean): MenuGroup[] {
  const admin = isAdminDiscordId(id);
  const home = canViewAdminHome(id);
  const groups: MenuGroup[] = [];
  function group(key: MenuGroup['key'], label: string, entries: (MenuEntry | false)[]) {
    const visible = entries.filter((entry): entry is MenuEntry => !!entry);
    if (visible.length) groups.push({ key, label, entries: visible });
  }

  group('orders', '订单与客服', [
    canViewOrderRequests(id) && {
      label: '正在进行的订单',
      href: '/admin/running-orders',
      description: '查看 RUNNING 状态订单',
    },
    canViewOrderRequests(id) && {
      label: '抢单记录',
      href: '/admin/order-requests',
      description: admin ? '查看派单内容与陪玩抢单名单' : '查询派单内容与陪玩抢单名单',
    },
    canViewKefuWorkspace(id) && {
      label: '公会客服',
      href: '/admin/support',
      description: '查看并回复老板从工作台发起的客服会话',
    },
    canViewTransactions(id) && {
      label: '小程序聊天审核',
      href: '/admin/mini-moderation',
      description: '查看完整原文、自动拦截与管理员预警',
    },
    canViewRefundableGifts(id) && {
      label: admin ? '可撤回订单' : '可退回订单',
      href: '/admin/refundable-orders',
      description: admin ? '查看已结单记录' : '查看 Order Audit 记录',
    },
    canViewRefundableGifts(id) && {
      label: '可退回打赏',
      href: '/admin/refundable-gifts',
      description: admin ? '查看 Gift Audit 记录（已隐藏内部字段）' : '查看 Gift Audit 记录',
    },
  ]);
  group('finance', '财务与对账', [
    canViewKefuTransactions(id) && {
      label: '查询流水',
      href: '/admin/transactions',
      description: admin ? '默认展示全部流水，可选条件筛选' : '查看个人/时间范围内的流水记录',
    },
    canManagePointShop(id) && { label: '积分流水', href: '/admin/point-ledger' },
    canViewRevenue(id) && {
      label: '查看收益',
      href: '/admin/revenue',
      description: '积木游戏、充值、抽奖的当月汇总',
    },
    settlement && {
      label: '人工充值与账户对账',
      href: '/admin/cash-reconciliation',
      description: '上传收款截图、分配账号、负责人确认、外汇归还与提现发放',
    },
    admin && {
      label: '微信老板充值',
      href: '/admin/wechat-bosses',
      description: '分配 DLM ID、人工微信入账、代打赏与代点单（全程审计）',
    },
    canViewStripePricing(id) && {
      label: 'Stripe 定价',
      href: '/admin/stripe-pricing',
      description: '按最新参考汇率计算价格',
    },
  ]);
  group('peiwan', '陪玩管理', [
    canEditPeiwanInfo(id) && { label: '新增陪玩', href: '/admin/peiwan/new' },
    home && canEditPeiwanInfo(id) && { label: '修改陪玩信息', href: '/admin/peiwan#edit' },
    canManagePeiwanCards(id) && {
      label: '陪玩列表名片',
      href: '/admin/cards/list',
      description: '批量上传陪玩列表名片，遇到同名文件会覆盖。',
    },
    canManagePeiwanCards(id) && {
      label: '陪玩推荐名片',
      href: '/admin/cards/recommend',
      description: '上传前会清空推荐位文件夹，最多 8 张。',
    },
    admin && { label: '自动同步 DLM 名片', href: '/admin/peiwan#cards' },
    admin && { label: '同步所有陪玩tag', href: '/admin/peiwan#tags' },
    admin && { label: '删除陪玩', href: '/admin/peiwan#delete' },
  ]);
  group('operations', '老板与运营', [
    canManageBossProfiles(id) && {
      label: '老板画像',
      href: '/admin/boss-profiles',
      description: '生成老板消费画像并查看全部画像记录',
    },
    canManageOrderChannelBindings(id) && {
      label: '老板专属派单区',
      href: '/admin/order-channel-bindings',
      description: '绑定频道ID与老板Discord ID',
    },
    canViewReferrals(id) && {
      label: '邀请人管理',
      href: '/admin/referrals',
      description: admin ? '插入 / 查询 / 修改 / 删除 Referral 记录' : '查询/维护邀请关系',
    },
    canManageGifts(id) && {
      label: '礼物管理',
      href: '/admin/gifts',
      description: '新增礼物、分类、上下架与图片更新',
    },
    canManagePointShop(id) && { label: '积分运营', href: '/admin/loyalty' },
    canViewTraffic(id) && {
      label: '网站浏览量',
      href: '/admin/traffic',
      description: '查看公开页面/全部页面的 PV 与 UV',
    },
    canManageGuildOperations(id) && { label: '完整账号合并', href: '/admin/asset-transfer' },
    canManageGuildBroadcast(id) && {
      label: broadcastLabels.title,
      href: '/admin/guild-broadcast',
    },
  ]);
  group('settings', '系统设置', [
    admin && { label: '总控', href: '/admin/master-controls' },
    canManageGuildOperations(id) && { label: '机器人百科', href: '/admin/knowledge' },
    canManageGuildOperations(id) && { label: '文案管理', href: '/admin/copy' },
  ]);
  return groups;
}

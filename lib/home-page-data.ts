import { getSiteCopy } from "@/lib/site-copy-server";
import fs from 'fs/promises';
import { Prisma } from '@prisma/client';
import path from 'path';

import {
  QUOTATION_CODE_TO_FIELD,
  QUOTATION_CODE_LABEL,
  type PeiwanGameCodeValue,
  type PeiwanGameTierValue,
  type QuotationCodeValue,
} from '@/constants/peiwan';
import { formatPeiwanGameProfile, sortPeiwanGameProfiles } from '@/lib/peiwan/gameProfiles';
import { formatAmountDown2 } from '@/lib/numberFormat';
import { NEW_ENTITY_OPERATIONS_STARTED_AT, newEntityOnlyTime } from '@/lib/operating-entity-cutover';
import { prisma } from '@/lib/prisma';
import { transactionDeltaSelection } from '@/lib/wallet-ledger';
import {
  activityTypes,
  incomeContribution,
  LEADERBOARD_INCOME_POLICY,
  NET_LEADERBOARD_SPEND_POLICY,
  spendContribution,
} from '@/lib/transaction-activity';
import { getHighestVipLevelByTotalSpent } from '@/lib/vip-levels';

export type PeriodKey = '日榜' | '周榜' | '月榜';

export type RankingItem = {
  name: string;
  tag: string;
  tone: string;
  avatarUrl: string | null;
  anonymous?: boolean;
  vipLevel?: number;
};

export type RankingData = Record<PeriodKey, RankingItem[]>;

export type RecommendedCompanion = {
  id: number;
  name: string;
  game: string;
  price: string;
  image: string | null;
  highlight: string;
  description: string;
  tags: string[];
  tone: string;
  missing: string[];
};

export type RecentDispatchItem = {
  id: string;
  title: string;
  detail: string;
  timeLabel: string;
  statusLabel: string;
};

export type DataAuditItem = {
  label: string;
  value: string;
  status: 'ok' | 'warn';
};

export type HomePageData = {
  companionRankings: RankingData;
  bossRankings: RankingData;
  recommendedCompanions: RecommendedCompanion[];
  recentDispatches: RecentDispatchItem[];
  audit: DataAuditItem[];
  issues: string[];
};

const periodKeys: PeriodKey[] = ['日榜', '周榜', '月榜'];

const companionTones = [
  'from-[#ff6542] to-[#ff3d7f]',
  'from-[#6c63ff] to-[#38bdf8]',
  'from-[#facc15] to-[#fb7185]',
  'from-[#10b981] to-[#14b8a6]',
];

const bossTones = [
  'from-[#111827] to-[#6d28d9]',
  'from-[#b45309] to-[#ef4444]',
  'from-[#0f766e] to-[#22c55e]',
  'from-[#7f1d1d] to-[#be123c]',
];

const recommendationTones = [
  'from-[#ff6542] via-[#b83d2d] to-[#140807]',
  'from-[#2f7dff] via-[#2252b7] to-[#061126]',
  'from-[#e5a647] via-[#b45f64] to-[#130a0b]',
  'from-[#16a085] via-[#08785e] to-[#031512]',
  'from-[#8b5cf6] via-[#6d28d9] to-[#120821]',
];

const emptyRanking = (): RankingData => ({
  日榜: [],
  周榜: [],
  月榜: [],
});

const LEADERBOARD_TIME_ZONE = 'Europe/Rome';
const HOME_RANK_LIMIT = 10;
const EXCLUDED_USER_IDS = new Set(['1421651539247894549', '525770714574225408']);
const ANON_SPEND_USER_IDS = new Set(['525770714574225408']);
const parseTimeZoneOffsetMs = (raw: string) => {
  if (raw === 'GMT' || raw === 'UTC') return 0;

  const match = raw.match(/^GMT([+-])(\d{1,2})(?::?(\d{2}))?$/);
  if (!match) throw new Error(`Unsupported timezone offset: ${raw}`);

  const sign = match[1] === '-' ? -1 : 1;
  const hours = Number(match[2]);
  const minutes = Number(match[3] ?? 0);
  return sign * ((hours * 60 + minutes) * 60 * 1000);
};

const getTimeZoneOffsetMs = (date: Date) => {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: LEADERBOARD_TIME_ZONE,
    timeZoneName: 'shortOffset',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  }).formatToParts(date);
  const raw = parts.find((part) => part.type === 'timeZoneName')?.value ?? 'GMT';
  return parseTimeZoneOffsetMs(raw);
};

const formatZonedDateParts = (date: Date) => {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: LEADERBOARD_TIME_ZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  })
    .formatToParts(date)
    .reduce<Record<string, string>>((acc, part) => {
      if (part.type !== 'literal') acc[part.type] = part.value;
      return acc;
    }, {});

  return {
    year: Number(parts.year),
    month: Number(parts.month),
    day: Number(parts.day),
  };
};

const zonedDateFromParts = (
  year: number,
  month: number,
  day: number,
  hour = 0,
  minute = 0,
  second = 0,
  millisecond = 0,
) => {
  let instant = new Date(Date.UTC(year, month - 1, day, hour, minute, second, millisecond));
  for (let i = 0; i < 3; i += 1) {
    const offsetMs = getTimeZoneOffsetMs(instant);
    const next = new Date(Date.UTC(year, month - 1, day, hour, minute, second, millisecond) - offsetMs);
    if (next.getTime() === instant.getTime()) return next;
    instant = next;
  }
  return instant;
};

const addDaysUtc = (date: Date, days: number) => {
  const next = new Date(date.getTime());
  next.setUTCDate(next.getUTCDate() + days);
  return next;
};

const zonedDateStart = (date: Date) => {
  const { year, month, day } = formatZonedDateParts(date);
  return zonedDateFromParts(year, month, day);
};

const zonedWeekStart = (date: Date) => {
  const { year, month, day } = formatZonedDateParts(date);
  const dayOfWeek = new Date(Date.UTC(year, month - 1, day)).getUTCDay();
  const daysSinceMonday = (dayOfWeek + 6) % 7;
  return addDaysUtc(zonedDateFromParts(year, month, day), -daysSinceMonday);
};

const zonedMonthStart = (date: Date) => {
  const { year, month } = formatZonedDateParts(date);
  return zonedDateFromParts(year, month, 1);
};

const getLeaderboardRange = (period: PeriodKey, now = new Date()) => {
  if (period === '日榜') {
    const todayStart = zonedDateStart(now);
    const start = addDaysUtc(todayStart, -1);
    return { start, end: todayStart };
  }

  if (period === '周榜') {
    const thisWeekStart = zonedWeekStart(now);
    const start = addDaysUtc(thisWeekStart, -7);
    return { start, end: thisWeekStart };
  }

  const thisMonthStart = zonedMonthStart(now);
  const { year, month } = formatZonedDateParts(thisMonthStart);
  const lastMonthYear = month === 1 ? year - 1 : year;
  const lastMonth = month === 1 ? 12 : month - 1;
  const start = zonedDateFromParts(lastMonthYear, lastMonth, 1);
  return { start, end: thisMonthStart };
};

const formatPrice = (value: unknown) => {
  const formatted = formatAmountDown2(value);
  return formatted === '—' ? '价格待定' : `${formatted} 币/H 起`;
};

type PeiwanPriceField = (typeof QUOTATION_CODE_TO_FIELD)[QuotationCodeValue];
type PeiwanPriceRow = {
  defaultQuotationCode: QuotationCodeValue;
} & Partial<Record<PeiwanPriceField, unknown>>;

const getPeiwanPrice = (row: PeiwanPriceRow) => {
  const field = QUOTATION_CODE_TO_FIELD[row.defaultQuotationCode];
  return formatPrice(row[field]);
};

const getPeiwanName = (row: {
  PEIWANID: number;
  serverDisplayName?: string | null;
  discordUserId: string;
  member?: { serverDisplayName?: string | null } | null;
}) => row.member?.serverDisplayName ?? row.serverDisplayName ?? `陪玩 #${row.PEIWANID}`;

const getPeiwanGameLabels = (row: {
  type?: string | null;
  gameProfiles?: Array<{
    gameCode: PeiwanGameCodeValue;
    tier: PeiwanGameTierValue;
    sourceRoleId?: string | null;
  }>;
}) => {
  const labels = sortPeiwanGameProfiles(row.gameProfiles ?? [])
    .map((profile) => formatPeiwanGameProfile(profile))
    .slice(0, 3);
  return labels.length > 0 ? labels : [row.type ?? '陪玩'];
};

type AvatarSource = {
  discordAvatarUrl?: string | null;
  wechatAvatarUrl?: string | null;
};

const getMemberAvatarUrl = (member?: { avatarUrl?: string | null; dlmUser?: AvatarSource | null } | null) =>
  member?.avatarUrl ?? member?.dlmUser?.discordAvatarUrl ?? member?.dlmUser?.wechatAvatarUrl ?? null;

const addToAmountMap = (map: Map<string, Prisma.Decimal>, discordId: string | null, delta: Prisma.Decimal) => {
  if (!discordId || discordId.startsWith('detached:') || EXCLUDED_USER_IDS.has(discordId) || delta.isZero()) return;
  map.set(discordId, (map.get(discordId) ?? new Prisma.Decimal(0)).add(delta));
};

const toNumberMap = (map: Map<string, Prisma.Decimal>) =>
  new Map([...map].map(([id, amount]) => [id, amount.toNumber()]));

// Historical Discord IDs can be recycled. Only a current DLM link can put
// a receipt onto the Discord leaderboard.
const rankingOwner = (row: { dlmUser: { discordUserId: string | null } | null }) =>
  row.dlmUser?.discordUserId ?? null;

async function loadActualSpend(start: Date, end: Date) {
  const rows = await prisma.individualTransaction.findMany({
    where: {
      timeCreatedAt: { ...newEntityOnlyTime(start), lt: end },
      typeOfTransaction: { in: activityTypes(NET_LEADERBOARD_SPEND_POLICY) },
    },
    select: {
      dlmUser: { select: { discordUserId: true } },
      balanceBefore: true, balanceAfter: true, typeOfTransaction: true, ...transactionDeltaSelection(),
    },
  });

  const spendMap = new Map<string, Prisma.Decimal>();
  rows.forEach((row) => {
    addToAmountMap(spendMap, rankingOwner(row), spendContribution(row, NET_LEADERBOARD_SPEND_POLICY));
  });
  return toNumberMap(spendMap);
}

async function loadActualIncome(start: Date, end: Date) {
  const rows = await prisma.individualTransaction.findMany({
    where: {
      timeCreatedAt: { ...newEntityOnlyTime(start), lt: end },
      typeOfTransaction: { in: activityTypes(LEADERBOARD_INCOME_POLICY) },
    },
    select: {
      dlmUser: { select: { discordUserId: true } },
      balanceBefore: true, balanceAfter: true, typeOfTransaction: true, ...transactionDeltaSelection(),
    },
  });

  const incomeMap = new Map<string, Prisma.Decimal>();
  rows.forEach((row) => {
    addToAmountMap(incomeMap, rankingOwner(row), incomeContribution(row, LEADERBOARD_INCOME_POLICY));
  });
  return toNumberMap(incomeMap);
}

const topRankingAmounts = (amountMap: Map<string, number>) =>
  [...amountMap.entries()]
    .filter(([, amount]) => amount > 0)
    .sort((a, b) => b[1] - a[1])
    .slice(0, HOME_RANK_LIMIT);

type ManualWechatBossSpend = {
  dlmId: string;
  displayName: string;
  periodSpent: number;
  totalSpent: string;
};

async function loadManualWechatBossSpend(start: Date, end: Date): Promise<ManualWechatBossSpend[]> {
  const rows = await prisma.individualTransaction.findMany({
    where: {
      discordId: null,
      dlmId: { not: null },
      timeCreatedAt: { ...newEntityOnlyTime(start), lt: end },
      typeOfTransaction: { in: activityTypes(NET_LEADERBOARD_SPEND_POLICY) },
    },
    select: { dlmId: true, balanceBefore: true, balanceAfter: true, typeOfTransaction: true, ...transactionDeltaSelection() },
  });

  const spentByDlmId = new Map<string, Prisma.Decimal>();
  rows.forEach((row) => {
    if (!row.dlmId) return;
    const delta = spendContribution(row, NET_LEADERBOARD_SPEND_POLICY);
    if (delta.isZero()) return;
    spentByDlmId.set(row.dlmId, (spentByDlmId.get(row.dlmId) ?? new Prisma.Decimal(0)).add(delta));
  });

  const dlmIds = [...spentByDlmId.keys()];
  if (!dlmIds.length) return [];
  const bosses = await prisma.manualWechatBoss.findMany({
    where: { dlmId: { in: dlmIds } },
    select: {
      dlmId: true,
      displayName: true,
      wechatContact: true,
      dlmUser: { select: { discordUserId: true, totalSpent: true } },
    },
  });

  return bosses.flatMap((boss) => {
    // A linked account is already represented by its Discord ledger.
    if (boss.dlmUser.discordUserId) return [];
    const periodSpent = spentByDlmId.get(boss.dlmId)?.toNumber() ?? 0;
    if (periodSpent <= 0) return [];
    return [{
      dlmId: boss.dlmId,
      displayName: boss.displayName?.trim() || boss.wechatContact,
      periodSpent,
      totalSpent: boss.dlmUser.totalSpent.toString(),
    }];
  });
}

async function readRecommendationImages(issues: string[]) {
  const dir = path.join(process.cwd(), 'public', 'peiwanRecommend');

  try {
    const files = await fs.readdir(dir);
    const images = files
      .map((name) => {
        const match = name.match(/^(\d+)\.(png|jpg|jpeg|gif)$/i);
        if (!match) return null;
        const id = Number(match[1]);
        if (!Number.isInteger(id)) return null;
        return { id, src: `/peiwanRecommend/${name}` };
      })
      .filter((item): item is { id: number; src: string } => Boolean(item))
      .sort((a, b) => a.id - b.id);

    if (images.length === 0) {
      issues.push('推荐陪玩：public/peiwanRecommend 目录里没有可用图片。');
    }

    return images;
  } catch {
    issues.push('推荐陪玩：无法读取 public/peiwanRecommend 目录。');
    return [];
  }
}

async function loadRecommendedCompanions(issues: string[]) {
  const copy = await getSiteCopy();
  const images = await readRecommendationImages(issues);
  const imageIds = images.map((item) => item.id);

  const rows = imageIds.length
    ? await prisma.pEIWAN.findMany({
        where: { PEIWANID: { in: imageIds } },
        include: {
          member: { select: { serverDisplayName: true } },
          gameProfiles: {
            select: { gameCode: true, tier: true, sourceRoleId: true },
            orderBy: { gameCode: 'asc' },
          },
        },
      })
    : [];

  const rowById = new Map(rows.map((row) => [row.PEIWANID, row]));
  const recommended = images.map((image, index): RecommendedCompanion => {
    const row = rowById.get(image.id);

    if (!row) {
      issues.push(`推荐陪玩：图片 ${image.id} 有文件，但 PEIWAN 表没有对应资料。`);
      return {
        id: image.id,
        name: `陪玩 #${image.id}`,
        game: '未配置游戏',
        price: '资料缺失',
        image: image.src,
        highlight: copy("site.lib.home.page.data.5180911d31fb"),
        description: copy("site.lib.home.page.data.a1772e75c146"),
        tags: ['缺少陪玩资料'],
        tone: recommendationTones[index % recommendationTones.length],
        missing: ['PEIWAN 资料'],
      };
    }

    const missing: string[] = [];
    const labels = getPeiwanGameLabels(row);
    const name = getPeiwanName(row);
    const price = getPeiwanPrice(row as PeiwanPriceRow);

    if (!row.serverDisplayName && !row.member?.serverDisplayName) missing.push('展示名');
    if (labels.length === 0 || labels[0] === row.type) missing.push('游戏标签');
    if (price === '价格待定') missing.push('价格');

    return {
      id: row.PEIWANID,
      name,
      game: labels[0] ?? row.type,
      price,
      image: image.src,
      highlight: `${row.level} · ${row.status === 'free' ? '当前空闲' : '当前忙碌'}`,
      description: copy("site.lib.home.page.data.ebc62c0c8c4b", {value1: String(name), value2: String(labels.join('、'))}),
      tags: [row.sex, row.type, ...labels].slice(0, 4),
      tone: recommendationTones[index % recommendationTones.length],
      missing,
    };
  });

  if (recommended.length < 4) {
    issues.push(`推荐陪玩：首页推荐位建议至少 4 位，目前只有 ${recommended.length} 位。`);
  }

  return recommended;
}

async function buildCompanionRanking(period: PeriodKey, issues: string[]) {
  const { start, end } = getLeaderboardRange(period);
  const incomeMap = await loadActualIncome(start, end);
  const top = topRankingAmounts(incomeMap);

  if (top.length === 0) {
    issues.push(`陪玩${period}：Discord 榜单周期内暂无收入流水。`);
    return [];
  }

  const members = await prisma.member.findMany({
    where: { discordUserId: { in: top.map(([discordUserId]) => discordUserId) } },
    select: {
      discordUserId: true,
      serverDisplayName: true,
      avatarUrl: true,
      dlmUser: { select: { discordDisplayName: true, discordAvatarUrl: true, wechatAvatarUrl: true } },
      peiwan: {
        select: {
          PEIWANID: true,
          discordUserId: true,
          serverDisplayName: true,
          type: true,
          gameProfiles: {
            select: { gameCode: true, tier: true, sourceRoleId: true },
            orderBy: { gameCode: 'asc' },
          },
        },
      },
    },
  });
  const memberMap = new Map(members.map((member) => [member.discordUserId, member]));

  return top.map(([discordUserId], index): RankingItem => {
    const member = memberMap.get(discordUserId);
    const peiwan = member?.peiwan;
    const labels = peiwan ? getPeiwanGameLabels(peiwan) : [];
    const name = peiwan
      ? getPeiwanName({ ...peiwan, member: { serverDisplayName: member.serverDisplayName } })
      : (member?.serverDisplayName ?? member?.dlmUser?.discordDisplayName ?? discordUserId);

    return {
      name,
      tag: labels[0] ?? '点了么陪玩',
      tone: companionTones[index % companionTones.length],
      avatarUrl: getMemberAvatarUrl(member),
    };
  });
}

async function buildBossRanking(period: PeriodKey, issues: string[]) {
  const { start, end } = getLeaderboardRange(period);
  const [spendMap, manualWechatBossSpends] = await Promise.all([
    loadActualSpend(start, end),
    loadManualWechatBossSpend(start, end),
  ]);
  const top = [
    ...topRankingAmounts(spendMap).map(([discordUserId, periodSpent]) => ({
      kind: 'discord' as const,
      discordUserId,
      periodSpent,
    })),
    ...manualWechatBossSpends.map((boss) => ({ kind: 'manualWechat' as const, ...boss })),
  ]
    .sort((left, right) => right.periodSpent - left.periodSpent)
    .slice(0, HOME_RANK_LIMIT);

  if (top.length === 0) {
    issues.push(`老板${period}：榜单周期内暂无消费流水。`);
    return [];
  }

  const discordUserIds = top.flatMap((entry) => entry.kind === 'discord' ? [entry.discordUserId] : []);
  const members = await prisma.member.findMany({
    where: { discordUserId: { in: discordUserIds } },
    select: {
      discordUserId: true,
      serverDisplayName: true,
      avatarUrl: true,
      dlmUser: { select: { discordDisplayName: true, discordAvatarUrl: true, wechatAvatarUrl: true, totalSpent: true } },
      bossProfile: {
        select: {
          displayName: true,
          rankLabel: true,
          spendLevelLabel: true,
          firstSeenAt: true,
        },
      },
    },
  });
  const memberMap = new Map(members.map((member) => [member.discordUserId, member]));

  return top.map((entry, index): RankingItem => {
    if (entry.kind === 'manualWechat') {
      return {
        name: entry.displayName,
        tag: '微信老板',
        tone: bossTones[index % bossTones.length],
        avatarUrl: null,
        vipLevel: getHighestVipLevelByTotalSpent(entry.totalSpent),
      };
    }

    const { discordUserId } = entry;
    const member = memberMap.get(discordUserId);
    const profile = member?.bossProfile;
    const currentProfile = profile && profile.firstSeenAt && profile.firstSeenAt.getTime() > NEW_ENTITY_OPERATIONS_STARTED_AT.getTime()
      ? profile
      : null;
    const anonymous = ANON_SPEND_USER_IDS.has(discordUserId);
    const publicName = member?.serverDisplayName?.trim() || currentProfile?.displayName?.trim() || member?.dlmUser?.discordDisplayName?.trim() || null;
    const vipLevel = getHighestVipLevelByTotalSpent(member?.dlmUser?.totalSpent?.toString());

    return {
      name: anonymous ? '匿名老板' : (publicName ?? `神秘老板 ${index + 1}`),
      tag: currentProfile?.rankLabel ?? currentProfile?.spendLevelLabel ?? (anonymous ? '匿名老板' : '老板'),
      tone: bossTones[index % bossTones.length],
      avatarUrl: anonymous ? null : getMemberAvatarUrl(member),
      anonymous,
      vipLevel: anonymous ? undefined : vipLevel,
    };
  });
}

const formatRelativeTime = (date: Date) => {
  const diffMs = Date.now() - date.getTime();
  const diffMinutes = Math.max(0, Math.floor(diffMs / 60000));
  if (diffMinutes < 1) return '刚刚';
  if (diffMinutes < 60) return `${diffMinutes} 分钟前`;
  const diffHours = Math.floor(diffMinutes / 60);
  if (diffHours < 24) return `${diffHours} 小时前`;
  const diffDays = Math.floor(diffHours / 24);
  return `${diffDays} 天前`;
};

const formatOrderGame = (quotationCode: QuotationCodeValue) => {
  const label = QUOTATION_CODE_LABEL[quotationCode];
  return label === 'Q1' ? '游戏' : label;
};

const sanitizeOrderRequestContent = (value: string | null | undefined) => {
  const normalized = String(value ?? '')
    .replace(/<@!?\d+>/g, '')
    .replace(/陪玩\s*ID\s*[:：]?\s*\d+/gi, '')
    .replace(/点单给/g, '')
    .replace(/https?:\/\/\S+/gi, '[链接已隐藏]')
    .replace(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi, '[联系方式已隐藏]')
    .replace(/(?:\+?\d[\s-]?){8,}\d/g, '[联系方式已隐藏]')
    .replace(/\b\d{9,}\b/g, '[联系方式已隐藏]')
    .replace(/\s+/g, ' ')
    .trim();

  if (!normalized) return '需求已提交，等待陪玩确认。';
  const summary = normalized.slice(0, 72);
  return `需求：${summary}${normalized.length > summary.length ? '…' : ''}`;
};

async function loadRecentCommunityActivity(): Promise<RecentDispatchItem[]> {
  const copy = await getSiteCopy();
  try {
    const now = Date.now();
    const recentOrderAndGiftCutoff = new Date(now - 14 * 24 * 60 * 60 * 1000);
    const recentDispatchCutoff = new Date(now - 2 * 60 * 60 * 1000);
    const [rows, dispatchLogs, highValueGifts] = await Promise.all([
      prisma.order.findMany({
        where: {
          createdAt: newEntityOnlyTime(recentOrderAndGiftCutoff),
        },
        orderBy: { createdAt: 'desc' },
        take: 8,
        select: {
          id: true,
          status: true,
          quotationCode: true,
          createdAt: true,
          acceptedAt: true,
          endedAt: true,
        },
      }),
      prisma.orderRequestLog.findMany({
        where: {
          createdAt: newEntityOnlyTime(recentDispatchCutoff),
        },
        orderBy: { createdAt: 'desc' },
        take: 8,
        select: {
          orderId: true,
          content: true,
          createdAt: true,
          _count: { select: { clicks: true } },
        },
      }),
      prisma.giftAudit.findMany({
        where: {
          gross: { gt: 100 },
          createdAt: newEntityOnlyTime(recentOrderAndGiftCutoff),
        },
        orderBy: { createdAt: 'desc' },
        take: 6,
        select: {
          id: true,
          gross: true,
          createdAt: true,
        },
      }),
    ]);

    const pendingOrderIds = rows.filter((row) => row.status === 'PENDING').map((row) => row.id);
    const trackedOrderIds = dispatchLogs.map((row) => row.orderId);
    const [requestLogs, directOrderRows] = await Promise.all([
      pendingOrderIds.length
        ? prisma.orderRequestLog.findMany({
            where: { orderId: { in: pendingOrderIds } },
            select: { orderId: true, content: true },
          })
        : [],
      trackedOrderIds.length
        ? prisma.order.findMany({
            where: { id: { in: trackedOrderIds } },
            select: { id: true },
          })
        : [],
    ]);
    const requestContentByOrderId = new Map(requestLogs.map((row) => [row.orderId, row.content]));
    const directOrderIds = new Set(directOrderRows.map((row) => row.id));

    const orderActivities = rows.map((row) => {
      const game = formatOrderGame(row.quotationCode);
      const requestContent = sanitizeOrderRequestContent(requestContentByOrderId.get(row.id));

      switch (row.status) {
        case 'PENDING':
          return {
            occurredAt: row.createdAt,
            item: {
              id: row.id,
              title: copy("site.lib.home.page.data.f97134a3b709", {value1: String(game)}),
              detail: requestContent,
              timeLabel: formatRelativeTime(row.createdAt),
              statusLabel: copy("site.lib.home.page.data.da4ed2e4187c"),
            },
          };
        case 'RUNNING':
          return {
            occurredAt: row.acceptedAt ?? row.createdAt,
            item: {
              id: row.id,
              title: copy("site.lib.home.page.data.48ca58d08c90", {value1: String(game)}),
              detail: copy("site.lib.home.page.data.d26f68d79796"),
              timeLabel: formatRelativeTime(row.acceptedAt ?? row.createdAt),
              statusLabel: copy("site.lib.home.page.data.55ccf47e2854"),
            },
          };
        case 'ENDED':
          return {
            occurredAt: row.endedAt ?? row.createdAt,
            item: {
              id: row.id,
              title: copy("site.lib.home.page.data.6c2186b30bc3", {value1: String(game)}),
              detail: copy("site.lib.home.page.data.36ad16d9bfd0"),
              timeLabel: formatRelativeTime(row.endedAt ?? row.createdAt),
              statusLabel: copy("site.lib.home.page.data.e99b48a29bdf"),
            },
          };
        case 'DECLINED':
          return {
            occurredAt: row.createdAt,
            item: {
              id: row.id,
              title: copy("site.lib.home.page.data.2e0671e5e425", {value1: String(game)}),
              detail: copy("site.lib.home.page.data.4ec2f4044176"),
              timeLabel: formatRelativeTime(row.createdAt),
              statusLabel: copy("site.lib.home.page.data.41f2ad137370"),
            },
          };
        case 'CANCELED':
          return {
            occurredAt: row.createdAt,
            item: {
              id: row.id,
              title: copy("site.lib.home.page.data.2ae0266bfb90", {value1: String(game)}),
              detail: copy("site.lib.home.page.data.b1faeebb1bb3"),
              timeLabel: formatRelativeTime(row.createdAt),
              statusLabel: copy("site.lib.home.page.data.41f2ad137370"),
            },
          };
        case 'EXPIRED':
          return {
            occurredAt: row.createdAt,
            item: {
              id: row.id,
              title: copy("site.lib.home.page.data.ca1342042200", {value1: String(game)}),
              detail: copy("site.lib.home.page.data.9b268b9550c3"),
              timeLabel: formatRelativeTime(row.createdAt),
              statusLabel: copy("site.lib.home.page.data.41f2ad137370"),
            },
          };
        default:
          return {
            occurredAt: row.createdAt,
            item: {
              id: row.id,
              title: copy("site.lib.home.page.data.16a22cb0e80d"),
              detail: copy("site.lib.home.page.data.7864df141bf7"),
              timeLabel: formatRelativeTime(row.createdAt),
              statusLabel: copy("site.lib.home.page.data.fd309453a911"),
            },
          };
      }
    });

    const dispatchActivities = dispatchLogs
      .filter((row) => !directOrderIds.has(row.orderId))
      .map((row) => ({
        occurredAt: row.createdAt,
        item: {
          id: `dispatch-${row.orderId}`,
          title: copy("site.lib.home.page.data.636f07079cb8"),
          detail: sanitizeOrderRequestContent(row.content),
          timeLabel: formatRelativeTime(row.createdAt),
          statusLabel: row._count.clicks > 0 ? copy("site.lib.home.page.data.c20e5e1f2729", {value1: String(row._count.clicks)}) : copy("site.lib.home.page.data.da4ed2e4187c"),
        },
      }));

    const giftActivities = highValueGifts.map((gift) => ({
      occurredAt: gift.createdAt,
      item: {
        id: `gift-${gift.id}`,
        title: copy("site.lib.home.page.data.f692b6234e77", {value1: String(formatAmountDown2(gift.gross))}),
        detail: copy("site.lib.home.page.data.917b0ecf10db"),
        timeLabel: formatRelativeTime(gift.createdAt),
        statusLabel: copy("site.lib.home.page.data.1e8713532419"),
      },
    }));

    return [...dispatchActivities, ...giftActivities, ...orderActivities]
      .sort((left, right) => right.occurredAt.getTime() - left.occurredAt.getTime())
      .slice(0, 8)
      .map((activity) => activity.item);
  } catch (error) {
    console.warn('Failed to load recent community activity for homepage', error);
    return [];
  }
}

export async function loadHomePageData(): Promise<HomePageData> {
  const issues: string[] = [
    '老板榜：官网当前复用 Discord 榜单的固定匿名 ID；正式后台可追加“是否匿名上榜”偏好字段。',
    '陪玩推荐：推荐理由、主推文案、展示顺序目前不是后台字段，当前从推荐图、游戏标签和状态自动生成。',
    '头像：榜单会优先读取 DlmUser 的 Discord/微信头像；没有头像时回退为首字母占位。',
    '榜单：官网日榜/周榜/月榜按实际消费流水统计，包含没有 Discord 的微信老板，并使用 Europe/Rome 时区。',
  ];

  try {
    const [recommendedCompanions, companionEntries, bossEntries, recentDispatches] = await Promise.all([
      loadRecommendedCompanions(issues),
      Promise.all(periodKeys.map(async (period) => [period, await buildCompanionRanking(period, issues)] as const)),
      Promise.all(periodKeys.map(async (period) => [period, await buildBossRanking(period, issues)] as const)),
      loadRecentCommunityActivity(),
    ]);

    const companionRankings = Object.fromEntries(companionEntries) as RankingData;
    const bossRankings = Object.fromEntries(bossEntries) as RankingData;
    const rankingItems = [
      ...periodKeys.flatMap((period) => companionRankings[period]),
      ...periodKeys.flatMap((period) => bossRankings[period]),
    ];
    const realAvatarCount = rankingItems.filter((item) => item.avatarUrl && !item.anonymous).length;
    const anonymousAvatarCount = rankingItems.filter((item) => item.anonymous).length;

    const audit: DataAuditItem[] = [
      {
        label: '推荐陪玩',
        value: `${recommendedCompanions.filter((item) => item.image).length} 张图 / ${recommendedCompanions.length} 个推荐位`,
        status: recommendedCompanions.length >= 4 ? 'ok' : 'warn',
      },
      {
        label: '陪玩榜单',
        value: periodKeys.every((period) => companionRankings[period].length > 0)
          ? '日榜 / 周榜 / 月榜可展示'
          : '部分周期无数据',
        status: periodKeys.every((period) => companionRankings[period].length > 0) ? 'ok' : 'warn',
      },
      {
        label: '老板榜单',
        value: periodKeys.every((period) => bossRankings[period].length > 0)
          ? '日榜 / 周榜 / 月榜可展示'
          : '部分周期无数据',
        status: periodKeys.every((period) => bossRankings[period].length > 0) ? 'ok' : 'warn',
      },
      {
        label: '榜单头像',
        value: `${realAvatarCount} 个真实头像 / ${anonymousAvatarCount} 个匿名默认头像`,
        status: realAvatarCount > 0 || anonymousAvatarCount > 0 ? 'ok' : 'warn',
      },
      {
        label: '公会动态',
        value: `${recentDispatches.length} 条近期订单/派单`,
        status: recentDispatches.length > 0 ? 'ok' : 'warn',
      },
      {
        label: '缺口提示',
        value: `${issues.length} 项`,
        status: issues.length > 0 ? 'warn' : 'ok',
      },
    ];

    return {
      companionRankings,
      bossRankings,
      recommendedCompanions,
      recentDispatches,
      audit,
      issues: [...new Set(issues)],
    };
  } catch (error) {
    console.error('Failed to load homepage data', error);
    return {
      companionRankings: emptyRanking(),
      bossRankings: emptyRanking(),
      recommendedCompanions: [],
      recentDispatches: [],
      audit: [
        { label: '数据读取', value: '失败', status: 'warn' },
        { label: '缺口提示', value: '1 项', status: 'warn' },
      ],
      issues: ['数据读取失败：请确认本地 DATABASE_URL 可用，且 Prisma Client 已生成。'],
    };
  }
}

// The pixel podium uses rank artwork and public display names only.
export async function loadPodiumNames(period: PeriodKey) {
  const [boss, companion] = await Promise.all([
    buildBossRanking(period, []),
    buildCompanionRanking(period, []),
  ]);
  return {
    boss: boss.slice(0, 3).map(({ name }) => name),
    companion: companion.slice(0, 3).map(({ name }) => name),
  };
}

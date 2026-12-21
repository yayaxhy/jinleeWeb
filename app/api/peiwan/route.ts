import { NextResponse } from 'next/server';
import {
  PEIWAN_GAME_CODES,
  PEIWAN_LEVEL_OPTIONS,
  PEIWAN_SEX_OPTIONS,
  PEIWAN_TYPE_OPTIONS,
  QUOTATION_CODE_TO_FIELD,
} from '@/constants/peiwan';
import { getPeiwanGameLabel, sortPeiwanGameProfiles } from '@/lib/peiwan/gameProfiles';
import { readPeiwanCardAssets } from '@/lib/peiwan/card-path';
import { newEntityOnlyTime } from '@/lib/operating-entity-cutover';
import { prisma } from '@/lib/prisma';
import { Prisma } from '@prisma/client';

export const runtime = 'nodejs';

const MAX_PAGE_SIZE = 50;
const RECENT_ACTIVITY_DAYS = 30;
const BLOCKED_DISCORD_IDS = [
  '734159747367829636',
  '525770714574225408',
  '1439777142899474433',
  '1440688775129862189',
  '1437105926078205992',
];

const normalizePage = (value: string | null, fallback: number) => {
  const parsed = value ? Number.parseInt(value, 10) : fallback;
  return Number.isNaN(parsed) || parsed < 1 ? fallback : parsed;
};

const normalizePageSize = (value: string | null, fallback: number) => {
  const parsed = value ? Number.parseInt(value, 10) : fallback;
  if (Number.isNaN(parsed) || parsed < 1) return fallback;
  return Math.min(MAX_PAGE_SIZE, parsed);
};

const normalizeEnum = (value: string | null, allowed: readonly string[]) =>
  value && allowed.includes(value) ? value : null;

const parseGames = (value: string | null) => {
  if (!value) return [];
  return value
    .split(',')
    .map((item) => item.trim().toUpperCase())
    .filter((item): item is (typeof PEIWAN_GAME_CODES)[number] => PEIWAN_GAME_CODES.includes(item as (typeof PEIWAN_GAME_CODES)[number]));
};

const parseBoolean = (value: string | null) => value === 'true' || value === '1';

const hashSeed = (seed: string) => {
  let h = 1779033703 ^ seed.length;
  for (let i = 0; i < seed.length; i += 1) {
    h = Math.imul(h ^ seed.charCodeAt(i), 3432918353);
    h = (h << 13) | (h >>> 19);
  }
  return (h ^ (h >>> 16)) >>> 0;
};

const mulberry32 = (a: number) => {
  return () => {
    let t = (a += 0x6d2b79f5);
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
};

const shuffleWithSeed = <T>(arr: T[], seed: string) => {
  const rng = mulberry32(hashSeed(seed) || 1);
  for (let i = arr.length - 1; i > 0; i -= 1) {
    const j = Math.floor(rng() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
};

export async function GET(request: Request) {
  const url = new URL(request.url);
  const searchParams = url.searchParams;

  const page = normalizePage(searchParams.get('page'), 1);
  const pageSize = normalizePageSize(searchParams.get('pageSize'), 12);
  const seed = searchParams.get('seed') ?? Math.random().toString(36).slice(2, 10);
  const query = (searchParams.get('q') ?? '').trim().slice(0, 64);

  const rawId = searchParams.get('id');
  const peiwanId = rawId ? Number.parseInt(rawId, 10) : null;

  const level = normalizeEnum(searchParams.get('level'), PEIWAN_LEVEL_OPTIONS) as
    | (typeof PEIWAN_LEVEL_OPTIONS)[number]
    | null;
  const sexParam = searchParams.get('gender');
  const sex =
    sexParam === 'female'
      ? ('小姐姐' as (typeof PEIWAN_SEX_OPTIONS)[number])
      : sexParam === 'male'
        ? ('小哥哥' as (typeof PEIWAN_SEX_OPTIONS)[number])
        : null;

  const games = parseGames(searchParams.get('games'));
  const technicalOnly = parseBoolean(searchParams.get('techTag'));
  const cardOnly = parseBoolean(searchParams.get('cardOnly'));
  const cardAssets = await readPeiwanCardAssets();
  const recentActivityCutoff = new Date(Date.now() - RECENT_ACTIVITY_DAYS * 24 * 60 * 60 * 1000);

  const deletedPeiwanIds = (
    await prisma.peiwanDeletion.findMany({ select: { peiwanId: true } })
  )
    .map((item) => item.peiwanId)
    .filter((id) => Number.isInteger(id));
  const deletedSet = new Set(deletedPeiwanIds);

  const where: Prisma.PEIWANWhereInput = { member: { dlmUser: { discordUserId: { not: null } } } };

  if (BLOCKED_DISCORD_IDS.length > 0) {
    where.discordUserId = { notIn: BLOCKED_DISCORD_IDS };
  }
  if (peiwanId !== null && !Number.isNaN(peiwanId)) {
    if (deletedSet.has(peiwanId) || peiwanId < 0 || peiwanId > 2147483647) {
      return NextResponse.json({ data: [], total: 0, page, pageSize, seed });
    }
    where.PEIWANID = peiwanId;
  }
  if (level) {
    where.level = level;
  }
  if (sex) {
    where.sex = sex;
  }
  if (technicalOnly) {
    where.type = { in: ['技术陪玩', '大神陪玩'] };
  }
  if (cardOnly && peiwanId === null) {
    where.PEIWANID = { in: [...cardAssets.keys()] };
  }
  if (games.length > 0) {
    where.gameProfiles = {
      some: {
        gameCode: { in: games },
      },
    };
  }
  if (query) {
    const numericId = /^\d+$/.test(query) ? Number.parseInt(query, 10) : null;
    const searchConditions: Prisma.PEIWANWhereInput[] = [
      { serverDisplayName: { contains: query, mode: 'insensitive' } },
      { member: { serverDisplayName: { contains: query, mode: 'insensitive' } } },
    ];
    if (numericId !== null && Number.isSafeInteger(numericId) && numericId <= 2147483647) {
      searchConditions.unshift({ PEIWANID: numericId });
    }

    const existingAnd = where.AND;
    const normalizedAnd = Array.isArray(existingAnd)
      ? existingAnd
      : existingAnd
        ? [existingAnd]
        : [];
    where.AND = [...normalizedAnd, { OR: searchConditions }];
  }
  if (deletedPeiwanIds.length > 0) {
    const existingAnd = where.AND;
    const normalizedAnd = Array.isArray(existingAnd)
      ? existingAnd
      : existingAnd
        ? [existingAnd]
        : [];
    where.AND = [...normalizedAnd, { PEIWANID: { notIn: deletedPeiwanIds } }];
  }

  const skip = (page - 1) * pageSize;

  const [total, rows, recentGiftReceivers] = await Promise.all([
    prisma.pEIWAN.count({ where }),
    prisma.pEIWAN.findMany({
      where,
      omit: { MP_url: true },
      include: {
        member: {
          select: {
            serverDisplayName: true,
            discordUserId: true,
            dlmUser: {
              select: {
                miniAvailability: true,
                miniAvailabilitySetAt: true,
              },
            },
            ordersAsWorker: {
              where: { status: 'RUNNING', createdAt: newEntityOnlyTime() },
              select: { id: true },
              take: 1,
            },
          },
        },
        gameProfiles: {
          select: { gameCode: true, tier: true },
          orderBy: { gameCode: 'asc' },
        },
        orders: {
          where: {
            createdAt: newEntityOnlyTime(),
            acceptedAt: { gte: recentActivityCutoff },
            status: { in: ['RUNNING', 'ENDED'] },
          },
          select: { id: true },
          take: 1,
        },
      },
      orderBy: { PEIWANID: 'asc' },
    }),
    prisma.giftAudit.findMany({
      where: { createdAt: newEntityOnlyTime(recentActivityCutoff) },
      select: { receiverId: true },
      distinct: ['receiverId'],
    }),
  ]);

  const recentGiftReceiverIds = new Set(recentGiftReceivers.map((row) => row.receiverId));
  const rankedRows = rows.map((row) => {
    const cardAsset = cardAssets.get(row.PEIWANID);
    const recentlyActive = Boolean(
      row.orders.length
      || recentGiftReceiverIds.has(row.discordUserId)
      || (cardAsset && cardAsset.updatedAt >= recentActivityCutoff),
    );
    return { row, cardAsset, recentlyActive };
  });
  const shuffledRows = [
    ...shuffleWithSeed(rankedRows.filter((item) => item.recentlyActive), `${seed}:active`),
    ...shuffleWithSeed(rankedRows.filter((item) => !item.recentlyActive), `${seed}:other`),
  ].slice(skip, skip + pageSize);

  const data = shuffledRows.map(({ row, cardAsset, recentlyActive }) => {
    const priceField = QUOTATION_CODE_TO_FIELD[row.defaultQuotationCode] as keyof typeof row;
    const rawPrice = (row as Record<string, unknown>)[priceField] as unknown;
    let normalizedPrice: string | number | null = null;
    if (rawPrice instanceof Prisma.Decimal) {
      normalizedPrice = rawPrice.toNumber();
    } else if (typeof rawPrice === 'bigint' || typeof rawPrice === 'number') {
      normalizedPrice = Number(rawPrice);
    } else if (typeof rawPrice === 'string') {
      const num = Number(rawPrice);
      normalizedPrice = Number.isNaN(num) ? rawPrice : num;
    }

    const sortedProfiles = sortPeiwanGameProfiles(row.gameProfiles);
    const gameCodes = sortedProfiles.map((profile) => profile.gameCode);
    const gameLabels = gameCodes.map((gameCode) => getPeiwanGameLabel(gameCode));
    const displayName =
      row.member?.serverDisplayName ?? row.serverDisplayName ?? row.discordUserId;
    const type = PEIWAN_TYPE_OPTIONS.find((option) => option === row.type) ?? PEIWAN_TYPE_OPTIONS[0];
    const selectedAvailability = row.member?.dlmUser?.miniAvailabilitySetAt
      ? row.member.dlmUser.miniAvailability
      : 'RESTING';
    const availability = row.member?.ordersAsWorker.length
      ? 'BUSY'
      : selectedAvailability;
    return {
      id: row.PEIWANID,
      discordUserId: row.discordUserId,
      serverDisplayName: displayName,
      quotationCode: row.defaultQuotationCode,
      price: normalizedPrice,
      availability,
      level: row.level,
      sex: row.sex,
      type,
      cardUrl: cardAsset?.publicPath ?? null,
      recentlyActive,
      gameCodes,
      gameLabels,
    };
  });

  return NextResponse.json({ data, total, page, pageSize, seed });
}

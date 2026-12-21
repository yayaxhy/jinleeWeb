'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import { SiteText, useSiteCopy } from '@/components/SiteCopyProvider';
import Image from 'next/image';
import Link from 'next/link';
import { MAX_PLOTS, getFarmSeedDurationLabel, type FarmSeedTypeValue } from '@/lib/farmConfig';
import { FARM_CROP_ASSETS, FARM_SCENE_ASSETS } from '@/lib/farmArt';
import { SITE_FIXED_IMAGE_KEYS } from '@/lib/editable-image-catalog';
import {
  SCENE_BASE_WIDTH,
  SCENE_BASE_HEIGHT,
  FIELD_GUIDE_CORNERS as FIELD_GUIDE_CORNERS_DATA,
  FIELD_GUIDE_ROWS as FIELD_GUIDE_ROWS_DATA,
  FIELD_GUIDE_COLS as FIELD_GUIDE_COLS_DATA,
  buildCellCenter as buildCellCenterData,
  buildCellPolygon as buildCellPolygonData,
} from '@/lib/farmFieldGeometry';
import type { FarmCompanionEntry, FarmCompanionLists, FarmDashboard } from '@/lib/farm';

const actionLabelMap: Record<string, string> = {
  BALANCE_TO_COINS: '余额兑换金币',
  POINTS_TO_COINS: '积分兑换金币',
  COINS_TO_POINTS: '金币兑换积分',
  PLANT: '种植',
  HARVEST: '收获',
  EXPAND: '扩地',
  STEAL: '偷菜',
};

const formatAmount = (value: string | number) =>
  new Intl.NumberFormat('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(Number(value));


const formatVisitTime = (value: string) =>
  new Date(value).toLocaleString('zh-CN', {
    month: 'numeric',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });

const getCompanionStatusTone = (isOnline: boolean) =>
  isOnline
    ? 'border-emerald-200/70 bg-emerald-50/95 text-emerald-700'
    : 'border-slate-300/70 bg-slate-100/95 text-slate-600';

type Props = { initialDashboard: FarmDashboard };
type PlotStatus = 'LOCKED' | 'EMPTY' | 'GROWING' | 'READY';
type DrawerKey = 'none' | 'seeds' | 'exchange' | 'logs';
type CompanionTab = 'friends' | 'frequent' | 'search';
type FrequentVisitSort = 'count' | 'recent';
type FarmSearchResult = {
  id: number;
  peiwanId: number;
  discordUserId: string;
  serverDisplayName: string;
  mpUrl: string | null;
  isOnline: boolean;
  stealablePlots: number;
};
type FloatingReward = { id: number; text: string; variant: 'gold' | 'steal' | 'plant' };
type SceneBurst = { id: number; plotIndex: number; variant: 'harvest' | 'steal' | 'plant' };
type HarvestTransition = { id: number; plotIndex: number; previousAsset: string; previousClassName: string };
type PlantTransition = { id: number; plotIndex: number; asset: string };
type ActionResultModal = {
  title: string;
  description: string;
  accent: 'gold' | 'green' | 'orange';
  asset: string;
  detailLines: string[];
  badge: string;
};

type PlotCard = {
  plotIndex: number;
  unlocked: boolean;
  plot: FarmDashboard['plots'][number] | null;
  status: PlotStatus;
  seedMeta: FarmDashboard['seeds'][number] | null;
  title: string;
  subtitle: string;
  tooltipLines: string[];
  highlight: 'locked' | 'idle' | 'growing' | 'ready';
};

type SceneDebugPoint = {
  sceneX: number;
  sceneY: number;
  overlayX: number | null;
  overlayY: number | null;
};

type ScenePoint = readonly [number, number];
type GuideLine = {
  from: ScenePoint;
  to: ScenePoint;
  boundary: boolean;
};

const FIELD_GUIDE_BOX = {
  left: 0,
  top: 0,
  width: SCENE_BASE_WIDTH,
  height: SCENE_BASE_HEIGHT,
};

const FIELD_GUIDE_CORNERS = FIELD_GUIDE_CORNERS_DATA as unknown as {
  top: ScenePoint;
  right: ScenePoint;
  bottom: ScenePoint;
  left: ScenePoint;
};

const FIELD_GUIDE_ROWS = FIELD_GUIDE_ROWS_DATA as unknown as GuideLine[];
const FIELD_GUIDE_COLS = FIELD_GUIDE_COLS_DATA as unknown as GuideLine[];

const buildCellCenter = (row: number, col: number): ScenePoint =>
  buildCellCenterData(row, col) as unknown as ScenePoint;

const buildCellPolygon = (row: number, col: number): ScenePoint[] =>
  buildCellPolygonData(row, col) as unknown as ScenePoint[];

const toSvgPoints = (points: ScenePoint[]) => points.map(([x, y]) => `${x},${y}`).join(' ');

const lerpScenePoint = (from: ScenePoint, to: ScenePoint, t: number): ScenePoint =>
  [from[0] + (to[0] - from[0]) * t, from[1] + (to[1] - from[1]) * t];

const pointAlongScene = (from: ScenePoint, to: ScenePoint, distance: number): ScenePoint => {
  const dx = to[0] - from[0];
  const dy = to[1] - from[1];
  const length = Math.hypot(dx, dy) || 1;
  const t = Math.min(distance / length, 0.45);
  return [from[0] + dx * t, from[1] + dy * t];
};

const centroidOfPoints = (points: ScenePoint[]): ScenePoint => {
  const total = points.reduce(
    (acc, [x, y]) => [acc[0] + x, acc[1] + y] as [number, number],
    [0, 0],
  );
  return [total[0] / points.length, total[1] / points.length];
};

const insetPolygon = (points: ScenePoint[], factor: number): ScenePoint[] => {
  const center = centroidOfPoints(points);
  return points.map(([x, y]) => [
    center[0] + (x - center[0]) * factor,
    center[1] + (y - center[1]) * factor,
  ] as ScenePoint);
};

const roundedQuadPath = (points: ScenePoint[], radius: number) => {
  const total = points.length;
  const enter = points.map((curr, index) => {
    const prev = points[(index - 1 + total) % total] as ScenePoint;
    return pointAlongScene(curr, prev, radius);
  });
  const leave = points.map((curr, index) => {
    const next = points[(index + 1) % total] as ScenePoint;
    return pointAlongScene(curr, next, radius);
  });

  const segments = [`M ${leave[0][0]} ${leave[0][1]}`];
  for (let index = 1; index < total; index += 1) {
    segments.push(`L ${enter[index][0]} ${enter[index][1]}`);
    segments.push(`Q ${points[index][0]} ${points[index][1]} ${leave[index][0]} ${leave[index][1]}`);
  }
  segments.push(`L ${enter[0][0]} ${enter[0][1]}`);
  segments.push(`Q ${points[0][0]} ${points[0][1]} ${leave[0][0]} ${leave[0][1]}`);
  segments.push('Z');
  return segments.join(' ');
};

const plotScenePositions = Object.fromEntries(
  Array.from({ length: MAX_PLOTS }, (_, index) => {
    const row = Math.floor(index / 4);
    const col = index % 4;
    const [x, y] = buildCellCenter(row, col);
    return [
      index + 1,
      {
        left: `${x}px`,
        top: `${y}px`,
        depth: (row + 1) * 10 + col,
      },
    ];
  }),
) as Record<number, { left: string; top: string; depth: number }>;

const FIELD_OUTER_POINTS: ScenePoint[] = [
  FIELD_GUIDE_CORNERS.top,
  FIELD_GUIDE_CORNERS.right,
  FIELD_GUIDE_CORNERS.bottom,
  FIELD_GUIDE_CORNERS.left,
];

const FIELD_OUTER_PATH = roundedQuadPath(FIELD_OUTER_POINTS, 26);

const drawerMeta: Record<Exclude<DrawerKey, 'none'>, { icon: string; label: string }> = {
  seeds: { icon: '🌱', label: '种子袋' },
  exchange: { icon: '💰', label: '兑换所' },
  logs: { icon: '📜', label: '庄园日志' },
};

const stageLabelMap = {
  SPROUT: '嫩芽阶段',
  YOUNG: '抽枝阶段',
  MATURE: '丰产前夕',
  READY: '成熟完成',
} as const;

const seedPageSize = 2;

function toSceneDebugPoint(clientX: number, clientY: number, rect: DOMRect): SceneDebugPoint {
  const sceneX = ((clientX - rect.left) / rect.width) * SCENE_BASE_WIDTH;
  const sceneY = ((clientY - rect.top) / rect.height) * SCENE_BASE_HEIGHT;

  const insideOverlay =
    sceneX >= FIELD_GUIDE_BOX.left &&
    sceneX <= FIELD_GUIDE_BOX.left + FIELD_GUIDE_BOX.width &&
    sceneY >= FIELD_GUIDE_BOX.top &&
    sceneY <= FIELD_GUIDE_BOX.top + FIELD_GUIDE_BOX.height;

  return {
    sceneX,
    sceneY,
    overlayX: insideOverlay ? sceneX - FIELD_GUIDE_BOX.left : null,
    overlayY: insideOverlay ? sceneY - FIELD_GUIDE_BOX.top : null,
  };
}

function getSeedRarity(seed: FarmDashboard['seeds'][number]) {
  switch (seed.code) {
    case 'MYSTERY_FRUIT':
      return {
        label: '史诗',
        border: 'border-[#d69c42]/60',
        glow: 'shadow-[0_18px_30px_rgba(151,72,22,0.22)]',
        badge: 'text-[#8f4a13] border-[#f0cd8a]/60 bg-[#fff0d0]',
      };
    case 'KOI_FLOWER':
      return {
        label: '稀有',
        border: 'border-[#f0b44d]/55',
        glow: 'shadow-[0_16px_28px_rgba(180,113,24,0.16)]',
        badge: 'text-[#9a6510] border-[#f2cf8f]/60 bg-[#fff3da]',
      };
    case 'ROSE':
      return {
        label: '进阶',
        border: 'border-[#7fc67d]/55',
        glow: 'shadow-[0_16px_28px_rgba(73,133,70,0.14)]',
        badge: 'text-[#4b7f2f] border-[#b8ddb2]/60 bg-[#eefae7]',
      };
    default:
      return {
        label: '基础',
        border: 'border-[#d2b57a]/50',
        glow: 'shadow-[0_16px_28px_rgba(112,84,34,0.12)]',
        badge: 'text-[#7b6131] border-[#ead7ad]/60 bg-[#fbf3dd]',
      };
  }
}

function getPlotAsset(entry: PlotCard) {
  if (!entry.unlocked) {
    return { asset: FARM_SCENE_ASSETS.plotLocked, className: 'scale-[0.72] opacity-42 grayscale-[0.18] drop-shadow-[0_2px_4px_rgba(59,37,12,0.08)]' };
  }
  if (!entry.plot || entry.status === 'EMPTY' || !entry.plot.seedType) {
    return { asset: null, className: '' };
  }
  const asset = FARM_CROP_ASSETS[entry.plot.seedType][entry.plot.growthStage];
  const className =
    entry.plot.growthStage === 'READY'
      ? 'scale-[0.94] animate-[farmGlow_2.2s_ease-in-out_infinite] drop-shadow-[0_8px_10px_rgba(69,45,15,0.14)]'
      : entry.plot.growthStage === 'MATURE'
        ? 'scale-[0.88] drop-shadow-[0_6px_8px_rgba(69,45,15,0.12)]'
        : entry.plot.growthStage === 'YOUNG'
          ? 'scale-[0.78] opacity-95'
          : 'scale-[0.64] opacity-92';
  return { asset, className };
}

function getPlotBaseAsset(entry: PlotCard) {
  if (!entry.unlocked) {
    return {
      asset: FARM_SCENE_ASSETS.plotLocked,
      className: 'object-contain opacity-48 grayscale-[0.2] saturate-[0.72]',
    };
  }

  return {
    asset: FARM_SCENE_ASSETS.plotEmpty,
    className:
      entry.status === 'READY'
        ? 'object-contain opacity-[0.96] saturate-[1.02] brightness-[1.02]'
        : entry.status === 'GROWING'
          ? 'object-contain opacity-[0.94] saturate-[0.98]'
          : 'object-contain opacity-[0.9] saturate-[0.92]',
  };
}

function ToolButton({
  icon,
  label,
  active,
  onClick,
  muted = false,
  compact = false,
}: {
  icon: string;
  label: string;
  active: boolean;
  onClick: () => void;
  muted?: boolean;
  compact?: boolean;
}) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      onClick={onClick}
      className={`group relative flex flex-col items-center justify-center gap-1 rounded-[10px] border-[3px] transition ${
        active
          ? 'border-[#7a3e14] bg-[#ffd46a] text-[#5f2f0d] shadow-[0_4px_0_#b36e19,0_14px_24px_rgba(76,51,17,0.2)]'
          : muted
            ? 'border-[#bea37a]/35 bg-[#f3e0b0] text-[#ab8b50] opacity-70'
            : 'border-[#7a4f1c] bg-[#fff1c7] text-[#6a4315] shadow-[0_4px_0_#c58e3a,0_12px_20px_rgba(76,51,17,0.14)] hover:-translate-y-0.5 hover:brightness-105'
      } ${compact ? 'h-[74px] w-[74px] px-2 py-2' : 'h-[86px] w-[90px] px-2 py-3'}`}
    >
      <span className="absolute inset-[5px] rounded-[6px] border border-[#fff7db]/70" />
      <span className={`flex items-center justify-center rounded-[8px] border-[2px] border-[#8a5818] bg-[#fff8df] shadow-[inset_0_2px_0_rgba(255,255,255,0.75)] ${compact ? 'h-10 w-10 text-[22px]' : 'h-11 w-11 text-[24px]'}`}>
        {icon}
      </span>
      <span className={`pointer-events-none font-black tracking-[0.08em] ${compact ? 'text-[10px]' : 'text-[11px]'}`}>
        {label}
      </span>
      <span className="pointer-events-none absolute bottom-1 left-1/2 hidden h-[4px] w-8 -translate-x-1/2 rounded-[2px] bg-[#cb8a24] group-hover:block" />
    </button>
  );
}

function MetricChip({ label, value, icon }: { label: string; value: string; icon: string }) {
  return (
    <div className="relative rounded-[8px] border-[3px] border-[#7b4a14] bg-[#fff1c4] px-3 py-2 text-[#59340d] shadow-[0_4px_0_#a66d22,0_10px_18px_rgba(80,46,11,0.14)]">
      <div className="flex items-start justify-between gap-2">
        <div>
          <p className="text-[9px] uppercase tracking-[0.18em] text-[#a77c1c]">{label}</p>
          <p className="mt-1 text-base font-black tracking-[0.02em]">{value}</p>
        </div>
        <span className="flex h-8 w-8 items-center justify-center rounded-[8px] border-[2px] border-[#8b5b1f] bg-[#fff8dd] text-base shadow-[inset_0_1px_0_rgba(255,255,255,0.8)]">
          {icon}
        </span>
      </div>
    </div>
  );
}

function TopStripButton({
  icon,
  label,
  active,
  onClick,
  muted = false,
}: {
  icon: string;
  label: string;
  active: boolean;
  onClick: () => void;
  muted?: boolean;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={`group flex w-[88px] flex-col items-center gap-1 rounded-[10px] border-[3px] px-2 py-2 transition ${
        active
          ? 'border-[#7a3f15] bg-[#ffd86d] shadow-[0_4px_0_#b87521,0_14px_24px_rgba(105,74,22,0.16)]'
          : muted
            ? 'border-[#d3bb8a]/35 bg-[#f0e1bc] opacity-45'
            : 'border-[#7a4f1c] bg-[#fff3d0] shadow-[0_4px_0_#cca15d,0_12px_18px_rgba(105,74,22,0.12)] hover:-translate-y-0.5'
      }`}
    >
      <span className={`flex h-14 w-14 items-center justify-center rounded-[8px] border-[2px] ${active ? 'border-[#8a5616] bg-[#fff6d7]' : 'border-[#9c6c25] bg-[#fff8df]'} text-[26px] shadow-[inset_0_2px_0_rgba(255,255,255,0.75)]`}>
        {icon}
      </span>
      <span className="text-[11px] font-black tracking-[0.06em] text-[#6f4b18]">{label}</span>
    </button>
  );
}

function OverlayDrawer({ title, open, onClose, children }: { title: string; open: boolean; onClose: () => void; children: React.ReactNode }) {
  return (
    <div className={`fixed inset-0 z-50 transition ${open ? 'pointer-events-auto' : 'pointer-events-none'}`}>
      <div className={`absolute inset-0 bg-[#1d0f03]/55 transition-opacity duration-300 ${open ? 'opacity-100' : 'opacity-0'}`} onClick={onClose} />
      <aside className={`absolute inset-y-0 right-0 flex w-full max-w-[460px] flex-col border-l-[4px] border-[#714615] bg-[#f8efcf] shadow-[0_0_0_4px_rgba(255,241,194,0.45)_inset,0_24px_60px_rgba(32,18,6,0.26)] transition-transform duration-300 ${open ? 'translate-x-0' : 'translate-x-full'}`}>
        <div className="flex items-center justify-between border-b-[4px] border-[#d0a25e] bg-[#f5ddab] px-5 py-4">
          <div>
            <p className="text-[11px] uppercase tracking-[0.18em] text-[#a17615]"><SiteText copyKey="site.components.farm.farmclient.a7c74fc65d8c" /></p>
            <h2 className="mt-1 text-2xl font-black tracking-[0.03em] text-[#35210a]">{title}</h2>
          </div>
          <button type="button" onClick={onClose} className="flex h-11 w-11 items-center justify-center rounded-[8px] border-[3px] border-[#7a4c18] bg-[#fff5d7] text-xl text-[#734d17] shadow-[0_3px_0_#c18b39] transition hover:brightness-105">×</button>
        </div>
        <div className="flex-1 overflow-y-auto px-5 py-5">{children}</div>
      </aside>
    </div>
  );
}

export function FarmClient({ initialDashboard }: Props) {
  const siteCopy = useSiteCopy();
  const publicFarmArt = (source: string) => siteCopy.image(SITE_FIXED_IMAGE_KEYS[source] ?? '', source);
  const formatRemaining = useCallback((remainingSeconds: number) => {
    if (remainingSeconds <= 0) return siteCopy("site.components.farm.farmclient.44d5383c87ee");
    const hours = Math.floor(remainingSeconds / 3600);
    const minutes = Math.floor((remainingSeconds % 3600) / 60);
    const seconds = remainingSeconds % 60;
    if (hours > 0) return siteCopy("site.components.farm.farmclient.bd3695c3d771", { value1: String(hours), value2: String(minutes) });
    if (minutes > 0) return siteCopy("site.components.farm.farmclient.37a09dac9269", { value1: String(minutes), value2: String(seconds) });
    return siteCopy("site.components.farm.farmclient.f1530240cab6", { value1: String(seconds) });
  }, [siteCopy]);


  const [homeDashboard, setHomeDashboard] = useState(initialDashboard);
  const [viewDashboard, setViewDashboard] = useState(initialDashboard);
  const [selectedSeed, setSelectedSeed] = useState<FarmSeedTypeValue | null>(initialDashboard.seeds.find((seed) => seed.unlocked)?.code ?? null);
  const [activeDrawer, setActiveDrawer] = useState<DrawerKey>('none');
  const [activePlotIndex, setActivePlotIndex] = useState<number | null>(null);
  const [hoveredPlotIndex, setHoveredPlotIndex] = useState<number | null>(null);
  const [balanceAmount, setBalanceAmount] = useState('1');
  const [pointAmount, setPointAmount] = useState('100');
  const [coinAmount, setCoinAmount] = useState('100');
  const [farmSearch, setFarmSearch] = useState('');
  const [searchResults, setSearchResults] = useState<FarmSearchResult[]>([]);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loadingKey, setLoadingKey] = useState<string | null>(null);
  const [searching, setSearching] = useState(false);
  const [floatingRewards, setFloatingRewards] = useState<FloatingReward[]>([]);
  const [sceneBursts, setSceneBursts] = useState<SceneBurst[]>([]);
  const [harvestTransitions, setHarvestTransitions] = useState<HarvestTransition[]>([]);
  const [plantTransitions, setPlantTransitions] = useState<PlantTransition[]>([]);
  const [actionResult, setActionResult] = useState<ActionResultModal | null>(null);
  const [friendModalOpen, setFriendModalOpen] = useState(false);
  const [companionTab, setCompanionTab] = useState<CompanionTab>('friends');
  const [companions, setCompanions] = useState<FarmCompanionLists>({ friends: [], frequentVisits: [] });
  const [companionsLoading, setCompanionsLoading] = useState(false);
  const [frequentVisitSort, setFrequentVisitSort] = useState<FrequentVisitSort>('count');
  const [seedPage, setSeedPage] = useState(0);
  const [sceneScale, setSceneScale] = useState(1);
  const [bagDrawerOpen, setBagDrawerOpen] = useState(false);
  const [bottomDockOpen, setBottomDockOpen] = useState(false);
  const [debugEnabled, setDebugEnabled] = useState(false);
  const [hoverDebugPoint, setHoverDebugPoint] = useState<SceneDebugPoint | null>(null);
  const [lockedDebugPoint, setLockedDebugPoint] = useState<SceneDebugPoint | null>(null);
  const [debugCopied, setDebugCopied] = useState<string | null>(null);

  const toggleBottomDock = () => {
    setBottomDockOpen((current) => {
      const next = !current;
      if (!next) {
        setBagDrawerOpen(false);
      }
      return next;
    });
  };

  const toggleSeedTray = () => {
    if (isVisiting) return;
    if (!bottomDockOpen) {
      setBottomDockOpen(true);
      setBagDrawerOpen(true);
      return;
    }
    setBagDrawerOpen((current) => !current);
  };

  const isVisiting = viewDashboard.owner.discordUserId !== homeDashboard.owner.discordUserId;
  const currentSeed = homeDashboard.seeds.find((seed) => seed.code === selectedSeed) ?? null;
  const totalSeedPages = Math.max(1, Math.ceil(homeDashboard.seeds.length / seedPageSize));
  const visibleSeedPage = Math.min(seedPage, totalSeedPages - 1);
  const pagedSeeds = homeDashboard.seeds.slice(visibleSeedPage * seedPageSize, (visibleSeedPage + 1) * seedPageSize);
  const sortedFrequentVisits = useMemo(() => {
    const items = [...companions.frequentVisits];
    items.sort((a, b) => {
      if (frequentVisitSort === 'recent') {
        return new Date(b.lastTouchedAt).getTime() - new Date(a.lastTouchedAt).getTime();
      }
      const countDiff = b.count - a.count;
      if (countDiff !== 0) return countDiff;
      return new Date(b.lastTouchedAt).getTime() - new Date(a.lastTouchedAt).getTime();
    });
    return items;
  }, [companions.frequentVisits, frequentVisitSort]);

  useEffect(() => {
    const syncSceneScale = () => {
      const viewportWidth = window.visualViewport?.width ?? window.innerWidth;
      const viewportHeight = window.visualViewport?.height ?? window.innerHeight;
      const horizontalPadding = 40;
      const verticalPadding = 40;
      const scale = Math.min(
        (viewportWidth - horizontalPadding) / SCENE_BASE_WIDTH,
        (viewportHeight - verticalPadding) / SCENE_BASE_HEIGHT,
      );
      setSceneScale(Math.max(0.35, scale));
    };

    syncSceneScale();
    window.addEventListener('resize', syncSceneScale);
    window.visualViewport?.addEventListener('resize', syncSceneScale);
    return () => {
      window.removeEventListener('resize', syncSceneScale);
      window.visualViewport?.removeEventListener('resize', syncSceneScale);
    };
  }, []);

  useEffect(() => {
    const url = new URL(window.location.href);
    if (url.searchParams.get('debug') === 'coords') {
      setDebugEnabled(true);
    }
  }, []);

  useEffect(() => {
    if (selectedSeed && homeDashboard.seeds.some((seed) => seed.code === selectedSeed && seed.unlocked)) return;
    setSelectedSeed(homeDashboard.seeds.find((seed) => seed.unlocked)?.code ?? null);
  }, [homeDashboard.seeds, selectedSeed]);

  useEffect(() => {
    setSeedPage((current) => Math.min(current, Math.max(0, totalSeedPages - 1)));
  }, [totalSeedPages]);

  useEffect(() => {
    if (isVisiting && activeDrawer !== 'none') {
      setActiveDrawer('none');
    }
  }, [activeDrawer, isVisiting]);

  useEffect(() => {
    if (!bottomDockOpen && bagDrawerOpen) {
      setBagDrawerOpen(false);
    }
  }, [bottomDockOpen, bagDrawerOpen]);

  useEffect(() => {
    if (isVisiting) {
      setBagDrawerOpen(false);
    }
  }, [isVisiting]);

  useEffect(() => {
    if (!friendModalOpen) return;
    let cancelled = false;
    const loadCompanions = async () => {
      setCompanionsLoading(true);
      try {
        const res = await fetch('/api/farm?companions=1');
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(typeof data?.error === 'string' ? data.error : siteCopy("site.components.farm.farmclient.d28a36b20aa8"));
        if (!cancelled) {
          setCompanions(
            data?.data && typeof data.data === 'object'
              ? (data.data as FarmCompanionLists)
              : { friends: [], frequentVisits: [] },
          );
        }
      } catch {
        if (!cancelled) {
          setCompanions({ friends: [], frequentVisits: [] });
        }
      } finally {
        if (!cancelled) {
          setCompanionsLoading(false);
        }
      }
    };
    void loadCompanions();
    return () => {
      cancelled = true;
    };
  }, [friendModalOpen, siteCopy]);

  useEffect(() => {
    if (!friendModalOpen || companionTab !== 'search') {
      return;
    }
    const keyword = farmSearch.trim();
    if (!keyword) {
      setSearchResults([]);
      return;
    }
    const timer = window.setTimeout(async () => {
      setSearching(true);
      try {
        const res = await fetch(`/api/farm?search=${encodeURIComponent(keyword)}`);
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(typeof data?.error === 'string' ? data.error : siteCopy("site.components.farm.farmclient.bf4cedf76a4e"));
        setSearchResults(Array.isArray(data?.data) ? (data.data as FarmSearchResult[]) : []);
      } catch {
        setSearchResults([]);
      } finally {
        setSearching(false);
      }
    }, 260);
    return () => window.clearTimeout(timer);
  }, [farmSearch, friendModalOpen, companionTab, siteCopy]);

  const plotsByIndex = useMemo(() => {
    const map = new Map(viewDashboard.plots.map((plot) => [plot.plotIndex, plot]));
    return Array.from({ length: MAX_PLOTS }, (_, idx) => {
      const plotIndex = idx + 1;
      return { plotIndex, unlocked: plotIndex <= viewDashboard.summary.unlockedPlots, plot: map.get(plotIndex) ?? null };
    });
  }, [viewDashboard.plots, viewDashboard.summary.unlockedPlots]);

  const plotCards = useMemo<PlotCard[]>(() => {
    return plotsByIndex.map(({ plotIndex, unlocked, plot }) => {
      const status: PlotStatus = unlocked ? plot?.status ?? 'EMPTY' : 'LOCKED';
      const seedMeta = plot?.seedType ? viewDashboard.seeds.find((seed) => seed.code === plot.seedType) ?? null : null;
      const title = !unlocked ? siteCopy("site.components.farm.farmclient.33d2b3e5ecd1") : status === 'EMPTY' ? siteCopy("site.components.farm.farmclient.cb557c76d00d") : siteCopy.text(seedMeta?.name, "site.lib.farmconfig") ?? siteCopy("site.components.farm.farmclient.1cfaa4c6ddcf");
      const subtitle = !unlocked
        ? siteCopy("site.components.farm.farmclient.f24746b0a4d7")
        : status === 'EMPTY'
          ? viewDashboard.owner.isSelf
            ? currentSeed
              ? siteCopy("site.components.farm.farmclient.83923844cdae", { value1: String(siteCopy.text(currentSeed.name, "site.lib.farmconfig")) })
              : siteCopy("site.components.farm.farmclient.db9561acbb35")
            : siteCopy("site.components.farm.farmclient.52844c319230")
          : status === 'READY'
            ? viewDashboard.owner.isSelf
              ? siteCopy("site.components.farm.farmclient.7c030da282cd")
              : plot?.canSteal
                ? siteCopy("site.components.farm.farmclient.8eadeb65cbd5")
                : siteCopy("site.components.farm.farmclient.d373a894e6b4")
            : viewDashboard.owner.isSelf
              ? `${siteCopy.text(stageLabelMap[plot?.growthStage ?? 'SPROUT'], "site.components.farm.farmclient")} · ${formatRemaining(plot?.remainingSeconds ?? 0)}`
              : siteCopy("site.components.farm.farmclient.f195da5bd283", { value1: String(siteCopy.text(stageLabelMap[plot?.growthStage ?? 'SPROUT'], "site.components.farm.farmclient")), value2: String(formatRemaining(plot?.remainingSeconds ?? 0)) });
      const tooltipLines = !unlocked
        ? [siteCopy("site.components.farm.farmclient.e0c1a2f2fba3"), homeDashboard.summary.nextPlotCost ? siteCopy("site.components.farm.farmclient.53dfb6af4e44", { value1: String(formatAmount(homeDashboard.summary.nextPlotCost)) }) : siteCopy("site.components.farm.farmclient.07bd6ba6b527")]
        : status === 'EMPTY'
          ? [viewDashboard.owner.isSelf ? siteCopy("site.components.farm.farmclient.3d8c023c951c", { value1: String(siteCopy.text(currentSeed?.name, "site.lib.farmconfig") ?? siteCopy("site.components.farm.farmclient.53e2db70167f")) }) : siteCopy("site.components.farm.farmclient.c457f0c3833c"), viewDashboard.owner.isSelf ? siteCopy("site.components.farm.farmclient.54c22e9bed51") : siteCopy("site.components.farm.farmclient.4b4f3e601cf3")]
          : status === 'READY'
            ? [viewDashboard.owner.isSelf ? siteCopy("site.components.farm.farmclient.d81ff9aa3579") : plot?.canSteal ? siteCopy("site.components.farm.farmclient.48e5deb1198b") : siteCopy("site.components.farm.farmclient.c54caff2a1cb"), seedMeta ? siteCopy("site.components.farm.farmclient.fb4ff3c1cb3c", { value1: String(formatAmount(seedMeta.minYieldCoins)), value2: String(formatAmount(seedMeta.maxYieldCoins)) }) : siteCopy("site.components.farm.farmclient.522264e4b202")]
            : [viewDashboard.owner.isSelf ? siteCopy("site.components.farm.farmclient.03901da73215", { value1: String(formatRemaining(plot?.remainingSeconds ?? 0)) }) : siteCopy("site.components.farm.farmclient.3d195ae77c8e", { value1: String(formatRemaining(plot?.remainingSeconds ?? 0)) }), siteCopy("site.components.farm.farmclient.b0529a50f8d4", { value1: String(Math.round((plot?.progressRatio ?? 0) * 100)) })];
      const highlight = !unlocked ? 'locked' : status === 'EMPTY' ? 'idle' : status === 'READY' ? 'ready' : 'growing';
      return { plotIndex, unlocked, plot, status, seedMeta, title, subtitle, tooltipLines, highlight };
    });
  }, [plotsByIndex, viewDashboard.seeds, viewDashboard.owner.isSelf, currentSeed, homeDashboard.summary.nextPlotCost, siteCopy, formatRemaining]);

  const activePlot = plotCards.find((entry) => entry.plotIndex === activePlotIndex) ?? null;
  const plotPolygons = useMemo(
    () =>
      plotCards.map((entry) => {
        const row = Math.floor((entry.plotIndex - 1) / 4);
        const col = (entry.plotIndex - 1) % 4;
        return {
          plotIndex: entry.plotIndex,
          points: buildCellPolygon(row, col),
          unlocked: entry.unlocked,
          status: entry.status,
          active: activePlotIndex === entry.plotIndex,
          hover: hoveredPlotIndex === entry.plotIndex,
        };
      }),
    [plotCards, activePlotIndex, hoveredPlotIndex],
  );
  const activePlotPreview = activePlot ? getPlotAsset(activePlot) : null;
  const activePlotBase = activePlot ? getPlotBaseAsset(activePlot) : null;
  const activeDebugPoint = lockedDebugPoint ?? hoverDebugPoint;
  const nextLevelProgress = homeDashboard.summary.nextLevelExperience && homeDashboard.summary.nextLevelExperience > 0
    ? Math.min(100, (homeDashboard.summary.experience / homeDashboard.summary.nextLevelExperience) * 100)
    : 100;

  const copyDebugPoint = async () => {
    if (!activeDebugPoint || typeof navigator === 'undefined' || !navigator.clipboard?.writeText) return;
    const payload = [
      `sceneX=${activeDebugPoint.sceneX.toFixed(1)}`,
      `sceneY=${activeDebugPoint.sceneY.toFixed(1)}`,
      activeDebugPoint.overlayX != null ? `overlayX=${activeDebugPoint.overlayX.toFixed(1)}` : 'overlayX=outside',
      activeDebugPoint.overlayY != null ? `overlayY=${activeDebugPoint.overlayY.toFixed(1)}` : 'overlayY=outside',
    ].join(', ');
    await navigator.clipboard.writeText(payload);
    setDebugCopied(siteCopy("site.components.farm.farmclient.c514939265ad"));
    window.setTimeout(() => setDebugCopied(null), 1200);
  };
  const pushFloatingReward = (text: string, variant: FloatingReward['variant']) => {
    const id = Date.now() + Math.floor(Math.random() * 1000);
    setFloatingRewards((current) => [...current, { id, text, variant }]);
    window.setTimeout(() => {
      setFloatingRewards((current) => current.filter((item) => item.id !== id));
    }, 1600);
  };

  const pushSceneBurst = (plotIndex: number, variant: SceneBurst['variant']) => {
    const id = Date.now() + Math.floor(Math.random() * 1000);
    setSceneBursts((current) => [...current, { id, plotIndex, variant }]);
    window.setTimeout(() => {
      setSceneBursts((current) => current.filter((item) => item.id !== id));
    }, 1200);
  };

  const pushHarvestTransition = (entry: PlotCard) => {
    const preview = getPlotAsset(entry);
    const id = Date.now() + Math.floor(Math.random() * 1000);
    setHarvestTransitions((current) => [
      ...current.filter((item) => item.plotIndex !== entry.plotIndex),
      { id, plotIndex: entry.plotIndex, previousAsset: preview.asset ?? FARM_SCENE_ASSETS.plotEmpty, previousClassName: preview.className },
    ]);
    window.setTimeout(() => {
      setHarvestTransitions((current) => current.filter((item) => item.id !== id));
    }, 850);
  };

  const pushPlantTransition = (plotIndex: number, asset: string) => {
    const id = Date.now() + Math.floor(Math.random() * 1000);
    setPlantTransitions((current) => [
      ...current.filter((item) => item.plotIndex !== plotIndex),
      { id, plotIndex, asset },
    ]);
    window.setTimeout(() => {
      setPlantTransitions((current) => current.filter((item) => item.id !== id));
    }, 900);
  };

  const loadTargetFarm = async (targetDiscordId?: string) => {
    setLoadingKey(targetDiscordId ? 'visit-farm' : 'visit-home');
    setError(null);
    setMessage(null);
    try {
      const url = targetDiscordId ? `/api/farm?targetDiscordId=${encodeURIComponent(targetDiscordId)}` : '/api/farm';
      const res = await fetch(url);
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(typeof data?.error === 'string' ? data.error : siteCopy("site.components.farm.farmclient.ee7d8654d583"));
      const dashboard = data.dashboard as FarmDashboard;
      setViewDashboard(dashboard);
      setActivePlotIndex(null);
      if (!targetDiscordId) setHomeDashboard(dashboard);
      setActiveDrawer('none');
      setFriendModalOpen(false);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setLoadingKey(null);
    }
  };

  const runAction = async (
    action: string,
    payload: Record<string, unknown>,
    key: string,
    options?: { entry?: PlotCard; seed?: FarmDashboard['seeds'][number] | null },
  ) => {
    setLoadingKey(key);
    setError(null);
    setMessage(null);
    try {
      const res = await fetch('/api/farm', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action, ...payload }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(typeof data?.error === 'string' ? data.error : siteCopy("site.components.farm.farmclient.0c3b4cf7aa25"));
      if (data?.viewerDashboard) setHomeDashboard(data.viewerDashboard as FarmDashboard);
      if (data?.dashboard) {
        const dashboard = data.dashboard as FarmDashboard;
        setViewDashboard(dashboard);
        if (dashboard.owner.discordUserId === homeDashboard.owner.discordUserId && !data?.viewerDashboard) {
          setHomeDashboard(dashboard);
        }
      }
      if (action === 'plant' && options?.seed && typeof payload.plotIndex === 'number') {
        pushFloatingReward(siteCopy("site.components.farm.farmclient.8d8003194f1c", { value1: String(siteCopy.text(options.seed.name, "site.lib.farmconfig")) }), 'plant');
        pushSceneBurst(payload.plotIndex, 'plant');
        pushPlantTransition(payload.plotIndex, FARM_CROP_ASSETS[options.seed.code].SPROUT);
        setActionResult({
          title: siteCopy("site.components.farm.farmclient.9d225164488a"),
          description: siteCopy("site.components.farm.farmclient.e0432599cddf", { value1: String(siteCopy.text(options.seed.name, "site.lib.farmconfig")), value2: String(payload.plotIndex) }),
          accent: 'green',
          asset: FARM_CROP_ASSETS[options.seed.code].SPROUT,
          badge: siteCopy("site.components.farm.farmclient.dace736c32a6"),
          detailLines: [
            siteCopy("site.components.farm.farmclient.a5f6cfa0ac78", { value1: String(getFarmSeedDurationLabel(options.seed.durationMinutes)) }),
            siteCopy("site.components.farm.farmclient.9aaf756a4877", { value1: String(formatAmount(options.seed.minYieldCoins)), value2: String(formatAmount(options.seed.maxYieldCoins)) }),
            siteCopy("site.components.farm.farmclient.77f2b583d06d", { value1: String(options.seed.experience) }),
          ],
        });
      }
      if (action === 'harvest' && data?.result?.harvestCoins) {
        pushFloatingReward(siteCopy("site.components.farm.farmclient.448e59ddc1c1", { value1: String(formatAmount(data.result.harvestCoins)) }), 'gold');
        if (options?.entry) pushHarvestTransition(options.entry);
        if (typeof payload.plotIndex === 'number') pushSceneBurst(payload.plotIndex, 'harvest');
        setActionResult({
          title: siteCopy("site.components.farm.farmclient.d6378176866f"),
          description: data.result.stolenCoins !== '0.00'
            ? siteCopy("site.components.farm.farmclient.ad45be38b867", { value1: String(formatAmount(data.result.harvestCoins)), value2: String(formatAmount(data.result.stolenCoins)) })
            : siteCopy("site.components.farm.farmclient.0bc0491c5f46", { value1: String(formatAmount(data.result.harvestCoins)) }),
          accent: 'gold',
          asset: options?.entry?.seedMeta ? FARM_CROP_ASSETS[options.entry.seedMeta.code].READY : FARM_SCENE_ASSETS.plotHarvested,
          badge: siteCopy("site.components.farm.farmclient.6bd35afb2dba"),
          detailLines: [
            siteCopy("site.components.farm.farmclient.46fe7dbb8310", { value1: String(payload.plotIndex) }),
            data.result.stolenCoins !== '0.00' ? siteCopy("site.components.farm.farmclient.cdee3186c79e", { value1: String(formatAmount(data.result.stolenCoins)) }) : siteCopy("site.components.farm.farmclient.bd544217e69e"),
            siteCopy("site.components.farm.farmclient.916d679426b5", { value1: String(formatAmount((data?.viewerDashboard ?? data?.dashboard)?.summary?.coins ?? homeDashboard.summary.coins)) }),
          ],
        });
      }
      if (action === 'steal' && data?.result?.stolenCoins) {
        pushFloatingReward(siteCopy("site.components.farm.farmclient.0ac5cd88ba6f", { value1: String(formatAmount(data.result.stolenCoins)) }), 'steal');
        if (typeof payload.plotIndex === 'number') pushSceneBurst(payload.plotIndex, 'steal');
        setActionResult({
          title: siteCopy("site.components.farm.farmclient.b4e7731fac19"),
          description: siteCopy("site.components.farm.farmclient.af827eed9db0", { value1: String(viewDashboard.owner.displayName), value2: String(payload.plotIndex), value3: String(formatAmount(data.result.stolenCoins)) }),
          accent: 'orange',
          asset: options?.entry?.seedMeta ? FARM_CROP_ASSETS[options.entry.seedMeta.code].READY : FARM_SCENE_ASSETS.plotHarvested,
          badge: siteCopy("site.components.farm.farmclient.e241b20dffbd"),
          detailLines: [
            siteCopy("site.components.farm.farmclient.5cc5397bedf2", { value1: String(payload.plotIndex) }),
            siteCopy("site.components.farm.farmclient.7c7926aedff0", { value1: String(formatAmount(data.result.stolenCoins)) }),
            siteCopy("site.components.farm.farmclient.ff89b1cda6fc", { value1: String(formatAmount(data?.viewerDashboard?.summary?.coins ?? homeDashboard.summary.coins)) }),
          ],
        });
      }
      setMessage(typeof data?.message === 'string' ? data.message : siteCopy("site.components.farm.farmclient.38de25e52295"));
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setLoadingKey(null);
    }
  };

  const plotActionLabel = (entry: PlotCard) => {
    if (!entry.unlocked) return homeDashboard.summary.nextPlotCost ? siteCopy("site.components.farm.farmclient.8c576c5c2576", { value1: String(formatAmount(homeDashboard.summary.nextPlotCost)) }) : siteCopy("site.components.farm.farmclient.9254338c3bf9");
    if (entry.status === 'EMPTY') return currentSeed?.name ? siteCopy("site.components.farm.farmclient.08c20fd0c7e1", { value1: String(siteCopy.text(currentSeed.name, "site.lib.farmconfig")) }) : siteCopy("site.components.farm.farmclient.4fb6d3456a9b");
    if (entry.status === 'READY' && viewDashboard.owner.isSelf) return siteCopy("site.components.farm.farmclient.347a21d50ad9");
    if (entry.status === 'READY' && !viewDashboard.owner.isSelf) return entry.plot?.canSteal ? siteCopy("site.components.farm.farmclient.b949dd7ad210") : siteCopy("site.components.farm.farmclient.9d70d449dde0");
    return entry.plot ? siteCopy("site.components.farm.farmclient.44ee810161fa", { value1: String(formatRemaining(entry.plot.remainingSeconds)) }) : siteCopy("site.components.farm.farmclient.935eb4251ab9");
  };

  const performPlotAction = (entry: PlotCard) => {
    if (!entry.unlocked) {
      if (viewDashboard.owner.isSelf && homeDashboard.summary.nextPlotCost) runAction('expand', {}, 'expand');
      return;
    }
    if (entry.status === 'EMPTY' && viewDashboard.owner.isSelf && currentSeed) {
      runAction('plant', { plotIndex: entry.plotIndex, seedType: currentSeed.code }, `plant:${entry.plotIndex}`, { entry, seed: currentSeed });
      return;
    }
    if (entry.status === 'READY' && viewDashboard.owner.isSelf) {
      runAction('harvest', { plotIndex: entry.plotIndex }, `harvest:${entry.plotIndex}`, { entry });
      return;
    }
    if (entry.status === 'READY' && !viewDashboard.owner.isSelf && entry.plot?.canSteal) {
      runAction('steal', { targetDiscordId: viewDashboard.owner.discordUserId, plotIndex: entry.plotIndex }, `steal:${entry.plotIndex}`, { entry });
    }
  };

  const renderCompanionCards = (items: FarmCompanionEntry[], emptyMessage: string) => {
    if (companionsLoading) {
      return <p className="rounded-2xl border border-dashed border-[#d7bc83]/40 bg-[#fff8e8] p-4 text-sm text-[#816032]"><SiteText copyKey="site.components.farm.farmclient.4927a53bcc88" /></p>;
    }
    if (items.length === 0) {
      return <p className="rounded-2xl border border-dashed border-[#d7bc83]/40 bg-[#fff8e8] p-4 text-sm text-[#816032]">{emptyMessage}</p>;
    }

    return (
      <div className="grid gap-3 sm:grid-cols-2">
        {items.map((item) => (
          <button
            key={item.discordUserId}
            type="button"
            disabled={loadingKey === 'visit-farm'}
            onClick={() => loadTargetFarm(item.discordUserId)}
            className="group overflow-hidden rounded-[26px] border border-[#d8bf87]/35 bg-[linear-gradient(180deg,_rgba(255,252,245,0.98),_rgba(249,239,214,0.98))] text-left transition hover:-translate-y-0.5 hover:border-[#d39a24]/50 hover:shadow-[0_18px_34px_rgba(101,66,20,0.14)] disabled:cursor-not-allowed disabled:opacity-60"
          >
            <div className="relative h-28 overflow-hidden border-b border-[#e7d4ab]/55 bg-[linear-gradient(180deg,_rgba(250,233,182,0.68),_rgba(214,183,109,0.18))]">
              {item.mpUrl ? (
                <Image src={item.mpUrl} alt={item.displayName} fill className="object-cover transition duration-300 group-hover:scale-[1.04]" />
              ) : (
                <div className="absolute inset-0 bg-[radial-gradient(circle_at_top,_#fff3c7,_#dfbf78_58%,_#a67a2f_100%)]" />
              )}
              <div className="absolute inset-0 bg-[linear-gradient(180deg,_rgba(131,33,22,0.02),_rgba(59,20,13,0.66))]" />
              <div className="absolute inset-x-0 top-0 h-10 bg-[linear-gradient(180deg,_rgba(255,243,202,0.55),_transparent)]" />
              <div className="absolute left-4 top-4 flex h-12 w-12 items-center justify-center rounded-full border border-white/40 bg-[linear-gradient(180deg,_rgba(255,248,228,0.92),_rgba(248,224,161,0.9))] text-lg font-semibold text-[#7d5716] shadow-[0_10px_18px_rgba(31,17,5,0.16)]">
                {item.displayName.trim().charAt(0) || siteCopy("site.components.farm.farmclient.cf662fc92a5b")}
              </div>
              <span className="absolute right-4 top-4 rounded-full border border-white/36 bg-[rgba(86,21,13,0.62)] px-3 py-1 text-[10px] uppercase tracking-[0.22em] text-[#ffe3a6]">
                {item.peiwanId ? `#${item.peiwanId}` : siteCopy("site.components.farm.farmclient.bfb8273f7ab9")}
              </span>
              <div className="absolute bottom-3 left-4 flex flex-wrap gap-2">
                <span className={`rounded-full border px-2.5 py-1 text-[10px] font-semibold uppercase tracking-[0.18em] ${getCompanionStatusTone(item.isOnline)}`}>
                  {item.isOnline ? siteCopy("site.components.farm.farmclient.0373ff923114") : siteCopy("site.components.farm.farmclient.211357d22f4d")}
                </span>
                <span className={`rounded-full border px-2.5 py-1 text-[10px] font-semibold uppercase tracking-[0.18em] ${
                  item.stealablePlots > 0
                    ? 'border-amber-200/70 bg-amber-50/95 text-amber-700'
                    : 'border-stone-300/70 bg-stone-100/95 text-stone-500'
                }`}>
                  {item.stealablePlots > 0 ? siteCopy("site.components.farm.farmclient.ad8921f86dd3", { value1: String(item.stealablePlots) }) : siteCopy("site.components.farm.farmclient.051a4eebc81a")}
                </span>
              </div>
            </div>
            <div className="flex items-center justify-between gap-3 px-4 py-4">
              <div className="min-w-0 flex-1">
                <p className="truncate text-base font-semibold tracking-[0.04em] text-[#35210a]">{item.displayName}</p>
                <p className="mt-1 truncate text-xs text-[#8b6a2c]">{item.discordUserId}</p>
                <div className="mt-2 flex flex-wrap items-center gap-2 text-[11px] text-[#7e6134]">
                  <span className="rounded-full border border-[#dfc48b]/45 bg-[#fff6e2] px-2 py-1 tracking-[0.14em]">{item.label}</span>
                  <span><SiteText copyKey="site.components.farm.farmclient.736cfd4510ba" />{formatVisitTime(item.lastTouchedAt)}</span>
                </div>
              </div>
              <span className="rounded-full border border-[#d2ad54]/40 px-3 py-1 text-[11px] uppercase tracking-[0.24em] text-[#8f6806]"><SiteText copyKey="site.components.farm.farmclient.e44ddb6f2014" /></span>
            </div>
          </button>
        ))}
      </div>
    );
  };

  const drawerTitle = activeDrawer === 'none' ? '' : siteCopy.text(drawerMeta[activeDrawer].label, "site.components.farm.farmclient");

  const handleScenePointerMove = (event: React.PointerEvent<HTMLElement>) => {
    if (!debugEnabled) return;
    const rect = event.currentTarget.getBoundingClientRect();
    setHoverDebugPoint(toSceneDebugPoint(event.clientX, event.clientY, rect));
  };

  const handleScenePointerLeave = () => {
    if (!debugEnabled) return;
    setHoverDebugPoint(null);
  };

  const handleSceneClickCapture = (event: React.MouseEvent<HTMLElement>) => {
    if (!debugEnabled || !event.shiftKey) return;
    const rect = event.currentTarget.getBoundingClientRect();
    setLockedDebugPoint(toSceneDebugPoint(event.clientX, event.clientY, rect));
    event.preventDefault();
    event.stopPropagation();
  };

  return (
    <div className="min-h-screen bg-[radial-gradient(circle_at_top,_#fff9e4,_#f4e6bf_28%,_#a9bf7f_74%,_#7f8d52_100%)] text-[#2f1d09]">
      <style jsx global>{`
        @keyframes farmFloatUp {
          0% { opacity: 0; transform: translate3d(-50%, 8px, 0) scale(0.92); }
          15% { opacity: 1; }
          100% { opacity: 0; transform: translate3d(-50%, -56px, 0) scale(1.05); }
        }
        @keyframes farmGlow {
          0%, 100% { filter: drop-shadow(0 0 0 rgba(255, 222, 109, 0.1)); }
          50% { filter: drop-shadow(0 0 16px rgba(255, 222, 109, 0.72)); }
        }
        @keyframes farmBurstRing {
          0% { opacity: 0.95; transform: scale(0.45); }
          100% { opacity: 0; transform: scale(1.5); }
        }
        @keyframes farmSpark {
          0% { opacity: 0; transform: translateY(0) scale(0.8); }
          15% { opacity: 1; }
          100% { opacity: 0; transform: translateY(-22px) scale(1.18); }
        }
        @keyframes farmStealBurst {
          0% { opacity: 0.95; transform: translate(-50%, -50%) scale(0.7) rotate(-18deg); }
          100% { opacity: 0; transform: translate(-50%, -50%) scale(1.3) rotate(18deg); }
        }
        @keyframes farmHarvestCropOut {
          0% { opacity: 1; transform: translateY(0) scale(1); }
          100% { opacity: 0; transform: translateY(-20px) scale(1.08); }
        }
        @keyframes farmHarvestFieldReset {
          0% { opacity: 0; transform: scale(0.82); }
          35% { opacity: 1; transform: scale(1); }
          100% { opacity: 0; transform: scale(1.06); }
        }
        @keyframes farmPlotBob {
          0%, 100% { transform: translateY(0); }
          50% { transform: translateY(-2px); }
        }
        @keyframes farmCloudDrift {
          0%, 100% { transform: translateX(0); }
          50% { transform: translateX(16px); }
        }
        @keyframes farmWindmillSpin {
          from { transform: rotate(0deg); }
          to { transform: rotate(360deg); }
        }
        @keyframes farmButterflyFloat {
          0%, 100% { transform: translate3d(0, 0, 0) rotate(-4deg); }
          25% { transform: translate3d(12px, -10px, 0) rotate(6deg); }
          50% { transform: translate3d(22px, 2px, 0) rotate(-2deg); }
          75% { transform: translate3d(8px, 10px, 0) rotate(4deg); }
        }
        @keyframes farmPlantBurst {
          0% { opacity: 0.95; transform: translate(-50%, -50%) scale(0.55); }
          100% { opacity: 0; transform: translate(-50%, -50%) scale(1.38); }
        }
        @keyframes farmResultCardIn {
          0% { opacity: 0; transform: translateY(18px) scale(0.94); }
          100% { opacity: 1; transform: translateY(0) scale(1); }
        }
        @keyframes farmRippleFloat {
          0% { opacity: 0.34; transform: scale(0.86); }
          50% { opacity: 0.18; transform: scale(1); }
          100% { opacity: 0.04; transform: scale(1.12); }
        }
        @keyframes farmLightPulse {
          0%, 100% { opacity: 0.18; transform: scale(0.94); }
          50% { opacity: 0.36; transform: scale(1.08); }
        }
        @keyframes farmLeafDrift {
          0% { opacity: 0; transform: translate3d(0, -8px, 0) rotate(0deg); }
          15% { opacity: 0.7; }
          100% { opacity: 0; transform: translate3d(42px, 68px, 0) rotate(115deg); }
        }
      `}</style>

      <div className="relative h-dvh w-screen overflow-hidden bg-[linear-gradient(180deg,_#f3e0b8_0%,_#d6c17f_18%,_#91b957_54%,_#6f9137_100%)]">
        <div className="pointer-events-none absolute inset-0">
          <div className="absolute inset-x-0 top-0 h-[34%] bg-[radial-gradient(circle_at_50%_12%,_rgba(255,248,228,0.96),_rgba(255,248,228,0.16)_48%,_transparent_70%)]" />
          <div className="absolute left-[-8%] top-[10%] h-[46%] w-[28%] rounded-[50%] bg-[radial-gradient(circle,_rgba(143,52,34,0.2),_rgba(143,52,34,0.02)_68%,_transparent_74%)] blur-3xl" />
          <div className="absolute right-[-10%] top-[8%] h-[44%] w-[30%] rounded-[50%] bg-[radial-gradient(circle,_rgba(214,169,86,0.22),_rgba(214,169,86,0.03)_68%,_transparent_74%)] blur-3xl" />
          <div className="absolute inset-x-[6%] bottom-[-8%] h-[34%] rounded-[50%] bg-[radial-gradient(circle,_rgba(94,121,84,0.46),_rgba(94,121,84,0.08)_62%,_transparent_76%)] blur-2xl" />
          <div className="absolute inset-x-[10%] bottom-[4%] h-[8px] rounded-full bg-[linear-gradient(90deg,_transparent,_rgba(255,239,194,0.55),_transparent)] blur-md" />
          <div className="absolute inset-0 bg-[linear-gradient(180deg,_rgba(61,27,12,0.06),_transparent_22%,_transparent_78%,_rgba(37,19,8,0.18))]" />
        </div>
        <section
          id="farm-scene"
          className="absolute left-1/2 top-1/2 overflow-hidden rounded-[18px] border-[5px] border-[#7b4f1c] bg-[#d7c078] shadow-[0_0_0_6px_rgba(255,241,190,0.38)_inset,0_30px_80px_rgba(55,23,11,0.28)]"
          style={{
            width: `${SCENE_BASE_WIDTH}px`,
            height: `${SCENE_BASE_HEIGHT}px`,
            transform: `translate(-50%, -50%) scale(${sceneScale})`,
            transformOrigin: 'center center',
          }}
          onPointerMove={handleScenePointerMove}
          onPointerLeave={handleScenePointerLeave}
          onClickCapture={handleSceneClickCapture}
        >
          <div className="pointer-events-none absolute inset-[8px] rounded-[10px] border-[2px] border-[#ffeeb7]/42" />
          <div className="pointer-events-none absolute -left-[8%] top-[16%] h-[62%] w-[16%] rounded-[50%] bg-[radial-gradient(circle,_rgba(130,41,28,0.18),_rgba(130,41,28,0.02)_68%,_transparent_74%)] blur-2xl" />
          <div className="pointer-events-none absolute -right-[8%] top-[18%] h-[60%] w-[16%] rounded-[50%] bg-[radial-gradient(circle,_rgba(220,181,92,0.2),_rgba(220,181,92,0.02)_68%,_transparent_74%)] blur-2xl" />
          <Image src={publicFarmArt(FARM_SCENE_ASSETS.manorBase)} alt={siteCopy("site.components.farm.farmclient.22a03b9975b6")} fill priority unoptimized className="pointer-events-none absolute inset-0 h-full w-full object-cover" />
          <div className="pointer-events-none absolute inset-x-0 top-0 h-36 bg-[linear-gradient(180deg,_rgba(127,20,17,0.38),_rgba(127,20,17,0.06),_transparent)]" />
          <div className="pointer-events-none absolute inset-x-0 top-0 h-[44%] bg-[radial-gradient(circle_at_50%_8%,_rgba(255,248,224,0.88),_rgba(255,248,224,0.12)_46%,_transparent_62%)]" />
          <div className="pointer-events-none absolute inset-x-[12%] bottom-[5%] h-[26%] rounded-[50%] bg-[radial-gradient(circle,_rgba(245,223,159,0.14),_rgba(245,223,159,0.01)_72%,_transparent_76%)]" />
          <Image src={publicFarmArt(FARM_SCENE_ASSETS.butterfly)} alt="" width={58} height={58} className="pointer-events-none absolute left-[34%] top-[26%] w-[58px] opacity-90 [animation:farmButterflyFloat_7s_ease-in-out_infinite]" />
          <Image src={publicFarmArt(FARM_SCENE_ASSETS.butterfly)} alt="" width={52} height={52} className="pointer-events-none absolute left-[62%] top-[34%] w-[52px] opacity-85 [animation:farmButterflyFloat_8.5s_ease-in-out_infinite_reverse]" />
          <div className="pointer-events-none absolute inset-0">
            <div className="absolute left-[17%] top-[31%] h-16 w-24 rounded-full border border-[#d8f8ff]/45 [animation:farmRippleFloat_6.5s_ease-in-out_infinite]" />
            <div className="absolute left-[21%] top-[33%] h-12 w-20 rounded-full border border-[#e7fbff]/42 [animation:farmRippleFloat_7.2s_ease-in-out_infinite_reverse]" />
            <div className="absolute left-[48%] top-[22%] h-14 w-14 rounded-full bg-[radial-gradient(circle,_rgba(255,243,192,0.24),_rgba(255,243,192,0.02)_68%)] [animation:farmLightPulse_5.8s_ease-in-out_infinite]" />
            <div className="absolute left-[64%] top-[28%] h-12 w-12 rounded-full bg-[radial-gradient(circle,_rgba(255,244,204,0.18),_rgba(255,244,204,0.02)_68%)] [animation:farmLightPulse_6.6s_ease-in-out_infinite_reverse]" />
            <div className="absolute left-[39%] top-[19%] h-4 w-3 rounded-[80%_20%_75%_25%] bg-[linear-gradient(180deg,_rgba(180,91,55,0.86),_rgba(120,51,26,0.86))] [animation:farmLeafDrift_8.5s_linear_infinite]" />
            <div className="absolute left-[58%] top-[17%] h-4 w-3 rounded-[30%_80%_25%_75%] bg-[linear-gradient(180deg,_rgba(214,141,71,0.82),_rgba(141,84,28,0.82))] [animation:farmLeafDrift_10s_linear_infinite_reverse]" />
            <div className="absolute left-[74%] top-[24%] h-3.5 w-3 rounded-[70%_30%_70%_30%] bg-[linear-gradient(180deg,_rgba(168,89,42,0.8),_rgba(110,56,20,0.8))] [animation:farmLeafDrift_9.2s_linear_infinite]" />
          </div>
          <div className="pointer-events-none absolute inset-x-[14%] bottom-[4.5%] h-[2px] bg-[linear-gradient(90deg,_transparent,_rgba(255,235,183,0.45),_transparent)]" />

          <div className="relative z-10 h-full">
            <div className="absolute left-[24px] top-[20px] z-20 w-[252px] rounded-[10px] border-[4px] border-[#7a4a18] bg-[#fff4d0] px-4 py-4 text-[#6d4d1a] shadow-[0_6px_0_#c8943f,0_16px_28px_rgba(116,80,21,0.16)]">
              <p className="text-[10px] uppercase tracking-[0.2em] text-[#aa7d1e]"><SiteText copyKey="site.components.farm.farmclient.87eecd840bdb" /></p>
              <div className="mt-2 flex items-center gap-2">
                <h1 className="text-[30px] font-black tracking-[0.03em] text-[#7a4117]"><SiteText copyKey="site.components.farm.farmclient.8de7bf03ae7c" /></h1>
                <span className="rounded-[8px] border-[2px] border-[#d7a85f] bg-[#fff8e1] px-3 py-1 text-[10px] font-black tracking-[0.06em] text-[#9a6d16]">
                  {isVisiting ? siteCopy("site.components.farm.farmclient.bf51c580bd87", { value1: String(viewDashboard.owner.displayName) }) : siteCopy("site.components.farm.farmclient.da6aedb67f6e")}
                </span>
              </div>
              <div className="mt-4 grid grid-cols-2 gap-2">
                <MetricChip label={siteCopy("site.components.farm.farmclient.337717173807")} value={`Lv.${homeDashboard.summary.level}`} icon="⭐" />
                <MetricChip label={siteCopy("site.components.farm.farmclient.61f608b0d90e")} value={formatAmount(homeDashboard.summary.coins)} icon="🪙" />
                <MetricChip label={siteCopy("site.components.farm.farmclient.b3e2659e5f12")} value={formatAmount(homeDashboard.summary.loyaltyPoints)} icon="🎟️" />
                <MetricChip label={siteCopy("site.components.farm.farmclient.51cc55073eb6")} value={`¥ ${formatAmount(homeDashboard.summary.totalBalance)}`} icon="💰" />
              </div>
              <div className="mt-3 rounded-[8px] border-[3px] border-[#d4a25e] bg-[#fff8de] px-3 py-3 shadow-[inset_0_2px_0_rgba(255,255,255,0.78)]">
                <div className="flex items-center justify-between text-[10px] font-black uppercase tracking-[0.1em] text-[#9d7521]">
                  <span><SiteText copyKey="site.components.farm.farmclient.ecc6d0173601" /></span>
                  <span>{viewDashboard.summary.unlockedPlots}/{MAX_PLOTS}</span>
                </div>
                <div className="mt-2 h-3 overflow-hidden rounded-[4px] border border-[#8b5c1f] bg-[#d6b56b] p-[1px]">
                  <div className="h-full rounded-[2px] bg-[linear-gradient(90deg,_#ca8618,_#ffe06f)] transition-all duration-500" style={{ width: `${nextLevelProgress}%` }} />
                </div>
                <div className="mt-3 flex items-center justify-between text-xs text-[#79551f]">
                  <span>{currentSeed ? siteCopy("site.components.farm.farmclient.a69c11e6f9c8", { value1: String(siteCopy.text(currentSeed.name, "site.lib.farmconfig")) }) : siteCopy("site.components.farm.farmclient.2ac3e9a135a7")}</span>
                  <span>{homeDashboard.summary.nextPlotCost ? siteCopy("site.components.farm.farmclient.b9f28dbbc9c9", { value1: String(formatAmount(homeDashboard.summary.nextPlotCost)) }) : siteCopy("site.components.farm.farmclient.e16545b22687")}</span>
                </div>
              </div>
            </div>

            <div className="absolute left-1/2 top-[18px] z-20 -translate-x-1/2">
              <div className="flex items-start gap-3 rounded-[10px] border-[4px] border-[#7a4d1a] bg-[#fff0c7] px-4 py-3 shadow-[0_5px_0_#ca9a47,0_16px_28px_rgba(111,76,20,0.16)]">
                <TopStripButton icon="🧭" label={siteCopy("site.components.farm.farmclient.dd9beca883d7")} active={friendModalOpen} onClick={() => setFriendModalOpen(true)} />
                <TopStripButton icon="🌱" label={siteCopy("site.components.farm.farmclient.07bcbf7b987f")} active={bottomDockOpen && bagDrawerOpen} onClick={toggleSeedTray} muted={isVisiting} />
                <TopStripButton icon="💰" label={siteCopy("site.components.farm.farmclient.d2f864b529ff")} active={activeDrawer === 'exchange'} onClick={() => setActiveDrawer((current) => (current === 'exchange' ? 'none' : 'exchange'))} muted={isVisiting} />
                <TopStripButton icon="📜" label={siteCopy("site.components.farm.farmclient.6593f7a1d5b7")} active={activeDrawer === 'logs'} onClick={() => setActiveDrawer((current) => (current === 'logs' ? 'none' : 'logs'))} muted={isVisiting} />
              </div>
            </div>

            <div className="absolute right-[28px] top-[32px] z-20 flex items-center gap-2">
              {isVisiting ? (
                <button
                  type="button"
                  disabled={loadingKey === 'visit-home'}
                  onClick={() => loadTargetFarm()}
                  className="rounded-[8px] border-[3px] border-[#7b4d18] bg-[#fff2cc] px-5 py-3 text-xs font-black tracking-[0.08em] text-[#7b5a20] shadow-[0_4px_0_#c7943c,0_14px_24px_rgba(110,78,24,0.14)] transition hover:-translate-y-0.5 hover:brightness-105 disabled:cursor-not-allowed disabled:opacity-60"
                >
                  {loadingKey === 'visit-home' ? siteCopy("site.components.farm.farmclient.3e5529ca2856") : siteCopy("site.components.farm.farmclient.e4cdfb4318f9")}
                </button>
              ) : null}
              <Link href="/profile" className="rounded-[8px] border-[3px] border-[#7b4d18] bg-[#fff2cc] px-5 py-3 text-xs font-black tracking-[0.08em] text-[#7b5a20] shadow-[0_4px_0_#c7943c,0_14px_24px_rgba(110,78,24,0.14)] transition hover:-translate-y-0.5 hover:brightness-105">
                返回个人主页
              </Link>
            </div>

            {isVisiting ? (
              <div className="absolute left-1/2 top-[120px] z-20 w-[360px] -translate-x-1/2 rounded-[10px] border-[4px] border-[#7b4c19] bg-[#fff0c8] px-5 py-3 text-center text-[#7d5c22] shadow-[0_4px_0_#c8953d,0_14px_28px_rgba(111,76,20,0.14)]">
                <p className="text-[10px] uppercase tracking-[0.14em] text-[#a67a1d]"><SiteText copyKey="site.components.farm.farmclient.d7a336bc9e27" /></p>
                <p className="mt-1 text-sm font-black tracking-[0.04em]"><SiteText copyKey="site.components.farm.farmclient.b57626eaf117" />{viewDashboard.owner.displayName}</p>
              </div>
            ) : null}

            {(message || error) && (
              <div className={`absolute left-1/2 top-[150px] z-20 w-[420px] -translate-x-1/2 rounded-[18px] border px-4 py-3 text-sm shadow-[0_12px_24px_rgba(94,67,20,0.1)] ${error ? 'border-rose-200/80 bg-rose-50/92 text-rose-700' : 'border-emerald-200/80 bg-emerald-50/92 text-emerald-700'}`}>{error ?? message}</div>
            )}

            {debugEnabled ? (
              <>
                <div className="absolute left-[34px] top-[244px] z-30 w-[320px] rounded-[24px] border border-[#f0d39a]/45 bg-[linear-gradient(180deg,_rgba(57,31,11,0.94),_rgba(30,17,7,0.94))] px-4 py-4 text-[#ffe7b2] shadow-[0_16px_34px_rgba(14,8,3,0.28)] backdrop-blur-sm">
                  <div className="flex items-start justify-between gap-3">
                    <div>
                      <p className="text-[10px] uppercase tracking-[0.3em] text-[#f0ce84]"><SiteText copyKey="site.components.farm.farmclient.8285054bf7b3" /></p>
                      <h3 className="mt-1 text-base font-semibold tracking-[0.08em] text-[#fff1cb]"><SiteText copyKey="site.components.farm.farmclient.4244bfce7a80" /></h3>
                    </div>
                    <button
                      type="button"
                      onClick={() => setDebugEnabled(false)}
                      className="rounded-full border border-[#f0d39a]/24 px-3 py-1 text-[10px] uppercase tracking-[0.2em] text-[#ffe1a0] transition hover:bg-white/10"
                    >
                      关闭
                    </button>
                  </div>
                  <div className="mt-3 space-y-2 text-sm leading-6">
                    <p><SiteText copyKey="site.components.farm.farmclient.a7a5f6f554c2" />{activeDebugPoint ? `${activeDebugPoint.sceneX.toFixed(1)}, ${activeDebugPoint.sceneY.toFixed(1)}` : siteCopy("site.components.farm.farmclient.4f6e6aff80ca")}</p>
                    <p><SiteText copyKey="site.components.farm.farmclient.7d47e19e0d47" />{activeDebugPoint?.overlayX != null && activeDebugPoint?.overlayY != null ? `${activeDebugPoint.overlayX.toFixed(1)}, ${activeDebugPoint.overlayY.toFixed(1)}` : siteCopy("site.components.farm.farmclient.415511d04c15")}</p>
                    <p className="text-xs text-[#eed9ab]/78"><SiteText copyKey="site.components.farm.farmclient.56e52cf18551" /></p>
                  </div>
                  <div className="mt-4 flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => void copyDebugPoint()}
                      disabled={!activeDebugPoint}
                      className="rounded-full border border-[#f0d39a]/28 bg-white/10 px-3 py-2 text-[11px] font-semibold uppercase tracking-[0.18em] text-[#ffe3a6] transition hover:bg-white/16 disabled:cursor-not-allowed disabled:opacity-50"
                    >
                      复制坐标
                    </button>
                    <button
                      type="button"
                      onClick={() => setLockedDebugPoint(null)}
                      className="rounded-full border border-[#f0d39a]/18 px-3 py-2 text-[11px] uppercase tracking-[0.18em] text-[#f0d39a] transition hover:bg-white/8"
                    >
                      清除锁定
                    </button>
                    {debugCopied ? <span className="text-[11px] text-[#ffe3a6]">{debugCopied}</span> : null}
                  </div>
                </div>
                {activeDebugPoint ? (
                  <div
                    className="pointer-events-none absolute z-30"
                    style={{
                      left: `${activeDebugPoint.sceneX}px`,
                      top: `${activeDebugPoint.sceneY}px`,
                      transform: 'translate(-50%, -50%)',
                    }}
                  >
                    <div className="relative h-5 w-5">
                      <div className="absolute inset-0 rounded-full border border-[#fff3c7]/85 bg-[radial-gradient(circle,_rgba(255,219,120,0.5),_rgba(255,219,120,0.06)_70%)]" />
                      <div className="absolute left-1/2 top-0 h-full w-px -translate-x-1/2 bg-[#fff0ba]/80" />
                      <div className="absolute left-0 top-1/2 h-px w-full -translate-y-1/2 bg-[#fff0ba]/80" />
                    </div>
                  </div>
                ) : null}
              </>
            ) : null}

            <div className="absolute inset-0">
                  <div className="pointer-events-none absolute inset-0 z-[1]">
                    <Image
                      src={publicFarmArt(FARM_SCENE_ASSETS.fieldSurface)}
                      alt=""
                      fill
                      className="object-cover opacity-100"
                    />
                    <Image
                      src={publicFarmArt(FARM_SCENE_ASSETS.fieldRim)}
                      alt=""
                      fill
                      className="object-cover opacity-100"
                    />
                  </div>
                  <div className="pointer-events-none absolute inset-0 z-[2]">
                    <svg viewBox={`0 0 ${SCENE_BASE_WIDTH} ${SCENE_BASE_HEIGHT}`} className="h-full w-full overflow-visible">
                      <defs>
                        <filter id="farmCellShadow" x="-10%" y="-10%" width="120%" height="120%">
                          <feDropShadow dx="0" dy="4" stdDeviation="4" floodColor="rgba(88,56,16,0.10)" />
                        </filter>
                        <clipPath id="farmFieldStateClip">
                          <path d={FIELD_OUTER_PATH} />
                        </clipPath>
                        <linearGradient id="farmCellUnlockedFill" x1="0%" y1="0%" x2="100%" y2="100%">
                          <stop offset="0%" stopColor="rgba(206,156,74,0.30)" />
                          <stop offset="55%" stopColor="rgba(167,117,49,0.18)" />
                          <stop offset="100%" stopColor="rgba(126,84,31,0.20)" />
                        </linearGradient>
                        <linearGradient id="farmCellGrowingFill" x1="0%" y1="0%" x2="100%" y2="100%">
                          <stop offset="0%" stopColor="rgba(195,148,68,0.26)" />
                          <stop offset="55%" stopColor="rgba(158,109,43,0.16)" />
                          <stop offset="100%" stopColor="rgba(116,78,28,0.18)" />
                        </linearGradient>
                        <linearGradient id="farmCellReadyFill" x1="0%" y1="0%" x2="100%" y2="100%">
                          <stop offset="0%" stopColor="rgba(214,162,76,0.34)" />
                          <stop offset="55%" stopColor="rgba(170,118,47,0.22)" />
                          <stop offset="100%" stopColor="rgba(130,86,31,0.24)" />
                        </linearGradient>
                        <linearGradient id="farmCellLockedFill" x1="0%" y1="0%" x2="100%" y2="100%">
                          <stop offset="0%" stopColor="rgba(137,186,79,0.38)" />
                          <stop offset="55%" stopColor="rgba(113,164,63,0.28)" />
                          <stop offset="100%" stopColor="rgba(89,138,43,0.34)" />
                        </linearGradient>
                      </defs>
                      <g clipPath="url(#farmFieldStateClip)">
                        {plotPolygons.map((cell) => {
                          const visualPoints = insetPolygon(cell.points, 0.94);
                          const fill = !cell.unlocked
                            ? 'url(#farmCellLockedFill)'
                            : cell.status === 'READY'
                              ? 'url(#farmCellReadyFill)'
                              : cell.status === 'GROWING'
                                ? 'url(#farmCellGrowingFill)'
                                : 'url(#farmCellUnlockedFill)';
                          const stroke = cell.active || cell.hover
                            ? (!cell.unlocked ? 'rgba(96,138,47,0.20)' : 'rgba(207,148,55,0.24)')
                            : 'none';
                          const strokeWidth = cell.active || cell.hover ? 1.8 : 0;
                          const [p0, p1, p2, p3] = visualPoints;
                          const roundedPath = roundedQuadPath(visualPoints, 9);
                          const bevelTopLeft = `${p3[0]},${p3[1]} ${p0[0]},${p0[1]} ${p1[0]},${p1[1]}`;
                          const bevelBottomRight = `${p1[0]},${p1[1]} ${p2[0]},${p2[1]} ${p3[0]},${p3[1]}`;
                          return (
                            <g key={`cell-${cell.plotIndex}`} filter="url(#farmCellShadow)">
                              <path
                                d={roundedPath}
                                fill={fill}
                                stroke={stroke}
                                strokeWidth={strokeWidth}
                                strokeLinejoin="round"
                              />
                              <polyline
                                points={bevelTopLeft}
                                fill="none"
                                stroke={!cell.unlocked ? 'rgba(225,255,214,0.08)' : 'rgba(255,232,182,0.08)'}
                                strokeWidth={1.2}
                                strokeLinecap="round"
                                strokeLinejoin="round"
                              />
                              <polyline
                                points={bevelBottomRight}
                                fill="none"
                                stroke={!cell.unlocked ? 'rgba(56,95,27,0.08)' : 'rgba(93,60,24,0.08)'}
                                strokeWidth={1.2}
                                strokeLinecap="round"
                                strokeLinejoin="round"
                              />
                            </g>
                          );
                        })}
                      </g>
                    </svg>
                  </div>

                {debugEnabled ? (
                  <div className="pointer-events-none absolute inset-0 z-[3] opacity-45">
                    <svg viewBox={`0 0 ${SCENE_BASE_WIDTH} ${SCENE_BASE_HEIGHT}`} className="h-full w-full overflow-visible">
                      <g strokeLinecap="round" fill="none">
                        {FIELD_GUIDE_ROWS.map((line, index) => (
                          <path
                            key={`row-${index}`}
                            d={`M${line.from[0]} ${line.from[1]} L${line.to[0]} ${line.to[1]}`}
                            stroke={line.boundary ? 'rgba(121,74,24,0.44)' : 'rgba(110,63,17,0.28)'}
                            strokeWidth={line.boundary ? 3.4 : 2.4}
                          />
                        ))}
                        {FIELD_GUIDE_COLS.map((line, index) => (
                          <path
                            key={`col-${index}`}
                            d={`M${line.from[0]} ${line.from[1]} L${line.to[0]} ${line.to[1]}`}
                            stroke={line.boundary ? 'rgba(121,74,24,0.44)' : 'rgba(110,63,17,0.28)'}
                            strokeWidth={line.boundary ? 3.4 : 2.4}
                          />
                        ))}
                      </g>
                    </svg>
                  </div>
                ) : null}
                {plotCards.map((entry) => {
                  const scene = plotScenePositions[entry.plotIndex];
                  const preview = getPlotAsset(entry);
                  const harvestTransition = harvestTransitions.find((item) => item.plotIndex === entry.plotIndex) ?? null;
                  const plantTransition = plantTransitions.find((item) => item.plotIndex === entry.plotIndex) ?? null;
                  const actionKey = entry.status === 'EMPTY' ? `plant:${entry.plotIndex}` : entry.status === 'READY' && viewDashboard.owner.isSelf ? `harvest:${entry.plotIndex}` : `steal:${entry.plotIndex}`;
                  const loading = loadingKey === actionKey || (!entry.unlocked && loadingKey === 'expand');
                  const tooltipVisible = hoveredPlotIndex === entry.plotIndex;
                  return (
                    <div key={entry.plotIndex} className="absolute" style={{ left: scene.left, top: scene.top, zIndex: scene.depth * 10 + 10, transform: 'translate(-50%, -50%)' }}>
                      <div className="group relative">
                        <button
                          type="button"
                          onMouseEnter={() => setHoveredPlotIndex(entry.plotIndex)}
                          onMouseLeave={() => setHoveredPlotIndex((current) => (current === entry.plotIndex ? null : current))}
                          onFocus={() => setHoveredPlotIndex(entry.plotIndex)}
                          onBlur={() => setHoveredPlotIndex((current) => (current === entry.plotIndex ? null : current))}
                          onClick={() => setActivePlotIndex(entry.plotIndex)}
                          className={`relative flex h-[72px] w-[88px] items-end justify-center px-1 pb-1 transition duration-200 hover:-translate-y-0.5 hover:scale-[1.01] sm:h-[80px] sm:w-[96px] ${entry.highlight === 'ready' ? 'animate-[farmPlotBob_2.2s_ease-in-out_infinite] hover:brightness-105' : 'hover:brightness-105'} ${entry.highlight === 'locked' ? 'opacity-62 saturate-[0.74]' : 'opacity-100 saturate-[1.02]'}`}
                        >
                          <div className={`pointer-events-none absolute inset-0 ${entry.highlight === 'ready' ? 'bg-[radial-gradient(circle_at_50%_52%,_rgba(255,224,138,0.18),_rgba(255,224,138,0.02)_68%,_transparent_76%)]' : entry.highlight === 'growing' ? 'bg-[radial-gradient(circle_at_50%_52%,_rgba(245,215,140,0.12),_rgba(245,215,140,0.01)_68%,_transparent_76%)]' : 'bg-transparent'}`} />
                          {(tooltipVisible || activePlotIndex === entry.plotIndex) ? (
                            <div className="pointer-events-none absolute inset-x-[12%] -top-4 flex justify-center">
                              <div className="relative h-8 w-8 sm:h-9 sm:w-9">
                                <Image src={publicFarmArt(FARM_SCENE_ASSETS.woodSign)} alt="" fill className="object-contain drop-shadow-[0_4px_6px_rgba(0,0,0,0.16)]" />
                                <span className="absolute inset-x-0 top-[28%] text-center text-[9px] font-black tracking-[0.16em] text-[#583514] sm:text-[10px]">{String(entry.plotIndex).padStart(2, '0')}</span>
                              </div>
                            </div>
                          ) : null}
                          {entry.status === 'READY' ? <span className="absolute right-0 top-0 rounded-full border border-[#ffe8b6]/38 bg-[linear-gradient(180deg,_rgba(255,227,153,0.94),_rgba(243,186,62,0.94))] px-1.5 py-0.5 text-[9px] font-semibold uppercase tracking-[0.16em] text-[#684108]"><SiteText copyKey="site.components.farm.farmclient.c2e3ac47f4a3" /></span> : null}
                          {entry.status === 'READY' && !viewDashboard.owner.isSelf && !entry.plot?.canSteal ? <span className="absolute left-1/2 top-0 -translate-x-1/2 rounded-full border border-[#ffd9b3]/32 bg-[linear-gradient(180deg,_rgba(131,63,23,0.94),_rgba(89,38,12,0.94))] px-1.5 py-0.5 text-[9px] font-semibold uppercase tracking-[0.16em] text-[#ffe6c9]"><SiteText copyKey="site.components.farm.farmclient.746dd89a5c4e" /></span> : null}
                          <div className="relative flex h-[58px] w-[58px] items-end justify-center sm:h-[64px] sm:w-[64px]">
                            {entry.status === 'READY' ? <div className={`absolute inset-1 rounded-full ${viewDashboard.owner.isSelf ? 'bg-[radial-gradient(circle,_rgba(255,224,138,0.56),_rgba(255,224,138,0.06)_70%)]' : 'bg-[radial-gradient(circle,_rgba(255,174,120,0.42),_rgba(255,174,120,0.05)_70%)]'} animate-pulse`} /> : null}
                            {harvestTransition ? (
                              <>
                                <div className="absolute inset-0">
                                  <Image src={publicFarmArt(FARM_SCENE_ASSETS.plotHarvested)} alt="" fill className="object-contain opacity-0 scale-[0.82]" style={{ animation: 'farmHarvestFieldReset 0.8s ease-out forwards' }} />
                                </div>
                                <div className="absolute inset-0">
                                  <Image
                                    src={publicFarmArt(harvestTransition.previousAsset)}
                                    alt={entry.title}
                                    fill
                                    className={`object-contain ${harvestTransition.previousClassName}`}
                                    style={{ animation: 'farmHarvestCropOut 0.78s ease-out forwards' }}
                                  />
                                </div>
                              </>
                            ) : null}
                            {plantTransition ? (
                              <>
                                <div className="absolute inset-0 rounded-full bg-[radial-gradient(circle,_rgba(188,255,165,0.38),_rgba(188,255,165,0.02)_72%)] opacity-0" style={{ animation: 'farmPlantBurst 0.9s ease-out forwards' }} />
                                <div className="absolute inset-0">
                                  <Image src={publicFarmArt(plantTransition.asset)} alt="" fill className="object-contain opacity-0 scale-[0.45]" style={{ animation: 'farmHarvestFieldReset 0.75s ease-out forwards' }} />
                                </div>
                              </>
                            ) : null}
                            {preview.asset ? <Image src={publicFarmArt(preview.asset)} alt={entry.title} fill className={`object-contain ${preview.className}`} /> : null}
                          </div>
                        </button>
                        <div className={`pointer-events-none absolute bottom-[calc(100%+14px)] left-1/2 w-52 -translate-x-1/2 rounded-[20px] border border-[#e4ca8f]/40 bg-[linear-gradient(180deg,_rgba(52,29,9,0.94),_rgba(31,16,6,0.94))] px-4 py-3 text-left text-[#fff3d1] shadow-[0_18px_36px_rgba(17,9,3,0.28)] transition ${tooltipVisible ? 'translate-y-0 opacity-100' : 'translate-y-2 opacity-0'}`}>
                          <p className="text-xs uppercase tracking-[0.28em] text-[#f0ce84]"><SiteText copyKey="site.components.farm.farmclient.5e16b35d3051" />{entry.plotIndex}</p>
                          <p className="mt-2 text-base font-semibold tracking-[0.04em]">{entry.title}</p>
                          <p className="mt-1 text-sm text-[#ffe6b0]">{entry.subtitle}</p>
                          <div className="mt-3 space-y-1 text-xs leading-5 text-[#edd8aa]">{entry.tooltipLines.map((line) => <p key={line}>{line}</p>)}</div>
                          <div className="mt-3 rounded-full border border-white/12 bg-white/6 px-3 py-2 text-[11px] uppercase tracking-[0.22em] text-[#f4d17b]">{loading ? siteCopy("site.components.farm.farmclient.d3d21191f32e") : plotActionLabel(entry)}</div>
                        </div>
                      </div>
                    </div>
                  );
                })}
                {sceneBursts.map((burst) => {
                  const scene = plotScenePositions[burst.plotIndex];
                  return (
                    <div key={burst.id} className="pointer-events-none absolute" style={{ left: scene.left, top: scene.top, zIndex: scene.depth * 10 + 5, transform: 'translate(-50%, -50%)' }}>
                      {burst.variant === 'harvest' ? (
                        <div className="relative h-36 w-36">
                          <div className="absolute inset-0 rounded-full border-2 border-[#ffe097] opacity-0" style={{ animation: 'farmBurstRing 1s ease-out forwards' }} />
                          <div className="absolute inset-3 rounded-full border border-[#ffd264] opacity-0" style={{ animation: 'farmBurstRing 1s ease-out 0.08s forwards' }} />
                          <span className="absolute left-1/2 top-[18%] -translate-x-1/2 text-3xl text-[#fff1a9]" style={{ animation: 'farmSpark 1s ease-out forwards' }}>✦</span>
                          <span className="absolute left-[26%] top-[36%] text-xl text-[#ffe08b]" style={{ animation: 'farmSpark 0.95s ease-out 0.08s forwards' }}>✦</span>
                          <span className="absolute right-[22%] top-[38%] text-2xl text-[#ffe08b]" style={{ animation: 'farmSpark 1s ease-out 0.12s forwards' }}>✦</span>
                        </div>
                      ) : burst.variant === 'steal' ? (
                        <div className="relative h-32 w-32">
                          <div className="absolute left-1/2 top-1/2 h-2 w-20 -translate-x-1/2 -translate-y-1/2 rounded-full bg-[linear-gradient(90deg,_rgba(255,220,180,0.1),_rgba(255,220,180,0.95),_rgba(255,220,180,0.1))]" style={{ animation: 'farmStealBurst 0.9s ease-out forwards' }} />
                          <div className="absolute left-1/2 top-1/2 h-2 w-20 rounded-full bg-[linear-gradient(90deg,_rgba(255,171,112,0.1),_rgba(255,171,112,0.95),_rgba(255,171,112,0.1))]" style={{ animation: 'farmStealBurst 0.9s ease-out 0.08s forwards', transform: 'translate(-50%, -50%) rotate(-40deg)' }} />
                          <span className="absolute left-1/2 top-[18%] -translate-x-1/2 text-2xl text-[#ffd3b0]" style={{ animation: 'farmSpark 0.9s ease-out forwards' }}>✦</span>
                        </div>
                      ) : (
                        <div className="relative h-32 w-32">
                          <div className="absolute left-1/2 top-1/2 h-24 w-24 -translate-x-1/2 -translate-y-1/2 rounded-full border border-[#d8ffb4]/65 opacity-0" style={{ animation: 'farmPlantBurst 0.9s ease-out forwards' }} />
                          <span className="absolute left-[28%] top-[26%] text-2xl text-[#b6ef83]" style={{ animation: 'farmSpark 0.95s ease-out forwards' }}>✦</span>
                          <span className="absolute right-[22%] top-[34%] text-xl text-[#d4ffb1]" style={{ animation: 'farmSpark 0.95s ease-out 0.08s forwards' }}>✦</span>
                          <span className="absolute left-1/2 top-[18%] -translate-x-1/2 text-3xl text-[#f1ffca]" style={{ animation: 'farmSpark 0.95s ease-out 0.12s forwards' }}>✦</span>
                        </div>
                      )}
                    </div>
                  );
                })}
                {bottomDockOpen ? (
                  <div className="pointer-events-none absolute inset-x-[16%] bottom-[4%] z-0 h-[16%] rounded-[50%] border border-white/10 bg-[radial-gradient(circle,_rgba(248,228,161,0.18),_rgba(248,228,161,0.02)_72%,_transparent_76%)]" />
                ) : null}
              </div>

            {!isVisiting && bottomDockOpen && bagDrawerOpen ? (
              <div className="absolute left-1/2 bottom-[148px] z-20 w-[612px] -translate-x-1/2 rounded-[10px] border-[4px] border-[#7a4b18] bg-[#fff2ce] px-5 py-4 shadow-[0_5px_0_#cb9a48,0_22px_40px_rgba(105,74,22,0.18)]">
                <div className="flex items-center justify-between gap-4">
                  <div>
                    <p className="text-[10px] uppercase tracking-[0.14em] text-[#a9791b]"><SiteText copyKey="site.components.farm.farmclient.bae7ed8c1fa6" /></p>
                    <p className="mt-1 text-sm text-[#73511b]"><SiteText copyKey="site.components.farm.farmclient.064663ba9124" /></p>
                  </div>
                  <div className="flex items-center gap-2">
                    <button type="button" disabled={visibleSeedPage === 0} onClick={() => setSeedPage((current) => Math.max(0, current - 1))} className="rounded-[8px] border-[3px] border-[#7b4b18] bg-[#fff8df] px-3 py-2 text-xs font-black tracking-[0.08em] text-[#8d6713] shadow-[0_3px_0_#d0a057] transition hover:brightness-105 disabled:opacity-40">‹</button>
                    <span className="text-[11px] uppercase tracking-[0.12em] text-[#9f7420]">{visibleSeedPage + 1}/{totalSeedPages}</span>
                    <button type="button" disabled={visibleSeedPage >= totalSeedPages - 1} onClick={() => setSeedPage((current) => Math.min(totalSeedPages - 1, current + 1))} className="rounded-[8px] border-[3px] border-[#7b4b18] bg-[#fff8df] px-3 py-2 text-xs font-black tracking-[0.08em] text-[#8d6713] shadow-[0_3px_0_#d0a057] transition hover:brightness-105 disabled:opacity-40">›</button>
                  </div>
                </div>
                <div className="mt-4 flex items-center justify-center gap-4">
                  {pagedSeeds.map((seed) => {
                    const rarity = getSeedRarity(seed);
                    const selected = seed.code === selectedSeed;
                    return (
                      <button key={seed.code} type="button" disabled={!seed.unlocked} title={siteCopy.text(seed.name, "site.lib.farmconfig")} aria-label={siteCopy.text(seed.name, "site.lib.farmconfig")} onClick={() => setSelectedSeed(seed.code)} className={`group relative flex h-[96px] w-[96px] items-center justify-center rounded-[10px] border-[3px] transition ${selected ? 'border-[#7a3f15] bg-[#ffd86d] shadow-[0_4px_0_#b87521,0_18px_28px_rgba(105,74,22,0.18)]' : seed.unlocked ? `${rarity.border} ${rarity.glow} bg-[#fff7dc] hover:border-[#efca78]/70 shadow-[0_4px_0_#d8b06d]` : 'border-dashed border-[#e2c48d]/35 bg-white/20 opacity-45'}`}>
                        <span className="absolute inset-[5px] rounded-[6px] border border-[#fff7dc]/75" />
                        {seed.unlocked ? <span className={`absolute right-2 top-2 rounded-full border px-1.5 py-0.5 text-[9px] font-semibold tracking-[0.14em] ${rarity.badge}`}>{siteCopy.text(rarity.label, "site.components.farm.farmclient")}</span> : null}
                        <div className="relative h-12 w-12"><Image src={publicFarmArt(FARM_CROP_ASSETS[seed.code].READY)} alt={siteCopy.text(seed.name, "site.lib.farmconfig")} fill className="object-contain" /></div>
                        <span className="absolute bottom-2 left-1/2 -translate-x-1/2 text-[10px] font-semibold tracking-[0.16em] text-[#775722]">{siteCopy.text(seed.name, "site.lib.farmconfig")}</span>
                        {!seed.unlocked ? <span className="absolute inset-0 flex items-center justify-center rounded-[26px] bg-[rgba(92,66,26,0.26)] text-xs font-semibold text-[#7c5b24]"><SiteText copyKey="site.components.farm.farmclient.99f42451a1ce" />{seed.unlockLevel}</span> : null}
                        {selected ? <span className="absolute -right-1 -top-1 h-3.5 w-3.5 rounded-full bg-[#fff0a4] shadow-[0_0_12px_rgba(255,240,164,0.9)]" /> : null}
                      </button>
                    );
                  })}
                </div>
              </div>
            ) : null}

            <div className="absolute left-1/2 bottom-[22px] z-20 -translate-x-1/2">
              <div className="flex flex-col items-center gap-3">
                {bottomDockOpen ? (
                  <div className="flex items-end gap-4 rounded-[12px] border-[4px] border-[#6e4316] bg-[#8f5a22] px-6 py-4 shadow-[0_6px_0_#56300d,0_22px_40px_rgba(43,24,7,0.28)]">
                    <div className="flex min-w-[196px] items-center gap-3 rounded-[10px] border-[3px] border-[#e2c27f]/45 bg-[#6d4317] px-4 py-3 text-[#fff2cb]">
                      <div className="relative flex h-14 w-14 shrink-0 items-center justify-center rounded-[8px] border-[3px] border-[#7b4c18] bg-[#fff4d2] shadow-[0_3px_0_#c8943f]">
                        {currentSeed ? <Image src={publicFarmArt(FARM_CROP_ASSETS[currentSeed.code].READY)} alt={siteCopy.text(currentSeed.name, "site.lib.farmconfig")} fill className="object-contain p-2" /> : <span className="text-2xl">🌱</span>}
                      </div>
                      <div>
                        <p className="text-[10px] uppercase tracking-[0.12em] text-[#f4d38a]"><SiteText copyKey="site.components.farm.farmclient.f85473d9f29d" /></p>
                        <p className="mt-1 text-sm font-black tracking-[0.04em]">{currentSeed ? siteCopy.text(currentSeed.name, "site.lib.farmconfig") : siteCopy("site.components.farm.farmclient.53e2db70167f")}</p>
                        <p className="mt-1 text-[11px] text-[#f7e6bb]/78">{isVisiting ? siteCopy("site.components.farm.farmclient.1a427f0ea798") : siteCopy("site.components.farm.farmclient.a1b9c609eedf")}</p>
                      </div>
                    </div>

                    <div className="flex items-end gap-3">
                      <ToolButton icon="🌱" label={siteCopy("site.components.farm.farmclient.07bcbf7b987f")} active={bagDrawerOpen} onClick={toggleSeedTray} muted={isVisiting} />
                      <ToolButton icon="💰" label={siteCopy("site.components.farm.farmclient.d2f864b529ff")} active={activeDrawer === 'exchange'} onClick={() => !isVisiting && setActiveDrawer((current) => (current === 'exchange' ? 'none' : 'exchange'))} muted={isVisiting} />
                      <ToolButton icon="📜" label={siteCopy("site.components.farm.farmclient.4de50894b8c1")} active={activeDrawer === 'logs'} onClick={() => !isVisiting && setActiveDrawer((current) => (current === 'logs' ? 'none' : 'logs'))} muted={isVisiting} />
                      <ToolButton icon="🧭" label={siteCopy("site.components.farm.farmclient.dd9beca883d7")} active={friendModalOpen} onClick={() => setFriendModalOpen(true)} />
                      {isVisiting ? (
                        <button
                          type="button"
                          onClick={() => loadTargetFarm()}
                          className="group relative flex h-[88px] w-[92px] flex-col items-center justify-center gap-1 rounded-[10px] border-[3px] border-[#7a4f1c] bg-[#fff1c7] px-2 py-3 text-[#7a5c23] shadow-[0_4px_0_#c48e39] transition hover:-translate-y-0.5 hover:border-[#efcc77]/80 hover:brightness-105"
                        >
                          <span className="absolute inset-[5px] rounded-[6px] border border-[#fff7db]/70" />
                          <span className="flex h-11 w-11 items-center justify-center rounded-[8px] border-[2px] border-[#8a5818] bg-[#fff8df] text-[24px] shadow-[inset_0_2px_0_rgba(255,255,255,0.75)]">🏡</span>
                          <span className="text-[11px] font-black tracking-[0.06em]"><SiteText copyKey="site.components.farm.farmclient.09b0def32249" /></span>
                        </button>
                      ) : (
                        <Link href="/profile" className="group relative flex h-[88px] w-[92px] flex-col items-center justify-center gap-1 rounded-[10px] border-[3px] border-[#7a4f1c] bg-[#fff1c7] px-2 py-3 text-[#7a5c23] shadow-[0_4px_0_#c48e39] transition hover:-translate-y-0.5 hover:border-[#efcc77]/80 hover:brightness-105">
                          <span className="absolute inset-[5px] rounded-[6px] border border-[#fff7db]/70" />
                          <span className="flex h-11 w-11 items-center justify-center rounded-[8px] border-[2px] border-[#8a5818] bg-[#fff8df] text-[24px] shadow-[inset_0_2px_0_rgba(255,255,255,0.75)]">👤</span>
                          <span className="text-[11px] font-black tracking-[0.06em]"><SiteText copyKey="site.components.farm.farmclient.091197e51660" /></span>
                        </Link>
                      )}
                    </div>
                  </div>
                ) : null}

                <button
                  type="button"
                  onClick={toggleBottomDock}
                  className="group rounded-[10px] border-[4px] border-[#6e4316] bg-[#8f5a22] px-6 py-2.5 text-[11px] font-black tracking-[0.08em] text-[#f6e3b2] shadow-[0_5px_0_#56300d,0_14px_24px_rgba(43,24,7,0.24)] transition hover:-translate-y-0.5 hover:brightness-105"
                >
                  {bottomDockOpen ? siteCopy("site.components.farm.farmclient.2ef750e5d8bb") : siteCopy("site.components.farm.farmclient.08f5ae4059ca")}
                </button>
              </div>
            </div>

            <div className="pointer-events-none absolute inset-0 z-30">
              {floatingRewards.map((item) => <div key={item.id} className={`absolute left-1/2 top-[45%] text-center text-lg font-semibold tracking-[0.08em] ${item.variant === 'gold' ? 'text-[#fff0a1]' : item.variant === 'plant' ? 'text-[#d8ffb4]' : 'text-[#ffd9ae]'}`} style={{ animation: 'farmFloatUp 1.6s ease forwards' }}>{item.text}</div>)}
            </div>
          </div>
        </section>
      </div>

      <OverlayDrawer title={drawerTitle} open={activeDrawer !== 'none'} onClose={() => setActiveDrawer('none')}>
        {activeDrawer === 'seeds' ? (
          <div className="space-y-4">
            {currentSeed ? (
              <div className="rounded-[26px] border border-[#d8bf87]/38 bg-[linear-gradient(145deg,_rgba(255,250,236,0.95),_rgba(252,235,194,0.95))] p-5 shadow-[0_16px_30px_rgba(79,53,19,0.08)]">
                <p className="text-[11px] uppercase tracking-[0.28em] text-[#9c7416]"><SiteText copyKey="site.components.farm.farmclient.7b5be6952c7e" /></p>
                <div className="mt-3 flex items-start gap-4">
                  <div className="relative h-20 w-20 shrink-0"><Image src={publicFarmArt(FARM_CROP_ASSETS[currentSeed.code].READY)} alt={siteCopy.text(currentSeed.name, "site.lib.farmconfig")} fill className="object-contain" /></div>
                  <div>
                    <h3 className="text-2xl font-semibold tracking-[0.05em] text-[#35210a]">{siteCopy.text(currentSeed.name, "site.lib.farmconfig")}</h3>
                    <p className="mt-2 text-sm leading-7 text-[#705529]">{currentSeed.description}</p>
                    <div className="mt-3 grid gap-2 text-sm text-[#60461b] sm:grid-cols-2">
                      <span><SiteText copyKey="site.components.farm.farmclient.f07bae0884a7" />{formatAmount(currentSeed.costCoins)}<SiteText copyKey="site.components.farm.farmclient.044ad9e1ca97" /></span>
                      <span><SiteText copyKey="site.components.farm.farmclient.cf7b9e6cbd7d" />{getFarmSeedDurationLabel(currentSeed.durationMinutes)}</span>
                      <span><SiteText copyKey="site.components.farm.farmclient.a5e29a76057a" />{formatAmount(currentSeed.minYieldCoins)} ~ {formatAmount(currentSeed.maxYieldCoins)}</span>
                      <span><SiteText copyKey="site.components.farm.farmclient.d7bbb35fc66e" />{currentSeed.experience}</span>
                    </div>
                  </div>
                </div>
              </div>
            ) : null}
            <div className="rounded-[26px] border border-[#d8bf87]/38 bg-[linear-gradient(145deg,_rgba(255,250,236,0.95),_rgba(252,235,194,0.95))] p-5 shadow-[0_16px_30px_rgba(79,53,19,0.08)]">
              <div className="flex items-center justify-between gap-3">
                <div>
                  <p className="text-[11px] uppercase tracking-[0.28em] text-[#9c7416]"><SiteText copyKey="site.components.farm.farmclient.fe70876382b5" /></p>
                  <p className="mt-1 text-sm text-[#705529]"><SiteText copyKey="site.components.farm.farmclient.fed92d874d54" /></p>
                </div>
                <div className="flex items-center gap-2">
                  <button type="button" disabled={visibleSeedPage === 0} onClick={() => setSeedPage((current) => Math.max(0, current - 1))} className="rounded-full border border-[#d5b778]/45 bg-white/70 px-3 py-2 text-xs font-semibold tracking-[0.18em] text-[#8e670f] transition hover:bg-white disabled:opacity-40"><SiteText copyKey="site.components.farm.farmclient.c9b9ae7a6144" /></button>
                  <span className="text-xs font-semibold tracking-[0.22em] text-[#8f6806]">{visibleSeedPage + 1}/{totalSeedPages}</span>
                  <button type="button" disabled={visibleSeedPage >= totalSeedPages - 1} onClick={() => setSeedPage((current) => Math.min(totalSeedPages - 1, current + 1))} className="rounded-full border border-[#d5b778]/45 bg-white/70 px-3 py-2 text-xs font-semibold tracking-[0.18em] text-[#8e670f] transition hover:bg-white disabled:opacity-40"><SiteText copyKey="site.components.farm.farmclient.8a8542f69648" /></button>
                </div>
              </div>
              <div className="mt-4 space-y-3">
              {pagedSeeds.map((seed) => {
                const rarity = getSeedRarity(seed);
                const selected = seed.code === selectedSeed;
                return (
                  <button key={seed.code} type="button" disabled={!seed.unlocked} onClick={() => setSelectedSeed(seed.code)} className={`w-full rounded-[26px] border p-4 text-left transition ${selected ? 'border-[#d39916] bg-[linear-gradient(145deg,_#fff3c7,_#ffe19a)] shadow-[0_16px_32px_rgba(211,153,22,0.12)]' : seed.unlocked ? `${rarity.border} ${rarity.glow} bg-white/72 hover:border-[#d39916]/50 hover:bg-[#fff8e7]` : 'border-dashed border-[#cbb68d]/35 bg-[#efe8d7] text-[#9d8e71]'}`}>
                    <div className="flex items-start gap-4">
                      <div className="relative h-16 w-16 shrink-0 rounded-[20px] border border-white/40 bg-[linear-gradient(180deg,_rgba(255,248,234,0.95),_rgba(249,233,194,0.95))] p-2">
                        <Image src={publicFarmArt(FARM_CROP_ASSETS[seed.code].READY)} alt={siteCopy.text(seed.name, "site.lib.farmconfig")} fill className="object-contain p-2" />
                      </div>
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center justify-between gap-3">
                          <p className="text-lg font-semibold tracking-[0.04em]">{siteCopy.text(seed.name, "site.lib.farmconfig")}</p>
                          <div className="flex items-center gap-2">
                            <span className={`rounded-full border px-3 py-1 text-[11px] uppercase tracking-[0.24em] ${rarity.badge}`}>{siteCopy.text(rarity.label, "site.components.farm.farmclient")}</span>
                            <span className="rounded-full border border-[#d2ad54]/40 px-3 py-1 text-[11px] uppercase tracking-[0.24em] text-[#8f6806]"><SiteText copyKey="site.components.farm.farmclient.99f42451a1ce" />{seed.unlockLevel}</span>
                          </div>
                        </div>
                        <p className="mt-1 text-sm text-[#6f5428]">{siteCopy.text(seed.description, "site.lib.farmconfig")}</p>
                        <div className="mt-3 grid grid-cols-2 gap-2 text-sm text-[#654a1c]">
                          <span><SiteText copyKey="site.components.farm.farmclient.f07bae0884a7" />{formatAmount(seed.costCoins)}<SiteText copyKey="site.components.farm.farmclient.044ad9e1ca97" /></span>
                          <span><SiteText copyKey="site.components.farm.farmclient.cf7b9e6cbd7d" />{getFarmSeedDurationLabel(seed.durationMinutes)}</span>
                          <span><SiteText copyKey="site.components.farm.farmclient.a5e29a76057a" />{formatAmount(seed.minYieldCoins)} ~ {formatAmount(seed.maxYieldCoins)}</span>
                          <span><SiteText copyKey="site.components.farm.farmclient.d7bbb35fc66e" />{seed.experience}</span>
                        </div>
                      </div>
                    </div>
                  </button>
                );
              })}
              </div>
            </div>
          </div>
        ) : null}

        {activeDrawer === 'exchange' ? (
          <div className="space-y-4">
            {[
              { title: siteCopy("site.components.farm.farmclient.e51cce800cf2"), hint: siteCopy("site.components.farm.farmclient.bff7904be8e6"), value: balanceAmount, onChange: setBalanceAmount, action: () => runAction('exchange_balance', { amount: balanceAmount }, 'exchange_balance'), loading: 'exchange_balance', button: siteCopy("site.components.farm.farmclient.1f56bd992b74") },
              { title: siteCopy("site.components.farm.farmclient.f27299e70090"), hint: siteCopy("site.components.farm.farmclient.861f53f379cf"), value: pointAmount, onChange: setPointAmount, action: () => runAction('exchange_points', { amount: pointAmount }, 'exchange_points'), loading: 'exchange_points', button: siteCopy("site.components.farm.farmclient.4e2fe50f7fd4") },
              { title: siteCopy("site.components.farm.farmclient.f7569b5652d6"), hint: siteCopy("site.components.farm.farmclient.bba05bc59b0c"), value: coinAmount, onChange: setCoinAmount, action: () => runAction('exchange_coins_to_points', { amount: coinAmount }, 'exchange_coins_to_points'), loading: 'exchange_coins_to_points', button: siteCopy("site.components.farm.farmclient.42a6bb595ff0") },
            ].filter((item) => item.loading !== 'exchange_coins_to_points' || homeDashboard.coinsToPointsEnabled).map((item) => (
              <div key={item.title} className="rounded-[24px] border border-[#d7bc83]/35 bg-white/72 p-4">
                <div className="flex flex-col gap-1"><p className="text-base font-semibold tracking-[0.04em] text-[#38240d]">{item.title}</p><p className="text-sm text-[#7b6131]">{item.hint}</p></div>
                <div className="mt-4 flex flex-col gap-3 sm:flex-row">
                  <input value={item.value} onChange={(event) => item.onChange(event.target.value)} className="flex-1 rounded-full border border-[#d9bf88]/40 bg-[#fffdf7] px-4 py-3 text-sm text-[#38240d] outline-none transition focus:border-[#c98b12]" placeholder={siteCopy("site.components.farm.farmclient.def780a96f1b")} />
                  <button type="button" disabled={loadingKey === item.loading} onClick={item.action} className="rounded-full bg-[linear-gradient(90deg,_#8d5b11,_#bf8113)] px-5 py-3 text-sm font-semibold tracking-[0.14em] text-white transition hover:brightness-105 disabled:cursor-not-allowed disabled:opacity-50">{loadingKey === item.loading ? siteCopy("site.components.farm.farmclient.d3d21191f32e") : item.button}</button>
                </div>
              </div>
            ))}
          </div>
        ) : null}

        {activeDrawer === 'logs' ? (
          <div className="space-y-3">
            {viewDashboard.recentLogs.length > 0 ? viewDashboard.recentLogs.map((log) => (
              <div key={log.id} className="rounded-[22px] border border-[#d8bf87]/28 bg-[linear-gradient(180deg,_rgba(255,252,245,0.94),_rgba(249,239,214,0.94))] p-4 text-sm text-[#6b4f21]">
                <div className="flex flex-wrap items-center justify-between gap-2"><p className="font-semibold tracking-[0.04em] text-[#31200d]">{siteCopy.text(actionLabelMap[log.actionType], "site.components.farm.farmclient") ?? log.actionType}</p><span className="text-xs text-[#98731a]">{new Date(log.createdAt).toLocaleString('zh-CN')}</span></div>
                <div className="mt-3 flex flex-wrap gap-4 text-xs"><span><SiteText copyKey="site.components.farm.farmclient.f34e4daa0ccb" />{formatAmount(log.coinDelta)}</span><span><SiteText copyKey="site.components.farm.farmclient.6da6f86775c0" />{formatAmount(log.pointDelta)}</span><span><SiteText copyKey="site.components.farm.farmclient.1f8064f240f3" />{formatAmount(log.balanceDelta)}</span><span><SiteText copyKey="site.components.farm.farmclient.4952bcad62f5" />{log.expDelta}</span>{log.plotIndex ? <span><SiteText copyKey="site.components.farm.farmclient.5e16b35d3051" />{log.plotIndex}</span> : null}</div>
                {log.note ? <p className="mt-2 text-xs text-[#8b6a2c]">{log.note}</p> : null}
              </div>
            )) : <p className="rounded-2xl border border-dashed border-[#d7bc83]/40 bg-[#fff8e8] p-4 text-sm text-[#816032]"><SiteText copyKey="site.components.farm.farmclient.f525bf813588" /></p>}
          </div>
        ) : null}
      </OverlayDrawer>

      {friendModalOpen ? (
        <div className="fixed inset-0 z-[55] flex items-center justify-center bg-[#1d0f03]/58 px-3 py-6" onClick={() => setFriendModalOpen(false)}>
          <div
            className="relative w-full max-w-[980px] rounded-[38px] border border-[#e8c777]/60 bg-[linear-gradient(180deg,_rgba(255,250,236,0.98),_rgba(245,225,182,0.98))] shadow-[0_28px_70px_rgba(69,18,15,0.28)]"
            onClick={(event) => event.stopPropagation()}
          >
            <button type="button" onClick={() => setFriendModalOpen(false)} className="absolute right-4 top-4 z-10 flex h-11 w-11 items-center justify-center rounded-full border border-[#d8bc83]/45 bg-white/55 text-xl text-[#734d17] transition hover:bg-white/75">×</button>
            <div className="grid gap-6 p-5 sm:p-6 lg:grid-cols-[260px_1fr]">
              <div className="rounded-[30px] border border-[#efcf88]/38 bg-[linear-gradient(180deg,_rgba(122,24,20,0.96),_rgba(74,17,14,0.95))] p-5 text-[#fff5da] shadow-[0_18px_40px_rgba(69,18,15,0.24)]">
                <p className="text-[11px] uppercase tracking-[0.34em] text-[#f4d38a]"><SiteText copyKey="site.components.farm.farmclient.a7c74fc65d8c" /></p>
                <h2 className="mt-2 text-3xl font-semibold tracking-[0.06em]"><SiteText copyKey="site.components.farm.farmclient.dd9beca883d7" /></h2>
                <p className="mt-3 text-sm leading-7 text-[#fcebc2]/86"><SiteText copyKey="site.components.farm.farmclient.11ef9f7c4e9b" /></p>
                <div className="mt-5 space-y-2">
                  <button type="button" onClick={() => setCompanionTab('friends')} className={`w-full rounded-[18px] border px-4 py-3 text-left text-sm font-semibold tracking-[0.12em] transition ${companionTab === 'friends' ? 'border-[#f6cf77]/65 bg-[linear-gradient(90deg,_rgba(246,207,119,0.26),_rgba(255,244,195,0.18))] text-white' : 'border-white/12 bg-white/6 text-[#ffeab7] hover:bg-white/10'}`}><SiteText copyKey="site.components.farm.farmclient.0f1afd780afe" /></button>
                  <button type="button" onClick={() => setCompanionTab('frequent')} className={`w-full rounded-[18px] border px-4 py-3 text-left text-sm font-semibold tracking-[0.12em] transition ${companionTab === 'frequent' ? 'border-[#f6cf77]/65 bg-[linear-gradient(90deg,_rgba(246,207,119,0.26),_rgba(255,244,195,0.18))] text-white' : 'border-white/12 bg-white/6 text-[#ffeab7] hover:bg-white/10'}`}><SiteText copyKey="site.components.farm.farmclient.c3b9aae76aba" /></button>
                  <button type="button" onClick={() => setCompanionTab('search')} className={`w-full rounded-[18px] border px-4 py-3 text-left text-sm font-semibold tracking-[0.12em] transition ${companionTab === 'search' ? 'border-[#f6cf77]/65 bg-[linear-gradient(90deg,_rgba(246,207,119,0.26),_rgba(255,244,195,0.18))] text-white' : 'border-white/12 bg-white/6 text-[#ffeab7] hover:bg-white/10'}`}><SiteText copyKey="site.components.farm.farmclient.c19aeac2f428" /></button>
                </div>
                {isVisiting ? (
                  <button type="button" disabled={loadingKey === 'visit-home'} onClick={() => loadTargetFarm()} className="mt-6 w-full rounded-full border border-[#f5d8a0]/35 bg-white/10 px-4 py-3 text-sm font-semibold tracking-[0.12em] text-[#ffe3a4] transition hover:bg-white/16 disabled:cursor-not-allowed disabled:opacity-50">
                    {loadingKey === 'visit-home' ? siteCopy("site.components.farm.farmclient.3e5529ca2856") : siteCopy("site.components.farm.farmclient.e4cdfb4318f9")}
                  </button>
                ) : null}
              </div>
              <div className="space-y-4">
                {companionTab === 'friends' ? (
                  <div className="rounded-[28px] border border-[#d7bc83]/35 bg-white/72 p-5 shadow-[0_16px_30px_rgba(79,53,19,0.08)]">
                    <div className="flex items-center justify-between gap-3">
                      <div>
                        <p className="text-[11px] uppercase tracking-[0.28em] text-[#9c7416]"><SiteText copyKey="site.components.farm.farmclient.463ec16b909b" /></p>
                        <h3 className="mt-2 text-2xl font-semibold tracking-[0.04em] text-[#38240d]"><SiteText copyKey="site.components.farm.farmclient.0f1afd780afe" /></h3>
                        <p className="mt-1 text-sm text-[#7b6131]"><SiteText copyKey="site.components.farm.farmclient.5f7835978051" /></p>
                      </div>
                      <span className="rounded-full border border-[#dfc48b]/45 bg-[#fff6e2] px-3 py-1 text-[11px] font-semibold uppercase tracking-[0.18em] text-[#8f6806]">{companions.friends.length}<SiteText copyKey="site.components.farm.farmclient.dfdbc1605e63" /></span>
                    </div>
                    <div className="mt-4">{renderCompanionCards(companions.friends, siteCopy("site.components.farm.farmclient.cb078581b60f"))}</div>
                  </div>
                ) : null}

                {companionTab === 'frequent' ? (
                  <div className="rounded-[28px] border border-[#d7bc83]/35 bg-white/72 p-5 shadow-[0_16px_30px_rgba(79,53,19,0.08)]">
                    <div className="flex items-center justify-between gap-3">
                      <div>
                        <p className="text-[11px] uppercase tracking-[0.28em] text-[#9c7416]"><SiteText copyKey="site.components.farm.farmclient.261d0e20de88" /></p>
                        <h3 className="mt-2 text-2xl font-semibold tracking-[0.04em] text-[#38240d]"><SiteText copyKey="site.components.farm.farmclient.c3b9aae76aba" /></h3>
                        <p className="mt-1 text-sm text-[#7b6131]"><SiteText copyKey="site.components.farm.farmclient.0096113d559f" /></p>
                      </div>
                      <div className="flex items-center gap-2">
                        <button type="button" onClick={() => setFrequentVisitSort('count')} className={`rounded-full border px-3 py-1 text-[11px] font-semibold uppercase tracking-[0.18em] ${frequentVisitSort === 'count' ? 'border-[#d39a24]/45 bg-[#fff0c8] text-[#8f6806]' : 'border-[#dfc48b]/45 bg-[#fff6e2] text-[#8f6806]'}`}><SiteText copyKey="site.components.farm.farmclient.f8cb1e3b586d" /></button>
                        <button type="button" onClick={() => setFrequentVisitSort('recent')} className={`rounded-full border px-3 py-1 text-[11px] font-semibold uppercase tracking-[0.18em] ${frequentVisitSort === 'recent' ? 'border-[#d39a24]/45 bg-[#fff0c8] text-[#8f6806]' : 'border-[#dfc48b]/45 bg-[#fff6e2] text-[#8f6806]'}`}><SiteText copyKey="site.components.farm.farmclient.64af5a6f4026" /></button>
                        <span className="rounded-full border border-[#dfc48b]/45 bg-[#fff6e2] px-3 py-1 text-[11px] font-semibold uppercase tracking-[0.18em] text-[#8f6806]">{companions.frequentVisits.length}<SiteText copyKey="site.components.farm.farmclient.92b758824fed" /></span>
                      </div>
                    </div>
                    <div className="mt-4">{renderCompanionCards(sortedFrequentVisits, siteCopy("site.components.farm.farmclient.dbc04130d07a"))}</div>
                  </div>
                ) : null}

                {companionTab === 'search' ? (
                  <div className="rounded-[28px] border border-[#d7bc83]/35 bg-white/72 p-5 shadow-[0_16px_30px_rgba(79,53,19,0.08)]">
                    <div className="flex items-start justify-between gap-3">
                      <div>
                        <p className="text-[11px] uppercase tracking-[0.28em] text-[#9c7416]"><SiteText copyKey="site.components.farm.farmclient.c28b8fbdaafd" /></p>
                        <h3 className="mt-2 text-2xl font-semibold tracking-[0.04em] text-[#38240d]"><SiteText copyKey="site.components.farm.farmclient.c19aeac2f428" /></h3>
                        <p className="mt-1 text-sm text-[#7b6131]"><SiteText copyKey="site.components.farm.farmclient.fe2fecf83991" /></p>
                      </div>
                      <span className="rounded-full border border-[#dfc48b]/45 bg-[#fff6e2] px-3 py-1 text-[11px] font-semibold uppercase tracking-[0.18em] text-[#8f6806]"><SiteText copyKey="site.components.farm.farmclient.a59a5d81f920" /></span>
                    </div>
                    <div className="mt-4 flex flex-col gap-3 sm:flex-row">
                      <input value={farmSearch} onChange={(event) => setFarmSearch(event.target.value)} className="flex-1 rounded-full border border-[#d9bf88]/40 bg-[#fffdf7] px-4 py-3 text-sm text-[#38240d] outline-none transition focus:border-[#c98b12]" placeholder={siteCopy("site.components.farm.farmclient.9b49cca3c40d")} />
                    </div>
                    <div className="mt-4 space-y-3">
                      {searching ? <p className="text-sm text-[#7b6131]"><SiteText copyKey="site.components.farm.farmclient.cc50237edca2" /></p> : null}
                      {!searching && farmSearch.trim() && searchResults.length === 0 ? <p className="rounded-2xl border border-dashed border-[#d7bc83]/40 bg-[#fff8e8] p-4 text-sm text-[#816032]"><SiteText copyKey="site.components.farm.farmclient.3853bd5c971a" /></p> : null}
                      <div className="grid gap-3 sm:grid-cols-2">
                        {searchResults.map((result) => (
                          <button key={result.id} type="button" disabled={loadingKey === 'visit-farm'} onClick={() => loadTargetFarm(result.discordUserId)} className="group overflow-hidden rounded-[26px] border border-[#d8bf87]/35 bg-[linear-gradient(180deg,_rgba(255,252,245,0.98),_rgba(249,239,214,0.98))] text-left transition hover:-translate-y-0.5 hover:border-[#d39a24]/50 hover:shadow-[0_18px_34px_rgba(101,66,20,0.14)] disabled:cursor-not-allowed disabled:opacity-60">
                            <div className="relative h-28 overflow-hidden border-b border-[#e7d4ab]/55 bg-[linear-gradient(180deg,_rgba(250,233,182,0.68),_rgba(214,183,109,0.18))]">
                              {result.mpUrl ? (
                                <Image src={result.mpUrl} alt={result.serverDisplayName} fill className="object-cover transition duration-300 group-hover:scale-[1.04]" />
                              ) : (
                                <div className="absolute inset-0 bg-[radial-gradient(circle_at_top,_#fff3c7,_#dfbf78_58%,_#a67a2f_100%)]" />
                              )}
                              <div className="absolute inset-0 bg-[linear-gradient(180deg,_rgba(131,33,22,0.02),_rgba(59,20,13,0.66))]" />
                              <div className="absolute left-4 top-4 flex h-12 w-12 items-center justify-center rounded-full border border-white/40 bg-[linear-gradient(180deg,_rgba(255,248,228,0.92),_rgba(248,224,161,0.9))] text-lg font-semibold text-[#7d5716] shadow-[0_10px_18px_rgba(31,17,5,0.16)]">
                                {result.serverDisplayName.trim().charAt(0) || siteCopy("site.components.farm.farmclient.cf662fc92a5b")}
                              </div>
                              <span className="absolute right-4 top-4 rounded-full border border-white/36 bg-[rgba(86,21,13,0.62)] px-3 py-1 text-[10px] uppercase tracking-[0.22em] text-[#ffe3a6]">#{result.peiwanId}</span>
                              <div className="absolute bottom-3 left-4 flex flex-wrap gap-2">
                                <span className={`rounded-full border px-2.5 py-1 text-[10px] font-semibold uppercase tracking-[0.18em] ${getCompanionStatusTone(result.isOnline)}`}>
                                  {result.isOnline ? siteCopy("site.components.farm.farmclient.0373ff923114") : siteCopy("site.components.farm.farmclient.211357d22f4d")}
                                </span>
                                <span className={`rounded-full border px-2.5 py-1 text-[10px] font-semibold uppercase tracking-[0.18em] ${
                                  result.stealablePlots > 0
                                    ? 'border-amber-200/70 bg-amber-50/95 text-amber-700'
                                    : 'border-stone-300/70 bg-stone-100/95 text-stone-500'
                                }`}>
                                  {result.stealablePlots > 0 ? siteCopy("site.components.farm.farmclient.ad8921f86dd3", { value1: String(result.stealablePlots) }) : siteCopy("site.components.farm.farmclient.051a4eebc81a")}
                                </span>
                              </div>
                            </div>
                            <div className="flex items-center justify-between gap-3 px-4 py-4">
                              <div className="min-w-0 flex-1">
                                <p className="truncate text-base font-semibold tracking-[0.04em] text-[#35210a]">{result.serverDisplayName}</p>
                                <p className="mt-1 truncate text-xs text-[#8b6a2c]">{result.discordUserId}</p>
                                <div className="mt-2 flex items-center gap-2 text-[11px] text-[#7e6134]">
                                  <span className="rounded-full border border-[#dfc48b]/45 bg-[#fff6e2] px-2 py-1 tracking-[0.14em]"><SiteText copyKey="site.components.farm.farmclient.88d72ece7cf7" /></span>
                                  <span><SiteText copyKey="site.components.farm.farmclient.0935d340f6ba" /></span>
                                </div>
                              </div>
                              <span className="rounded-full border border-[#d2ad54]/40 px-3 py-1 text-[11px] uppercase tracking-[0.24em] text-[#8f6806]"><SiteText copyKey="site.components.farm.farmclient.e44ddb6f2014" /></span>
                            </div>
                          </button>
                        ))}
                      </div>
                    </div>
                  </div>
                ) : null}
              </div>
            </div>
          </div>
        </div>
      ) : null}

      {activePlot ? (
        <div className="fixed inset-0 z-[60] flex items-center justify-center bg-[#1d0f03]/58 px-3 py-6" onClick={() => setActivePlotIndex(null)}>
          <div className="relative w-full max-w-[760px] rounded-[34px] border border-[#e4ca8f]/55 bg-[linear-gradient(180deg,_rgba(255,249,232,0.98),_rgba(246,229,188,0.98))] shadow-[0_28px_70px_rgba(25,14,4,0.3)]" onClick={(event) => event.stopPropagation()}>
            <button type="button" onClick={() => setActivePlotIndex(null)} className="absolute right-4 top-4 z-10 flex h-11 w-11 items-center justify-center rounded-full border border-[#d8bc83]/45 bg-white/55 text-xl text-[#734d17] transition hover:bg-white/75">×</button>
            <div className="grid gap-6 p-5 sm:p-6 lg:grid-cols-[0.9fr_1.1fr]">
              <div className={`relative overflow-hidden rounded-[30px] border p-5 ${activePlot.highlight === 'ready' ? 'border-[#efc861]/65 bg-[linear-gradient(180deg,_rgba(255,241,190,0.96),_rgba(224,179,70,0.94))]' : activePlot.highlight === 'growing' ? 'border-[#d4b06b]/55 bg-[linear-gradient(180deg,_rgba(255,244,215,0.96),_rgba(232,205,138,0.94))]' : activePlot.highlight === 'idle' ? 'border-[#d4b06b]/42 bg-[linear-gradient(180deg,_rgba(255,250,237,0.96),_rgba(245,231,194,0.94))]' : 'border-[#cdb486]/36 bg-[linear-gradient(180deg,_rgba(234,223,197,0.96),_rgba(208,188,145,0.94))]'}`}>
                <div className="absolute left-5 top-5 rounded-full border border-white/32 bg-white/18 px-4 py-2 text-[11px] uppercase tracking-[0.3em] text-[#8d6509] shadow-[0_10px_18px_rgba(0,0,0,0.08)]"><SiteText copyKey="site.components.farm.farmclient.9b7652cc1d0b" /></div>
                <div className="absolute inset-x-10 bottom-5 h-8 rounded-[50%] bg-[radial-gradient(circle,_rgba(75,48,14,0.36),_rgba(75,48,14,0.05)_72%)] blur-sm" />
                <div className="relative flex h-full min-h-[300px] flex-col items-center justify-center text-center">
                  <div className="rounded-full border border-white/35 bg-white/18 px-3 py-1 text-xs uppercase tracking-[0.28em] text-[#8d6509]"><SiteText copyKey="site.components.farm.farmclient.5e16b35d3051" />{activePlot.plotIndex}</div>
                  <div className="relative mt-5 flex h-56 w-56 items-center justify-center">
                    {activePlotBase ? <Image src={publicFarmArt(activePlotBase.asset)} alt="" fill className={activePlotBase.className} /> : null}
                    {activePlotPreview?.asset ? <Image src={publicFarmArt(activePlotPreview.asset)} alt={activePlot.title} fill className={`object-contain ${activePlotPreview.className}`} /> : null}
                  </div>
                  <div className="mt-4 flex flex-wrap items-center justify-center gap-2">
                    <span className="rounded-full border border-white/38 bg-white/24 px-4 py-2 text-sm font-semibold tracking-[0.16em] text-[#5f3b0d]">{activePlot.status === 'READY' ? siteCopy("site.components.farm.farmclient.b897b00b4b40") : activePlot.status === 'GROWING' && activePlot.plot ? siteCopy.text(stageLabelMap[activePlot.plot.growthStage], "site.components.farm.farmclient") : activePlot.status === 'EMPTY' ? siteCopy("site.components.farm.farmclient.c1e5d4469f0e") : siteCopy("site.components.farm.farmclient.2f0baebfe7ca")}</span>
                    {activePlot.seedMeta ? <span className="rounded-full border border-white/34 bg-white/18 px-4 py-2 text-sm font-semibold tracking-[0.12em] text-[#6d4a16]"><SiteText copyKey="site.components.farm.farmclient.4952bcad62f5" />{activePlot.seedMeta.experience}</span> : null}
                  </div>
                </div>
              </div>
              <div className="flex flex-col justify-between gap-5">
                <div>
                  <p className="text-[11px] uppercase tracking-[0.34em] text-[#a17615]"><SiteText copyKey="site.components.farm.farmclient.08be14df26b5" /></p>
                  <h2 className="mt-2 text-3xl font-semibold tracking-[0.05em] text-[#38230b]">{activePlot.title}</h2>
                  <p className="mt-3 text-sm leading-7 text-[#6d5122]">{activePlot.subtitle}</p>
                  <div className="mt-5 rounded-[26px] border border-[#d7bc83]/35 bg-white/62 p-4 text-sm text-[#6b4f21]">
                    <div className="mb-3 flex flex-wrap gap-2">
                      <span className="rounded-full border border-[#dfc48b]/45 bg-[#fff6e2] px-3 py-2 text-xs font-semibold tracking-[0.16em] text-[#895f19]">{plotActionLabel(activePlot)}</span>
                      {activePlot.seedMeta ? <span className="rounded-full border border-[#dfc48b]/45 bg-[#fff6e2] px-3 py-2 text-xs font-semibold tracking-[0.16em] text-[#895f19]">{getFarmSeedDurationLabel(activePlot.seedMeta.durationMinutes)}</span> : null}
                    </div>
                    <div className="space-y-2">
                    {activePlot.tooltipLines.map((line) => <p key={line}>{line}</p>)}
                    {activePlot.plot?.status === 'GROWING' ? (<div className="pt-2"><div className="h-3 overflow-hidden rounded-full bg-[#ebdfbe] p-[2px]"><div className="h-full rounded-full bg-[linear-gradient(90deg,_#c98b13,_#f0bd40)]" style={{ width: `${Math.round((activePlot.plot.progressRatio ?? 0) * 100)}%` }} /></div><p className="mt-2 text-xs text-[#8b6a2c]"><SiteText copyKey="site.components.farm.farmclient.7c2e3edd7bab" />{Math.round((activePlot.plot.progressRatio ?? 0) * 100)}%</p></div>) : null}
                    {activePlot.plot?.status === 'READY' && activePlot.plot.stolenCoins !== '0.00' ? <p><SiteText copyKey="site.components.farm.farmclient.12d308ec75a7" />{formatAmount(activePlot.plot.stolenCoins)}<SiteText copyKey="site.components.farm.farmclient.044ad9e1ca97" /></p> : null}
                    </div>
                  </div>
                  {activePlot.seedMeta ? (
                    <div className="mt-4 grid gap-3 sm:grid-cols-3">
                      <div className="rounded-2xl border border-[#d7bc83]/30 bg-white/58 p-4 text-sm text-[#6a4c1d]"><p className="text-xs uppercase tracking-[0.24em] text-[#9d7518]"><SiteText copyKey="site.components.farm.farmclient.1a60e3d50126" /></p><p className="mt-2 text-lg font-semibold text-[#34210b]">{getFarmSeedDurationLabel(activePlot.seedMeta.durationMinutes)}</p></div>
                      <div className="rounded-2xl border border-[#d7bc83]/30 bg-white/58 p-4 text-sm text-[#6a4c1d]"><p className="text-xs uppercase tracking-[0.24em] text-[#9d7518]"><SiteText copyKey="site.components.farm.farmclient.e56bf735319a" /></p><p className="mt-2 text-lg font-semibold text-[#34210b]">{formatAmount(activePlot.seedMeta.minYieldCoins)} ~ {formatAmount(activePlot.seedMeta.maxYieldCoins)}</p></div>
                      <div className="rounded-2xl border border-[#d7bc83]/30 bg-white/58 p-4 text-sm text-[#6a4c1d]"><p className="text-xs uppercase tracking-[0.24em] text-[#9d7518]"><SiteText copyKey="site.components.farm.farmclient.1decad6eb821" /></p><p className="mt-2 text-lg font-semibold text-[#34210b]">+{activePlot.seedMeta.experience}<SiteText copyKey="site.components.farm.farmclient.9f9cb8049dd9" /></p></div>
                    </div>
                  ) : null}
                </div>
                <div className="space-y-3">
                  {activePlot.status === 'EMPTY' && viewDashboard.owner.isSelf && currentSeed ? <button type="button" disabled={loadingKey === `plant:${activePlot.plotIndex}`} onClick={() => performPlotAction(activePlot)} className="w-full rounded-full bg-[linear-gradient(90deg,_#8e5c11,_#bb7d10)] px-4 py-4 text-sm font-semibold tracking-[0.14em] text-white transition hover:brightness-105 disabled:cursor-not-allowed disabled:opacity-50">{loadingKey === `plant:${activePlot.plotIndex}` ? siteCopy("site.components.farm.farmclient.6994b3e078d8") : plotActionLabel(activePlot)}</button> : null}
                  {activePlot.status === 'READY' ? <button type="button" disabled={(viewDashboard.owner.isSelf && loadingKey === `harvest:${activePlot.plotIndex}`) || (!viewDashboard.owner.isSelf && (!activePlot.plot?.canSteal || loadingKey === `steal:${activePlot.plotIndex}`))} onClick={() => performPlotAction(activePlot)} className="w-full rounded-full bg-[linear-gradient(90deg,_#c98b13,_#f0bd40)] px-4 py-4 text-sm font-semibold tracking-[0.14em] text-white transition hover:brightness-105 disabled:cursor-not-allowed disabled:opacity-50">{viewDashboard.owner.isSelf ? loadingKey === `harvest:${activePlot.plotIndex}` ? siteCopy("site.components.farm.farmclient.1bc81989de8f") : plotActionLabel(activePlot) : loadingKey === `steal:${activePlot.plotIndex}` ? siteCopy("site.components.farm.farmclient.b8467d5d40f6") : plotActionLabel(activePlot)}</button> : null}
                  {!activePlot.unlocked && viewDashboard.owner.isSelf && homeDashboard.summary.nextPlotCost ? <button type="button" disabled={loadingKey === 'expand'} onClick={() => performPlotAction(activePlot)} className="w-full rounded-full bg-[linear-gradient(90deg,_#503015,_#8d5b11,_#c78a18)] px-4 py-4 text-sm font-semibold tracking-[0.14em] text-white transition hover:brightness-105 disabled:cursor-not-allowed disabled:opacity-50">{loadingKey === 'expand' ? siteCopy("site.components.farm.farmclient.486f7fad70b8") : plotActionLabel(activePlot)}</button> : null}
                  {activePlot.status === 'EMPTY' && viewDashboard.owner.isSelf && !currentSeed ? <button type="button" onClick={() => { setActivePlotIndex(null); setActiveDrawer('seeds'); }} className="w-full rounded-full border border-[#d7bc83]/45 bg-white/75 px-4 py-4 text-sm font-semibold tracking-[0.14em] text-[#835e19] transition hover:bg-white"><SiteText copyKey="site.components.farm.farmclient.d932305085f7" /></button> : null}
                </div>
              </div>
            </div>
          </div>
        </div>
      ) : null}

      {actionResult ? (
        <div className="fixed inset-0 z-[70] flex items-center justify-center bg-[#1d0f03]/42 px-3 py-6" onClick={() => setActionResult(null)}>
          <div
            className={`relative w-full max-w-[420px] rounded-[34px] border p-5 shadow-[0_24px_60px_rgba(21,11,3,0.28)] [animation:farmResultCardIn_0.24s_ease-out_forwards] ${
              actionResult.accent === 'gold'
                ? 'border-[#efc861]/60 bg-[linear-gradient(180deg,_rgba(255,249,227,0.98),_rgba(255,228,166,0.98))]'
                : actionResult.accent === 'green'
                  ? 'border-[#b7df83]/60 bg-[linear-gradient(180deg,_rgba(246,255,232,0.98),_rgba(220,244,180,0.98))]'
                  : 'border-[#f0c19b]/60 bg-[linear-gradient(180deg,_rgba(255,245,236,0.98),_rgba(255,221,192,0.98))]'
            }`}
            onClick={(event) => event.stopPropagation()}
          >
            <button type="button" onClick={() => setActionResult(null)} className="absolute right-4 top-4 flex h-10 w-10 items-center justify-center rounded-full border border-white/35 bg-white/55 text-xl text-[#734d17] transition hover:bg-white/80">×</button>
            <div className="rounded-[26px] border border-white/28 px-4 py-4">
              <div className="flex items-center justify-between gap-3">
                <p className="text-[11px] uppercase tracking-[0.34em] text-[#996d11]"><SiteText copyKey="site.components.farm.farmclient.a7c74fc65d8c" /></p>
                <span className={`rounded-full border px-3 py-1 text-[11px] font-semibold uppercase tracking-[0.18em] ${
                  actionResult.accent === 'gold'
                    ? 'border-[#e9ca6a]/42 bg-[#fff4c9] text-[#8b6408]'
                    : actionResult.accent === 'green'
                      ? 'border-[#b7df83]/52 bg-[#eefad8] text-[#537718]'
                      : 'border-[#e7bd9b]/52 bg-[#fff0e3] text-[#9a5e2f]'
                }`}>
                  {actionResult.badge}
                </span>
              </div>
              <h3 className="mt-2 text-3xl font-semibold tracking-[0.06em] text-[#3b250c]">{actionResult.title}</h3>
              <p className="mt-2 text-sm leading-7 text-[#6c4f21]">{actionResult.description}</p>
              <div className="mt-4 rounded-[24px] border border-white/26 bg-white/42 p-4">
                <div className="flex justify-center">
                  <div className="relative h-40 w-40">
                    <div className={`absolute inset-4 rounded-full ${
                      actionResult.accent === 'gold'
                        ? 'bg-[radial-gradient(circle,_rgba(255,224,138,0.48),_rgba(255,224,138,0.04)_70%)]'
                        : actionResult.accent === 'green'
                          ? 'bg-[radial-gradient(circle,_rgba(197,255,172,0.42),_rgba(197,255,172,0.04)_70%)]'
                          : 'bg-[radial-gradient(circle,_rgba(255,191,140,0.4),_rgba(255,191,140,0.04)_70%)]'
                    }`} />
                    <span className="absolute left-[14%] top-[18%] text-2xl text-white/80">✦</span>
                    <span className="absolute right-[14%] top-[26%] text-xl text-white/70">✦</span>
                    <span className="absolute left-1/2 bottom-[8%] -translate-x-1/2 text-2xl text-white/80">✦</span>
                  <Image src={publicFarmArt(actionResult.asset)} alt={actionResult.title} fill className="object-contain drop-shadow-[0_16px_24px_rgba(0,0,0,0.15)]" />
                  </div>
                </div>
              </div>
              <div className="mt-4 space-y-2 rounded-[22px] border border-white/32 bg-white/52 p-4 text-sm text-[#6b4f21]">
                {actionResult.detailLines.map((line) => (
                  <p key={line}>{line}</p>
                ))}
              </div>
              <button type="button" onClick={() => setActionResult(null)} className="mt-5 w-full rounded-full bg-[linear-gradient(90deg,_#8d5b11,_#bf8113)] px-4 py-3 text-sm font-semibold tracking-[0.16em] text-white transition hover:brightness-105">
                确认
              </button>
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}

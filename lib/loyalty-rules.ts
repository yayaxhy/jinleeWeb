import { randomUUID } from 'node:crypto';
import { type PrismaClient, type LoyaltyRule } from '@prisma/client';
import { businessDay, calendarTx, weekdayOf, readRewardSwitches, rewardSources, type CalendarRule } from './loyalty-spend';
import { loadShopTermsTx, isBlockedCrown, quoteListing } from './loyalty-shop';
import { decimal, json, object, text, requireValue, runOperation, type Tx, type Input } from './loyalty-actions';
import {
  cycles,
  dateText,
  berlinTime,
  isoDay,
  shiftDay,
  ruleNames,
  redemptionScopes,
  ruleStatus,
  seriesStamp,
  kinds,
  modules,
  tabs,
  messages as m,
  type Cycle,
  type Settings,
  type RuleKind,
  type Rule,
  type Configuration,
  type Action,
} from './loyalty-console';

function integer(input: unknown, label: string, minimum = 1, maximum = 99, custom?: string) {
  const raw = typeof input === 'number' ? String(input) : text(input);
  requireValue(raw, `请填写${label}。`);
  requireValue(
    /^\d{1,3}$/.test(raw) && +raw >= minimum && +raw <= maximum,
    custom ?? `${label}请填 1 到 99 之间的整数。`,
  );
  return Number(raw);
}
export function parseSettings(kind: RuleKind, input: unknown): Settings {
  const s = object(input);
  if (kind === 'REDEEM') {
    requireValue(typeof s.enabled === 'boolean');
    const value = (n: unknown, maximum: number) => {
      const raw = typeof n === 'number' ? String(n) : text(n);
      requireValue(/^[1-9]\d{0,8}$/.test(raw) && +raw <= maximum, m.points);
      return +raw;
    };
    return { enabled: s.enabled, rate: value(s.rate, 999999999), minimum: value(s.minimum, 999999999),
      hours: value(s.hours, 8760) };
  }
  if (kind === 'SUPER') {
    const scope = text(s.scope) as keyof typeof redemptionScopes;
    requireValue(Object.hasOwn(redemptionScopes, scope) && typeof s.monthly === 'boolean');
    const tierError = m.redemptionTiers;
    requireValue(Array.isArray(s.tiers) && s.tiers.length > 0, tierError);
    const tiers: [number,string][] = [];
    for (const pair of s.tiers) {
      requireValue(Array.isArray(pair) && pair.length === 2, tierError);
      const points = String(pair[0]);
      const cash = decimal(pair[1], 2, '999999999.99', tierError, '0.01');
      const last = tiers.at(-1);
      requireValue(/^[1-9]\d{0,8}$/.test(points) && (!last || (+points > last[0] && cash.gt(last[1]))), tierError);
      tiers.push([Number(points), cash.toFixed()]);
    }
    const startTime = s.startTime == null ? '00:00' : text(s.startTime);
    const endTime = s.monthly || s.endTime == null ? '23:59' : text(s.endTime);
    requireValue([startTime, endTime].every(t => /^([01]\d|2[0-3]):[0-5]\d$/.test(t)), m.redemptionTime);
    return { monthly: s.monthly, scope, tiers, startTime, endTime };
  }
  if (kind === 'BASE') {
    const base = integer(s.base, '每元基础分');
    requireValue(
      Array.isArray(s.vip) && s.vip.length === 13 && Number(s.vip[0]) === 0,
      'VIP 加成请填 0 到 100 之间的整数。',
    );
    const vip = [0];
    for (let i = 1; i <= 12; i++) {
      const rate = integer(s.vip[i], 'VIP ' + i, 0, 100, 'VIP 加成请填 0 到 100 之间的整数。');
      requireValue(rate >= vip[i - 1], `VIP ${i} 的加成不能低于上一级。`);
      vip.push(rate);
    }
    if (s.rewards !== undefined) {
      const switches = object(s.rewards);
      requireValue(Object.keys(switches).length === rewardSources.length &&
        rewardSources.every((source) => typeof switches[source] === 'boolean'));
    }
    return { base, vip, rewards: readRewardSwitches({ rewards: s.rewards as Settings['rewards'] }) };
  }
  if (kind === 'GIFT')
    return { ordinary: integer(s.ordinary, '普通礼物倍率'), regular: integer(s.regular, '平日专属打赏倍率') };
  if (kind === 'RATE')
    return { percent: decimal(s.percent, 2, '100', '新比例请填 0 到 100，最多两位小数。').toFixed() };
  if (kind === 'PROMO' || kind === 'LIMIT') {
    requireValue(
      Array.isArray(s.itemIds) && s.itemIds.length && s.itemIds.every((id) => text(id) && text(id).length <= 128),
      m.select,
    );
    const itemIds = [...new Set(s.itemIds.map(text))].sort();
    if (kind === 'PROMO')
      return {
        itemIds,
        discount: decimal(s.discount, 1, '9.9', '折扣请填 0.1 到 9.9，最多一位小数。', '0.1').toFixed(),
      };
    requireValue(itemIds.length === 1, m.select);
    const cycle = text(s.cycle) as Cycle;
    requireValue(Object.hasOwn(cycles, cycle), '请选择限购周期。');
    return cycle === 'NONE'
      ? { itemIds, cycle }
      : { itemIds, cycle, cap: integer(s.cap, '每人可兑件数', 1, 99, '限购件数请填 1 到 99 之间的整数。') };
  }
  const result: Settings = {
    gate: decimal(s.gate, 2, '99999.99', '门槛请填 0 到 99,999.99 元，最多两位小数。').toFixed(),
    order: integer(s.order, '达标后点单倍率'),
    special: integer(s.special, '活动日专属打赏倍率'),
  };
  if (kind === 'WEEKLY') {
    requireValue(
      Array.isArray(s.days) && s.days.length && s.days.every((n) => Number.isInteger(n) && n >= 1 && n <= 7),
      '请至少选择一个活动日。',
    );
    result.days = [...new Set<number>(s.days)].sort();
  }
  return result;
}

function validateDates(kind: RuleKind, from: string, end: string | null, today: string, allowToday = false) {
  requireValue(isoDay(from), '请选择生效日期。');
  requireValue(allowToday ? from >= today : from > today, allowToday ? m.changed : m.future);
  if (end || kind === 'DATED' || kind === 'PROMO') {
    requireValue(end && isoDay(end), '请选择结束日期。');
    requireValue(end >= from, kind === 'SUPER' ? m.redemptionTime : m.dateOrder);
  }
}
async function validateSuperTiming(tx: Tx, s: Settings, start: string, end: string | null, immediate = false) {
  requireValue(s.monthly || end, '请选择结束日期。');
  const [r] = await tx.$queryRaw<{ valid: boolean; expired: boolean }[]>`
    WITH t AS (SELECT ${start}::date+${s.startTime ?? '00:00'}::time AS lo,
                       ${end}::date+${s.endTime ?? '23:59'}::time AS hi)
    SELECT ((${immediate} OR (lo AT TIME ZONE 'Europe/Berlin' AT TIME ZONE 'Europe/Berlin'=lo AND
              (hi IS NULL OR lo<=hi))) AND (hi IS NULL OR hi AT TIME ZONE 'Europe/Berlin' AT TIME ZONE 'Europe/Berlin'=hi)) AS valid,
       (hi IS NOT NULL AND (hi AT TIME ZONE 'Europe/Berlin')+interval '1 minute'<=clock_timestamp()) AS expired FROM t`;
  requireValue(r.valid, m.redemptionTime);
  requireValue(!r.expired, m.expiredEnd);
}
function nameOf(kind: RuleKind, input: unknown) {
  if (kind === 'BASE' || kind === 'GIFT' || kind === 'RATE' || kind === 'LIMIT' || kind === 'REDEEM') return ruleNames[kind];
  const name = text(input);
  requireValue(
    name && Array.from(name).length <= 40 && !/[\u0000-\u001f]/.test(name),
    kind === 'PROMO' ? '折扣名称请填写 1 到 40 个字。' : '活动名称请填写 1 到 40 个字。',
  );
  return name;
}
function ruleView(row: LoyaltyRule, boundary?: CalendarRule): Rule {
  const until = boundary?.validUntil;
  const last = until && new Date(until.getTime() - 1);
  // A configured 19:38 includes that minute. Only another version replacing
  // this one should be described as a supersession at the exclusive bound.
  const naturalEnd = row.kind === 'SUPER' && last && row.endsOn && businessDay(last) === row.endsOn &&
    berlinTime(last).split(' ')[1].slice(0, 5) === ((row.settings as Settings).endTime ?? '23:59');
  return {
    id: row.id,
    kind: row.kind as RuleKind,
    series: row.series,
    name: row.name,
    settings: row.settings as Settings,
    revision: row.revision,
    startsOn: row.startsOn,
    effectiveAt: row.effectiveAt?.toISOString() ?? null,
    ...(row.kind === 'SUPER' ? { validFrom: boundary?.validFrom?.toISOString() ?? null,
      validUntilIso: until?.toISOString() ?? null } : {}),
    supersededAt: until && last && !naturalEnd && businessDay(until) === businessDay(last)
      ? until.toISOString() : null,
    endsOn: row.endsOn,
    stopBefore: row.stopBefore,
    basedOn: row.basedOn,
    status: row.status,
    lastDay: boundary?.lastDay ?? row.endsOn,
  };
}
export async function listRules(tx: Tx) {
  const calendar = await calendarTx(tx);
  const boundaries = new Map(calendar.map((r) => [r.id, r]));
  // A cancelled version stays immutable. Its removal receipt controls only
  // visibility in the schedule and survives reloads and request retries.
  const hidden = new Set((await tx.loyaltyOperation.findMany({
    where: { action: 'HIDE', status: 'SUCCESS' }, select: { related: true },
  })).map((op) => op.related));
  const rows = await tx.loyaltyRule.findMany({ where: { status: { not: 'DELETED' } }, orderBy: { id: 'desc' } });
  return rows.filter((row) => row.status !== 'CANCELLED' || !hidden.has(String(row.id)))
    .map((row) => ruleView(row, boundaries.get(row.id)));
}
export async function configuration(tx: Tx, day: string): Promise<Configuration> {
  const rules = await listRules(tx);
  const terms = await loadShopTermsTx(tx, null);
  const items = await tx.pointShopItem.findMany({ orderBy: [{ sortOrder: 'asc' }, { id: 'asc' }] });
  return {
    day,
    rules,
    products: items.map((item) => {
      const q = quoteListing(item, terms);
      return {
        id: item.id,
        name: item.name,
        regular: item.pointsCost.toFixed(),
        price: q?.price.toFixed() ?? null,
        intro: !!q?.intro,
        active: item.isActive,
      };
    }),
  };
}

export async function validateProducts(tx: Tx, settings: Settings, kind: string) {
  if (kind !== 'PROMO' && kind !== 'LIMIT') return new Map<string, string>();
  const itemIds = settings.itemIds!;
  const rows = await tx.pointShopItem.findMany({ where: { id: { in: itemIds } } });
  requireValue(rows.length === itemIds.length, m.select);
  const terms = await loadShopTermsTx(tx, null);
  for (const row of rows) {
    requireValue(row.deliveryType !== 'BALANCE', m.balance);
    requireValue(!isBlockedCrown(row), m.crown);
    if (kind === 'PROMO') requireValue(row.isActive, `${row.name}当前不能参加折扣。`);
    requireValue(quoteListing(row, terms), m.unavailable);
  }
  return new Map(rows.map((item) => [item.id, item.name]));
}

// Rebuild effective end dates for a proposed replacement without changing any
// published rows. Cancelling one may reveal an older, conflicting version.
export function effectiveCalendar(rules: Rule[]): CalendarRule[] {
  const seen = new Map<string, Rule>();
  return rules
    .filter((r) => r.status === 'PUBLISHED')
    .sort((a, b) => b.startsOn.localeCompare(a.startsOn) || (b.effectiveAt ?? '').localeCompare(a.effectiveAt ?? ''))
    .map((r) => {
      const next = seen.get(r.series);
      requireValue(next?.startsOn !== r.startsOn || (next.effectiveAt ?? null) !== (r.effectiveAt ?? null),
        `${dateText(r.startsOn)} 已有相同设置的生效安排，请先取消原安排。`);
      seen.set(r.series, r);
      const ends = [r.endsOn, r.stopBefore && shiftDay(r.stopBefore, -1), next && shiftDay(next.startsOn, -1)].filter(
        (v): v is string => !!v,
      );
      return { ...r, validFrom: r.validFrom ? new Date(r.validFrom) : undefined, lastDay: ends.sort()[0] ?? null };
    });
}
export function firstConflict(calendar: CalendarRule[], preferred: number) {
  let conflict: { day: string; name: string; item?: string } | undefined;
  const events = calendar.filter((r) => ['WEEKLY', 'DATED', 'PROMO'].includes(r.kind));
  for (let i = 0; i < events.length; i++) {
    const a = events[i];
    for (const b of events.slice(i + 1)) {
      if (a.kind !== b.kind || a.series === b.series) continue;
      const start = a.startsOn > b.startsOn ? a.startsOn : b.startsOn;
      const sa = a.settings as Settings,
        sb = b.settings as Settings;
      const item = a.kind === 'PROMO' ? sa.itemIds!.find((id) => sb.itemIds!.includes(id)) : undefined;
      if (a.kind === 'PROMO' && !item) continue;
      // The first seven dates cover every weekday, even for infinite schedules.
      for (let n = 0; n < 7; n++) {
        const day = shiftDay(start, n);
        if ((a.lastDay && a.lastDay < day) || (b.lastDay && b.lastDay < day) || (conflict && conflict.day <= day))
          break;
        if (a.kind === 'WEEKLY' && (!sa.days!.includes(weekdayOf(day)) || !sb.days!.includes(weekdayOf(day))))
          continue;
        conflict = { day, name: a.id === preferred ? b.name : a.name, item };
        break;
      }
    }
  }
  return conflict;
}
export async function proposedCalendar(tx: Tx, rules: Rule[], candidate: Rule) {
  const calendar = effectiveCalendar([...rules.filter((r) => r.id !== candidate.id), candidate]);
  const conflict = firstConflict(calendar, candidate.id);
  if (conflict) {
    if (conflict.item) {
      const product = await tx.pointShopItem.findUnique({ where: { id: conflict.item }, select: { name: true } });
      requireValue(
        false,
        `${product?.name ?? '—'}在 ${dateText(conflict.day)} 已有折扣，请调整日期或移除该商品。`,
      );
    }
    requireValue(false, `${dateText(conflict.day)} 已有同类活动“${conflict.name}”，请调整日期。`);
  }
  return calendar;
}
export async function draftCalendar(tx: Tx, rules: Rule[], id: unknown, revision: unknown) {
  const draft = rules.find((r) => r.status === 'DRAFT' && r.id === id);
  requireValue(draft, m.draft);
  requireValue(draft.revision === revision);
  requireValue(isoDay(draft.startsOn), '请选择生效日期。');
  await validateProducts(tx, draft.settings, draft.kind);
  const now = new Date();
  return proposedCalendar(tx, rules, { ...draft, status: 'PUBLISHED',
    effectiveAt: draft.startsOn === businessDay(now) ? now.toISOString() : null });
}

export async function changeRule(client: PrismaClient, actor: string, input: Input) {
  const action = text(input.action) as Action;
  const kind = text(input.kind) as RuleKind;
  requireValue(
    kinds.includes(kind) && ['SAVE', 'PUBLISH', 'NOW', 'HIDE', 'CANCEL', 'STOP', 'DELETE', 'RESTORE'].includes(action),
  );
  return runOperation(
    client,
    actor,
    input,
    {
      module: tabs[modules[kind]],
      action: kind === 'RATE' && action === 'PUBLISH' ? 'RATE' : action,
      subject: text(input.name) || tabs[modules[kind]],
    },
    async (tx, day, audit) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(52746,3150)`;
      const rules = await listRules(tx);
      const prior = rules.find((r) => r.id === input.ruleId);
      if (input.ruleId != null || action !== 'SAVE')
        requireValue(prior && prior.kind === kind && prior.revision === input.revision);
      if (prior) {
        audit.before = prior;
        audit.subject = prior.name || tabs[modules[kind]];
        audit.related = String(prior.id);
      }
      const save = async (row: Rule, message: string) => {
        audit.after = row;
        audit.subject = row.name || tabs[modules[kind]];
        return { ruleId: row.id, message };
      };
      if (action === 'RESTORE' || (action === 'SAVE' && input.copy === true)) {
        requireValue(
          prior && (action === 'RESTORE' ? prior.status !== 'DRAFT' : ['WEEKLY', 'DATED', 'PROMO', 'SUPER'].includes(kind)),
        );
        const copy = action === 'SAVE';
        const row = await tx.loyaltyRule.create({
          data: {
            kind,
            series: copy ? randomUUID() : prior.series,
            name: copy ? '' : prior.name,
            settings: json(prior.settings),
            startsOn: '',
            basedOn: prior.id,
          },
        });
        return save(ruleView(row), copy ? '草稿已保存，当前规则不变。' : '已生成草稿，请核对后再发布。');
      }
      if (action === 'SAVE') {
        const name = nameOf(kind, input.name);
        // An old form which omits the switches must not turn off-policy
        // sources back on when saving an unrelated setting.
        const raw = object(input.settings);
        const inherited = prior ?? rules.find((r) => r.kind === 'BASE' && ruleStatus(r, day) === '生效中');
        const settings = parseSettings(kind, kind === 'BASE' && !Object.hasOwn(raw, 'rewards')
          ? { ...raw, rewards: inherited?.settings.rewards } : raw);
        const startsOn = text(input.startsOn);
        const endsOn = ['WEEKLY', 'DATED', 'PROMO', 'SUPER'].includes(kind) ? text(input.endsOn) || null : null;
        validateDates(kind, startsOn, endsOn, day, true);
        if (kind === 'SUPER') await validateSuperTiming(tx, settings, startsOn, endsOn);
        await validateProducts(tx, settings, kind);
        const series =
          kind === 'LIMIT'
            ? 'LIMIT:' + settings.itemIds![0]
            : ['BASE', 'GIFT', 'RATE', 'REDEEM'].includes(kind)
              ? kind
              : (prior?.series ?? randomUUID());
        requireValue(!prior || prior.series === series);
        const data = { name, kind, series, settings: json(settings), startsOn, endsOn };
        const row =
          prior?.status === 'DRAFT'
            ? await tx.loyaltyRule.update({
                where: { id: prior.id, revision: prior.revision, status: 'DRAFT' },
                data: { ...data, revision: { increment: 1 } },
              })
            : await tx.loyaltyRule.create({ data: { ...data, basedOn: prior?.id } });
        return save(ruleView(row), '草稿已保存，当前规则不变。');
      }
      requireValue(prior);
      if (action === 'HIDE') {
        requireValue(prior.status === 'CANCELLED');
        return { ruleId: prior.id, message: '已从列表移除。' };
      }
      if (action === 'NOW') {
        requireValue(input.stamp === seriesStamp(rules, prior.series));
        const pending = ruleStatus(prior, day) === '待生效';
        requireValue(prior.status === 'DRAFT' || pending);
        requireValue(!prior.endsOn || prior.endsOn >= day, m.expiredEnd);
        validateDates(kind, day, prior.endsOn, day, true);
        nameOf(kind, prior.name);
        if (kind === 'SUPER') await validateSuperTiming(tx, prior.settings, day, prior.endsOn, true);
        await validateProducts(tx, parseSettings(kind, prior.settings), kind);
        let draft = prior;
        if (pending) {
          // Preserve the original appointment verbatim. On a conflict the
          // operation savepoint rolls back cancellation and replacement together.
          await tx.loyaltyRule.update({
            where: { id: prior.id, status: 'PUBLISHED', revision: prior.revision },
            data: { status: 'CANCELLED', revision: { increment: 1 } },
          });
          draft = ruleView(await tx.loyaltyRule.create({
            data: { series: prior.series, kind, name: prior.name, settings: json(prior.settings),
              basedOn: prior.id, startsOn: day, endsOn: prior.endsOn },
          }));
        }
        const updated = await tx.loyaltyRule.update({
          where: { id: draft.id, status: 'DRAFT', revision: draft.revision },
          data: { status: 'PUBLISHED', startsOn: day, effectiveAt: new Date(), revision: { increment: 1 } },
        });
        await proposedCalendar(tx, rules.filter((r) => r.id !== prior.id), ruleView(updated));
        const boundary = (await calendarTx(tx)).find((r) => r.id === updated.id);
        return save(ruleView(updated, boundary), '已立刻生效。');
      }
      const next = { ...prior };
      let message = '';
      if (action === 'DELETE') {
        requireValue(prior.status === 'DRAFT');
        next.status = 'DELETED';
        message = '草稿已删除。';
      } else {
        requireValue(input.stamp === seriesStamp(rules, prior.series));
        if (action === 'PUBLISH') {
          requireValue(prior.status === 'DRAFT');
          validateDates(kind, prior.startsOn, prior.endsOn, day);
          nameOf(kind, prior.name);
          const settings = parseSettings(kind, prior.settings);
          if (kind === 'SUPER') await validateSuperTiming(tx, settings, prior.startsOn, prior.endsOn);
          await validateProducts(tx, settings, kind);
          next.status = 'PUBLISHED';
          const at = kind === 'SUPER' ? settings.startTime ?? '00:00' : '零点';
          message = `已预约，将于 ${dateText(prior.startsOn)} ${at}生效。`;
        } else if (action === 'CANCEL') {
          requireValue(ruleStatus(prior, day) === '待生效', '这项安排已生效，请刷新后查看。');
          next.status = 'CANCELLED';
          message = '已取消生效安排。';
        } else {
          requireValue(
            ['DATED', 'WEEKLY', 'PROMO', 'SUPER'].includes(kind) &&
              ruleStatus(prior, day) === '生效中' &&
              !prior.stopBefore &&
              (!prior.lastDay || prior.lastDay > day) &&
              input.stopBefore === shiftDay(day, 1),
          );
          next.stopBefore = shiftDay(day, 1);
          message = `已安排在 ${dateText(next.stopBefore)} 零点结束。`;
        }
        await proposedCalendar(tx, rules, next);
      }
      const updated = await tx.loyaltyRule.update({
        where: { id: prior.id, revision: prior.revision },
        data: {
          status: next.status,
          stopBefore: next.stopBefore,
          revision: { increment: 1 },
        },
      });
      const actual = updated.status === 'PUBLISHED' ? (await calendarTx(tx)).find((r) => r.id === prior.id) : null;
      return save(ruleView(updated, actual ?? undefined), message);
    },
  );
}

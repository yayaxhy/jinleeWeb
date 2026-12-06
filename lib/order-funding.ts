import { Prisma } from '@prisma/client';

const MINUTE = 60_000;
const zero = () => new Prisma.Decimal(0);
const MAX_DATE = Date.UTC(9999, 11, 31);
const selectOrder = {
  id: true, displayNo: true, createdAt: true, acceptedAt: true, stopwatchStartAt: true,
  billableStartAt: true, unitPrice: true, chargedMinutes: true, fundingCheckedAt: true,
  fundingStoppedAt: true, fundingEventCursor: true, chargedGross: true, cutoffAt: true,
} as const;

type FundingOrder = Prisma.OrderGetPayload<{ select: typeof selectOrder }>;
type BalanceChange = { id: bigint; occurredAt: Date; balanceBefore: Prisma.Decimal; balanceAfter: Prisma.Decimal };
type Identity = { dlmId: string; discordUserId: string | null };
type Tx = Pick<Prisma.TransactionClient, 'order' | 'orderFundingBalanceEvent' | '$queryRaw'>;

type Allocation = {
  row: FundingOrder; joined: number; start: number; minutes: number; gross: Prisma.Decimal; stop: number | null;
};

export function orderAmountForMinutes(price: Prisma.Decimal, minutes: number) {
  return price.mul(minutes).div(60).toDecimalPlaces(2, Prisma.Decimal.ROUND_HALF_UP);
}

const nextMinuteAt = (a: Allocation) => a.start + a.minutes * MINUTE;
const sumHeld = (rows: Allocation[]) => rows.reduce((total, a) => total.add(a.gross), zero());

function setMinutes(a: Allocation, minutes: number) {
  a.minutes = minutes;
  a.gross = orderAmountForMinutes(a.row.unitPrice, minutes);
}

function stopRunningAt(rows: Allocation[], boundary: number) {
  for (const a of rows) {
    if (a.stop === null && a.joined <= boundary) a.stop = boundary;
  }
}

// Jump to the first boundary at which the payer cannot fund all minutes starting
// together. Every order running then stops, including orders still in their grace period.
function allocate(rows: Allocation[], limits: number[], balance: Prisma.Decimal) {
  const eligible = (a: Allocation, i: number) => a.stop === null && a.minutes < limits[i];
  const minutesThrough = (a: Allocation, i: number, boundary: number) =>
    eligible(a, i) ? Math.max(a.minutes, Math.min(limits[i], 1 + Math.floor((boundary - a.start) / MINUTE))) : a.minutes;

  while (rows.some(eligible)) {
    const total = rows.reduce((cost, a, i) => cost.add(eligible(a, i) ? orderAmountForMinutes(a.row.unitPrice, limits[i]) : a.gross), zero());
    if (total.lte(balance)) {
      rows.forEach((a, i) => { if (eligible(a, i)) setMinutes(a, limits[i]); });
      return;
    }
    let low = Infinity;
    let high = -Infinity;
    rows.forEach((a, i) => {
      if (!eligible(a, i)) return;
      low = Math.min(low, nextMinuteAt(a));
      high = Math.max(high, a.start + (limits[i] - 1) * MINUTE);
    });
    while (low < high) {
      const mid = low + Math.floor((high - low) / 2);
      const demand = rows.reduce((cost, a, i) => cost.add(orderAmountForMinutes(a.row.unitPrice, minutesThrough(a, i, mid))), zero());
      if (demand.gt(balance)) high = mid;
      else low = mid + 1;
    }
    rows.forEach((a, i) => setMinutes(a, minutesThrough(a, i, low - 1)));
    stopRunningAt(rows, low);
  }
}

// An exceptional correction can remove even committed funds. Reallocate only
// already-held minutes first and never make an order that has stopped run again.
function coverExisting(rows: Allocation[], balance: Prisma.Decimal) {
  if (sumHeld(rows).lte(balance)) return;
  const limits = rows.map(a => a.minutes);
  const stops = rows.map(a => a.stop);
  for (const a of rows) { setMinutes(a, 0); a.stop = null; }
  allocate(rows, limits, balance);
  rows.forEach((a, i) => {
    if (stops[i] !== null) a.stop = Math.min(a.stop ?? Infinity, stops[i]!);
  });
}

function advance(rows: Allocation[], through: number, balance: Prisma.Decimal) {
  coverExisting(rows, balance);
  allocate(rows, rows.map(a => Math.max(0, Math.ceil((through - a.start) / MINUTE))), balance);
}

export function planOrderFunding(input: FundingOrder[], changes: BalanceChange[], totalBalance: Prisma.Decimal, at: Date) {
  const nonnegative = (amount: Prisma.Decimal) => {
    if (!amount.isFinite()) throw new Error('order_host_wallet_mismatch');
    return Prisma.Decimal.max(0, amount);
  };
  const firstEvent = changes[0]?.occurredAt ?? at;
  const rows: Allocation[] = input.map(row => {
    if (!row.unitPrice.isFinite() || row.unitPrice.lt(0)) throw new Error('order_funding_invalid_price');
    if (!Number.isInteger(row.chargedMinutes) || row.chargedMinutes < 0) throw new Error('order_funding_invalid_minutes');
    const origin = row.stopwatchStartAt ?? row.acceptedAt ?? row.createdAt;
    const start = row.billableStartAt?.getTime() ?? origin.getTime() + 5 * MINUTE;
    // Older binaries might have accrued several more minutes between the schema
    // rollout and this first checkpoint. Do not place those holds before a top-up
    // that actually paid for them; replay the remaining minutes chronologically.
    const baseline = row.fundingCheckedAt ? at : firstEvent;
    const minutes = Math.min(row.chargedMinutes, Math.max(0, Math.ceil((baseline.getTime() - start) / MINUTE)));
    // A historical order can have an explicit billing start earlier than its stopwatch.
    const joined = Math.min(start, (row.acceptedAt ?? origin).getTime());
    return { row, joined, start, minutes, gross: orderAmountForMinutes(row.unitPrice, minutes), stop: row.fundingStoppedAt?.getTime() ?? null };
  });

  // A balance present now may have arrived AFTER a minute had already run out.
  // Each interval is evaluated using the money that was present at that time.
  for (const change of changes) {
    const when = change.occurredAt.getTime();
    const priorBalance = nonnegative(change.balanceBefore);
    advance(rows, when, priorBalance);
    // At an exact tie the expired boundary precedes the incoming wallet change.
    // This gives the same result whether a timer happened to wake at that instant.
    const costAtBoundary = rows.reduce((sum, a) => sum.add(
      a.stop === null && nextMinuteAt(a) === when ? orderAmountForMinutes(a.row.unitPrice, a.minutes + 1) : a.gross
    ), zero());
    if (costAtBoundary.gt(priorBalance)) stopRunningAt(rows, when);
    coverExisting(rows, nonnegative(change.balanceAfter));
  }
  const budget = nonnegative(totalBalance);
  advance(rows, at.getTime(), budget);
  const available = budget.sub(sumHeld(rows));

  // Predict the shared cutoff using the same allocation rule.
  // Predictions never reserve unstarted service or consume the spendable balance.
  const forecast = rows.map(a => ({ ...a }));
  const limits = forecast.map(a => {
    if (a.row.unitPrice.isZero()) return a.minutes;
    const maxRepresentable = Math.max(a.minutes, Math.min(2_147_483_647, Math.floor((MAX_DATE - a.start) / MINUTE)));
    return Math.min(maxRepresentable, budget.add('0.005').mul(60).div(a.row.unitPrice).floor().add(2).toNumber());
  });
  allocate(forecast, limits, budget);
  const orders = new Map<string, { minutes: number; gross: Prisma.Decimal; cutoffAt: Date | null; endedAt: Date | null }>();
  rows.forEach((a, i) => {
    const limit = forecast[i].stop;
    const cutoffAt = limit === null ? null : new Date(limit);
    const endedAt = cutoffAt && cutoffAt <= at ? cutoffAt : null;
    orders.set(a.row.id, { minutes: a.minutes, gross: a.gross, cutoffAt, endedAt });
  });
  return { at, available, orders };
}

export async function orderFundingClockTx(tx: Pick<Tx, '$queryRaw'>) {
  const [clock] = await tx.$queryRaw<Array<{ now: Date }>>`SELECT date_trunc('milliseconds', clock_timestamp()) AS now`;
  return clock.now;
}

async function calculate(tx: Tx, payer: Identity, balance: Prisma.Decimal, requestedAt?: Date) {
  const running = await tx.order.findMany({
    where: { status: 'RUNNING', OR: [{ hostDlmId: payer.dlmId }, ...(payer.discordUserId
      ? [{ hostDlmId: null, hostId: payer.discordUserId }] : [])] }, select: selectOrder,
  });
  // Most purchases have no running order. Their available amount requires no clock query.
  if (!running.length) return { plan: planOrderFunding([], [], balance, requestedAt ?? new Date()), running, cursor: BigInt(0) };
  const at = requestedAt ?? await orderFundingClockTx(tx);
  // Every committing wallet checkpoint updates all running orders together. A newly
  // accepted row has no checkpoint; its service starts after the existing one.
  let cursor = BigInt(0);
  let checkedAt: Date | null = null;
  for (const row of running) {
    if (row.fundingEventCursor != null && row.fundingEventCursor > cursor) cursor = row.fundingEventCursor;
    if (row.fundingCheckedAt && (!checkedAt || row.fundingCheckedAt > checkedAt)) checkedAt = row.fundingCheckedAt;
  }
  const now = checkedAt && checkedAt > at ? checkedAt : at;
  const since = checkedAt ?? new Date(running.reduce((earliest, row) => Math.min(earliest, (row.acceptedAt ?? row.createdAt).getTime()), now.getTime()));
  const changes = await tx.orderFundingBalanceEvent.findMany({
    where: {
      OR: [{ dlmId: payer.dlmId }, ...(payer.discordUserId ? [{ legacyDiscordId: payer.discordUserId }] : [])],
      id: { gt: cursor }, occurredAt: { gte: since, lte: now },
    },
    orderBy: [{ occurredAt: 'asc' }, { id: 'asc' }],
  });
  for (const event of changes) if (event.id > cursor) cursor = event.id;
  return { plan: planOrderFunding(running, changes, balance, now), running, cursor };
}

/** Read-only estimate; callers making financial decisions must lock and sync. */
export async function previewOrderFundingTx(tx: Tx, payer: Identity, balance: Prisma.Decimal, at?: Date) {
  return (await calculate(tx, payer, balance, at)).plan;
}

/** Caller holds the canonical payer wallet lock through all subsequent writes. */
export async function syncOrderFundingTx(tx: Tx, payer: Identity, balance: Prisma.Decimal, at?: Date) {
  const { plan, running, cursor } = await calculate(tx, payer, balance, at);
  if (running.length) {
    // Pair wallet changes in this transaction with this payer's decision time.
    await tx.$queryRaw`SELECT set_config('app.order_funding_payer', ${payer.dlmId}, true),
      set_config('app.order_funding_at', ${plan.at.toISOString()}, true)`;
  }
  for (const row of running) {
    const own = plan.orders.get(row.id)!;
    await tx.order.update({ where: { id: row.id }, data: {
      chargedMinutes: own.minutes, chargedGross: own.gross, cutoffAt: own.cutoffAt,
      fundingStoppedAt: own.endedAt, fundingCheckedAt: plan.at, fundingEventCursor: cursor,
      lastRecalcAt: plan.at,
    } });
  }
  return plan;
}

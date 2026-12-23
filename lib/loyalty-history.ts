import { Prisma, type LoyaltyLedger } from '@prisma/client';

const PAGE_SIZE = 30;
export type SourceDetail =
  | { kind: 'gift'; recipient: string; quantity: string; gift: string; amount: string }
  | { kind: 'order'; recipient: string; number: number; amount: string }
  | { kind: 'shop'; items: { itemName: string; quantity: number }[] };

type SourceRow = {sourceKey: string; recipient: string; gift: string | null; quantity: Prisma.Decimal | null;
  orderNo: number | null; amount: Prisma.Decimal};

type HistoryClient = Pick<Prisma.TransactionClient, '$queryRaw'|'pointShopOrder'>;
type HistoryRow = Pick<LoyaltyLedger,
  'id'|'reason'|'sourceKey'|'delta'|'balanceAfter'|'createdAt'>;

// Source identifiers come from the owner's ledger only. A second ownership
// check on the original payment handles an account change between reads.
export async function sourceDetails(client: HistoryClient, dlmId: string, rows: {sourceKey: string|null; reason: string}[], received = false) {
  const details = new Map<string, SourceDetail>();
  const keys = rows.flatMap(r => r.sourceKey ? [r.sourceKey] : []);
  const gifts = keys.filter(key => key.startsWith('gift:')).map(key => key.slice(5));
  const orders = keys.filter(key => key.startsWith('order:')).map(key => key.slice(6));
  const carts = rows.flatMap(r => r.reason === 'SHOP' && r.sourceKey ? [r.sourceKey] : []);
  if (gifts.length || orders.length) {
    // Only the authenticated payee can see a boss name on the income side.
    // The payer's ID and other private account data never leave this query.

    const sources = await client.$queryRaw<SourceRow[]>`
      WITH src AS (
        SELECT 'gift:'||g.id AS key, g."paymentTransactionId" AS payment,
               g."giftName" AS gift, g.quantity, NULL::integer AS num, g.gross AS amount
        FROM gift_audit g WHERE g.id IN (${Prisma.join(gifts.length ? gifts : [''])})
        UNION ALL
        SELECT 'order:'||a."orderId", a."paymentTransactionId",NULL,NULL,o."displayNo",a.gross
        FROM order_audit a JOIN "Order" o ON a."orderId"=o.id
        WHERE a."orderId" IN (${Prisma.join(orders.length ? orders : [''])})
      )
      SELECT src.key AS "sourceKey", src.gift, src.quantity, src.num AS "orderNo", src.amount,
             coalesce(nullif(m."serverDisplayName",''),CASE WHEN d."discordUserId" IS NOT NULL THEN nullif(d."discordDisplayName",'') END,nullif(d."wechatDisplayName",''),'—') AS recipient
      FROM src JOIN ${received ? Prisma.sql`(
        SELECT "Transid", "createdAt", "fromId" AS "toId", "toId" AS "fromId",
          "toDlmId" AS "fromDlmId", "fromDlmId" AS "toDlmId" FROM "Transaction"
      )` : Prisma.sql`"Transaction"`} t ON t."Transid"=src.payment
      LEFT JOIN "LoyaltyProgram" policy ON policy.id=1 AND t."createdAt"<policy."launchedAt"
      LEFT JOIN "Member" old_giver ON t."fromDlmId" IS NULL AND old_giver."discordUserId"=t."fromId" AND policy.id IS NOT NULL
      LEFT JOIN "Member" old_recipient ON t."toDlmId" IS NULL AND old_recipient."discordUserId"=t."toId" AND policy.id IS NOT NULL
      LEFT JOIN "DlmUser" d ON d."dlmId"=coalesce(t."toDlmId",old_recipient."dlmId")
      LEFT JOIN "Member" m ON m."dlmId"=d."dlmId" AND m."discordUserId"=d."discordUserId"
      WHERE coalesce(t."fromDlmId",old_giver."dlmId")=${dlmId}`;
    for (const row of sources) {
      const base = {recipient: row.recipient, amount: row.amount.toString()};
      if (row.gift && row.quantity) details.set(row.sourceKey, {kind:'gift', ...base, gift: row.gift, quantity: row.quantity.toString()});
      if (row.orderNo !== null) details.set(row.sourceKey, {kind:'order', ...base, number:row.orderNo});
    }
  }
  if (carts.length) {
    const purchases = await client.pointShopOrder.findMany({
      where: {dlmId, cartId: {in:carts}, status: 'SUCCESS'},
      select: {cartId: true, items: {select: {itemName: true, quantity: true}}},
    });
    for (const order of purchases) if (order.cartId) details.set(order.cartId, {kind:'shop',items:order.items});
  }
  return details;
}

export async function loyaltyHistory(client: HistoryClient, dlmId: string, before?: bigint, after?: bigint) {
  // Merging moves both histories without changing their original snapshots.
  // Derive the combined balance from the wallet and newer deltas in one read.
  // Only the requested page and its lookahead need a window calculation.
  const cursor = before !== undefined ? Prisma.sql`AND id < ${before}`
    : after !== undefined ? Prisma.sql`AND id > ${after}` : Prisma.empty;
  const direction = after !== undefined ? Prisma.sql`ASC` : Prisma.sql`DESC`;
  const rows = await client.$queryRaw<HistoryRow[]>`
    WITH selected AS (
      SELECT id, reason, "sourceKey", delta, "createdAt" FROM "LoyaltyLedger"
      WHERE "dlmId"=${dlmId} ${cursor}
      ORDER BY id ${direction} LIMIT ${PAGE_SIZE + 1}
    )
    SELECT s.*, d."loyaltyPoints" - COALESCE((
      SELECT sum(l.delta) FROM "LoyaltyLedger" l
      WHERE l."dlmId"=${dlmId} AND l.id > (SELECT max(id) FROM selected)
    ), 0) - COALESCE(sum(s.delta) OVER (
      ORDER BY s.id DESC ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING
    ), 0) AS "balanceAfter"
    FROM selected s JOIN "DlmUser" d ON d."dlmId"=${dlmId}
    ORDER BY s.id ${direction}`;
  const page = rows.slice(0, PAGE_SIZE);
  if (after !== undefined) page.reverse();
  const details = await sourceDetails(client, dlmId, page.filter(row=>!row.reason.startsWith('MANUAL_')));
  return {
    entries: page.map(row => ({
      reason: row.reason,
      detail: row.sourceKey && !row.reason.startsWith('MANUAL_') ? details.get(row.sourceKey) ?? null : null,
      delta: row.delta.toString(),
      balanceAfter: row.balanceAfter.toString(),
      createdAt: row.createdAt.toISOString(),
    })),
    previous: page.length && (before !== undefined || (after !== undefined && rows.length > PAGE_SIZE)) ? page[0].id.toString() : null,
    next: page.length && (after !== undefined || rows.length > PAGE_SIZE) ? page[page.length - 1].id.toString() : null,
  };
}

export function parseCursor(input?: string | null) {
  if (!input || !/^[1-9]\d{0,18}$/.test(input) || BigInt(input)>BigInt('9223372036854775807')) return undefined;
  return BigInt(input);
}
export type HistoryPage = Awaited<ReturnType<typeof loyaltyHistory>>;

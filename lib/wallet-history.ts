import { Prisma } from '@prisma/client';
import { sourceDetails, type SourceDetail } from './loyalty-history';

type Receipt = { transactionId: string; typeOfTransaction: string };
type Link = { transactionId: string; sourceKey: string; received: boolean; campaigns: Prisma.JsonValue | null };
export type WalletDetail = Exclude<SourceDetail, { kind: 'shop' }> & {
  received?: boolean;
  redemption?: { transactionId: string; special: boolean };
};

// Only exact receipt references can identify a purchase. Two gifts may have
// the same price, time and recipient, and the payer and payee share a label.
export async function walletSourceDetails(
  client: Parameters<typeof sourceDetails>[0],
  dlmId: string,
  receipts: readonly Receipt[],
  allowRedemption = true,
) {
  const details = new Map<string, WalletDetail>();
  if (!dlmId || !receipts.length) return details;
  const ids = new Set(receipts.map(r => r.transactionId));
  const reversals = receipts.some(r => ['订单撤销', '打赏撤销', '优惠返利撤销'].includes(r.typeOfTransaction))
    ? Prisma.sql`
      UNION ALL
      SELECT p.id, 'order:' || a."orderId", r.details->>'workerReversalTransactionId'=p.id
      FROM page p JOIN revert r ON r.status = 'SUCCESS' AND (
        (p.kind = '订单撤销' AND (r.details->>'hostReversalTransactionId' = p.id OR r.details->>'workerReversalTransactionId'=p.id))
        OR (p.kind = '优惠返利撤销' AND r.details->'discountRollback'->>'reversalTransactionId' = p.id)
      )
      JOIN order_audit a ON r."originalTransactionId" = 'ORDER:' || a."orderId"
        AND r.details->>'orderId' = a."orderId"
      UNION ALL
      SELECT p.id, 'gift:' || g.id, r.details->>'receiverReversalTransactionId'=p.id
      FROM page p JOIN revert r ON r.status = 'SUCCESS' AND p.kind = '打赏撤销'
        AND (r.details->>'giverReversalTransactionId' = p.id OR r.details->>'receiverReversalTransactionId'=p.id)
      JOIN gift_audit g ON r."originalTransactionId" = g."individualTransactionId"
        AND r.details->>'originalGiftAuditId' = g.id AND g."giftName" <> '真人试音'`
    : Prisma.empty;
  const links = await client.$queryRaw<Link[]>`
    WITH page AS (
      SELECT "transactionId" AS id, "typeOfTransaction" AS kind FROM "IndividualTransaction"
      WHERE "dlmId" = ${dlmId} AND "transactionId" IN (${Prisma.join([...ids])})
    ), links(id, key, received) AS (
      SELECT p.id, 'order:' || a."orderId", false FROM page p JOIN order_audit a ON a."hostIndividualTransactionId" = p.id
      UNION ALL
      SELECT p.id, 'order:' || a."orderId", true FROM page p JOIN order_audit a ON a."workerIndividualTransactionId" = p.id
      UNION ALL
      SELECT p.id, 'gift:' || g.id, false FROM page p JOIN gift_audit g ON g."individualTransactionId" = p.id AND p.kind <> '试音花费'
      UNION ALL
      SELECT p.id, 'gift:' || g.id, true FROM page p JOIN gift_audit g ON g."receiverTransactionId" = p.id AND p.kind <> '试音收入'
      UNION ALL
      SELECT p.id, 'order:' || c."orderId", false FROM page p JOIN order_discount_audit c ON c."rebateTransactionId" = p.id
      UNION ALL
      SELECT p.id, r."sourceKey", false FROM page p JOIN "PointRedemption" r ON r."refundTransactionId"=p.id
      ${reversals}
    )
    SELECT l.id AS "transactionId", l.key AS "sourceKey", l.received,
      CASE WHEN NOT s.coupon AND NOT s.reversed AND s."redeemedPaid" IS NULL
        AND EXISTS (SELECT 1 FROM "DlmUser" u WHERE u."dlmId" = s."dlmId" AND nullif(u."discordUserId", '') IS NOT NULL)
        THEN w.campaigns END AS campaigns
    FROM links l LEFT JOIN "RedemptionWindow" w ON w."transactionId"=l.id AND w."sourceKey"=l.key
      AND w."settledAt"<=statement_timestamp() AT TIME ZONE 'UTC'
      AND w."expiresAt">statement_timestamp() AT TIME ZONE 'UTC'
    LEFT JOIN "LoyaltySpend" s ON s."sourceKey"=w."sourceKey" AND s."dlmId"=${dlmId}`;
  const unique = new Map<string, Link | null>();
  for (const link of links) {
    if (!ids.has(link.transactionId)) continue;
    unique.set(link.transactionId, unique.has(link.transactionId) ? null : link);
  }
  // Verify actual payment ownership again after a Discord rebind or DLM
  // merge. Public gift anonymity does not hide the payer on a private receipt.
  for (const received of [false, true]) {
    const rows = [...unique.values()].filter((link): link is Link => link != null && Boolean(link.received) === received);
    if (!rows.length) continue;
    const sources = await sourceDetails(client, dlmId,
      [...new Set(rows.map(row => row.sourceKey))].map(sourceKey => ({ sourceKey, reason: 'WALLET' })), received);
    for (const { transactionId, sourceKey, campaigns } of rows) {
      const detail = sources.get(sourceKey);
      if (detail && detail.kind !== 'shop') details.set(transactionId, {
        ...detail, ...(received ? { received: true } : {}),
        ...(allowRedemption && !received && Array.isArray(campaigns) ? { redemption: { transactionId, special: campaigns.length > 0 } } : {}),
      });
    }
  }
  return details;
}

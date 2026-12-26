import { Prisma } from '@prisma/client';
import { formatTransactionType } from './transaction-display';

type Row = { transactionId: string; typeOfTransaction: string };
type Match = { id: string; receipt: string; hasLedger: boolean };

// "积分调整" is also used for changes unrelated to redemption. Only a refund
// receipt with the correct owner and wallet delta can override its label.
// Original payments may link to the same ledger but must retain their own type.
export async function walletTransactionDisplay(
  db: Pick<Prisma.TransactionClient, '$queryRaw'>,
  rows: readonly Row[],
  includePointLinks = false,
) {
  const matches = new Map<string, Match | null>();
  const ids = rows
    .filter((row) => includePointLinks || formatTransactionType(row.typeOfTransaction) === '积分调整')
    .map((row) => row.transactionId);

  // Bound the parameter count on unpaginated XLSX exports.
  for (let offset = 0; offset < ids.length; offset += 2000) {
    const batch = Prisma.join(ids.slice(offset, offset + 2000));
    const purchases = includePointLinks ? Prisma.sql`
      UNION ALL
      SELECT g."individualTransactionId", 'gift:' || g.id FROM gift_audit g
      WHERE g."individualTransactionId" IN (${batch})
      UNION ALL
      SELECT a."hostIndividualTransactionId", 'order:' || a."orderId" FROM order_audit a
      WHERE a."hostIndividualTransactionId" IN (${batch})` : Prisma.empty;
    const hasLedger = includePointLinks ? Prisma.sql`EXISTS (
      SELECT 1 FROM "LoyaltyLedger" l WHERE l."sourceKey" = s."sourceKey"
        AND l."dlmId" = s."dlmId" AND l.reason = 'REDEMPTION'
    )` : Prisma.sql`false`;
    const results = await db.$queryRaw<Match[]>`
      WITH candidates AS (
        SELECT r."refundTransactionId" AS id, r."sourceKey" FROM "PointRedemption" r
        WHERE r."refundTransactionId" IN (${batch})
        ${purchases}
      )
      SELECT c.id, r."refundTransactionId" AS receipt, ${hasLedger} AS "hasLedger"
      FROM candidates c
      JOIN "PointRedemption" r ON r."sourceKey" = c."sourceKey"
      JOIN "LoyaltySpend" s ON s."sourceKey" = r."sourceKey"
      JOIN "IndividualTransaction" w ON w."transactionId" = c.id AND w."dlmId" = s."dlmId"
      JOIN "IndividualTransaction" refund ON refund."transactionId" = r."refundTransactionId"
        AND refund."dlmId" = s."dlmId" AND r.amount > 0
        AND coalesce(refund."deltaAmount", refund."balanceAfter" - refund."balanceBefore") = r.amount`;
    // Conflicting legacy references must not route to an arbitrary purchase.
    for (const match of results) {
      matches.set(match.id, matches.has(match.id) ? null : match);
    }
  }
  return {
    type(row: Row) {
      const match = matches.get(row.transactionId);
      return match && match.receipt === row.transactionId ? '积分抵扣' : formatTransactionType(row.typeOfTransaction);
    },
    pointReceipt(id: string) {
      const match = matches.get(id);
      return includePointLinks && match?.hasLedger ? match.receipt : null;
    },
  };
}

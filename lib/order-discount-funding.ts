import { Prisma } from '@prisma/client';

type FundingAudit = {
  gross: Prisma.Decimal;
  hostFromIncome: Prisma.Decimal;
  hostFromBonus: Prisma.Decimal;
  hostFromRecharge: Prisma.Decimal;
  referralLedgerFacts: Prisma.JsonValue;
};

export function usesBonusWallet(facts: Prisma.JsonValue | undefined) {
  if (facts == null || typeof facts !== 'object' || Array.isArray(facts)) return false;
  if (facts.funding === undefined) return false;
  if (facts.funding !== 'bonusBalance') throw new Error('order_discount_requires_review');
  return true;
}

/** A post-settlement coupon unwinds the last funds spent first. This is
 * equivalent to charging the discounted price in the original transaction.
 * Preserve the original credit policy for pre-split transactions.
 */
export function orderDiscountFunding(audit: FundingAudit | null, amount: Prisma.Decimal) {
  const zero = new Prisma.Decimal(0);
  if (!amount.isFinite() || amount.lte(0) || amount.decimalPlaces() > 4) throw new Error('order_discount_requires_review');
  if (!audit || !usesBonusWallet(audit.referralLedgerFacts)) {
    if (audit?.hostFromBonus?.gt(0)) throw new Error('order_discount_requires_review');
    return { auditVersion: 1, rechargeDelta: amount, bonusBalanceDelta: zero, incomeDelta: zero, totalSpentReduction: zero };
  }
  const { hostFromIncome, hostFromBonus, hostFromRecharge, gross } = audit;
  if (![hostFromIncome, hostFromBonus, hostFromRecharge].every(v => v?.isFinite() && v.gte(0)) ||
      !hostFromIncome.add(hostFromBonus).add(hostFromRecharge).eq(gross) || amount.gt(gross)) {
    throw new Error('order_discount_requires_review');
  }
  const rechargeDelta = Prisma.Decimal.min(amount, hostFromRecharge);
  const bonusBalanceDelta = Prisma.Decimal.min(amount.sub(rechargeDelta), hostFromBonus);
  const incomeDelta = amount.sub(rechargeDelta).sub(bonusBalanceDelta);
  return { auditVersion: 2, rechargeDelta, bonusBalanceDelta, incomeDelta, totalSpentReduction: amount.sub(bonusBalanceDelta) };
}

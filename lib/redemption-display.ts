// These are display aliases only. Keep the original reason in audit records
// so a reward recalculation, a refund and a reversed payment stay distinct.
export const redemptionCopy = {
  title: '超级积分抵扣',
  changed: '积分已发生变化，请重新确认。',
  emoji: '/brand/loyalty/dlm_super.png',
} as const;

export function redemptionSourceLabel(reason: string) {
  switch (reason) {
    case 'REDEMPTION':
    case '积分抵扣':
      return '积分抵扣';
    case 'REDEMPTION_ADJUSTMENT':
    case 'REDEMPTION_REFUND':
    case 'REDEMPTION_REVERSAL':
    case '积分抵扣奖励调整':
    case '积分抵扣返还':
    case '积分抵扣撤销':
    case '积分调整':
      return '积分调整';
    default:
      return null;
  }
}

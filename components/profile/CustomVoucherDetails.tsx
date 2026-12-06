import React from 'react';
import { normalizeVoucherDecimal, type CustomVoucherRule } from '@/lib/custom-voucher';

const displayDiscount = (payRate: string) => String(Number((Number(payRate) * 10).toFixed(3)));

export function CustomVoucherDetails({ rule, showUsage = false, className = '' }: {
  rule: CustomVoucherRule;
  showUsage?: boolean;
  className?: string;
}) {
  const isFreeGift = rule.kind === 'GIFT' && Number(rule.payRate) === 0;
  const summary = rule.kind === 'ORDER_DISCOUNT'
    ? `订单 ${displayDiscount(rule.payRate)} 折，最高返还 ¥${normalizeVoucherDecimal(rule.maxDiscountAmount) ?? rule.maxDiscountAmount}`
    : isFreeGift
      ? `免费赠送「${rule.giftName}」× 1`
      : `「${rule.giftName}」${displayDiscount(rule.payRate)} 折 × 1`;

  return <div className={`space-y-2 break-words text-sm ${className}`}>
    <p className="font-medium text-[#785700]">{summary}</p>
    {showUsage && <div className="space-y-1 text-xs leading-5 text-gray-600">
      {rule.kind === 'ORDER_DISCOUNT' ? (
        <p>订单结束后使用，优惠返还至余额。每单限用一张，前 5 分钟不参与优惠。</p>
      ) : (
        <>
          <p>每张券用于赠送 1 份指定礼物，使用前需绑定 Discord 账号。</p>
          {!isFreeGift && <p>按赠送时的礼物价格计算优惠，优惠后的金额从可用余额扣除。</p>}
        </>
      )}
    </div>}
  </div>;
}

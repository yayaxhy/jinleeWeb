import Image from 'next/image';
import { redemptionCopy } from '@/lib/redemption-display';

export function SuperRedemptionLabel() {
  return (
    <span className="inline-flex items-center gap-1.5 align-middle">
      <Image src={redemptionCopy.emoji} alt="" width={24} height={24} unoptimized />
      {redemptionCopy.title}
    </span>
  );
}

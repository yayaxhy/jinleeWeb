export const MANUAL_WECHAT_REQUEST_CONFLICT = '这次提交的内容和上次不同，本次未执行。请核对记录后再提交。';

export const normalizeManualWechatRequestId = (value: unknown) =>
  String(value ?? '').trim().slice(0, 120);

// Prisma reports transaction conflicts differently for model writes and
// SELECT ... FOR UPDATE. Only recheck requests after a known rollback.
export function isManualRequestRace(error: unknown) {
  if (typeof error !== 'object' || !error || !('code' in error)) return false;
  if (error.code === 'P2002' || error.code === 'P2034') return true;
  if (error.code !== 'P2010' || !('meta' in error)) return false;
  const sqlState = (error.meta as { code?: unknown } | null)?.code;
  return sqlState === '40001' || sqlState === '40P01';
}

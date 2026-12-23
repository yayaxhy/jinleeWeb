import { getCurrentDlmUser } from '@/lib/current-dlm-user';
import { isSameOriginKnowledgeWrite } from '@/lib/knowledge-validation';
import { prisma } from '@/lib/prisma';
import { redeemPoints, RedemptionError, redemptionErrors, redemptionSuccess, validReceipt } from '@/lib/point-redemption';
import { messages } from '@/lib/loyalty-console';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

function send(data: unknown, status = 200) {
  return Response.json(data, { status, headers: { 'Cache-Control': 'private, no-store' } });
}

export async function POST(request: Request) {
  if (!isSameOriginKnowledgeWrite(request, process.env.SITE_ORIGIN ?? process.env.NEXT_PUBLIC_SITE_URL ?? process.env.NEXTAUTH_URL) ||
    request.headers.get('content-type')?.split(';')[0].trim() !== 'application/json')
    return send({ error: messages.forbidden }, 403);
  const user = await getCurrentDlmUser();
  if (!user) return send({ error: messages.expired }, 401);
  if (!user.discordUserId) return send({ error: messages.forbidden }, 403);
  const body = await request.json().catch(() => null);
  if (!body || !validReceipt(body.transactionId) || !['quote', 'confirm'].includes(body.action) ||
    (body.action === 'confirm' && (!Number.isSafeInteger(body.index) || body.index < 0 ||
      typeof body.version !== 'string' || !/^[a-zA-Z0-9_-]{22}$/.test(body.version))))
    return send({ error: redemptionErrors.changed }, 400);
  try {
    const result = await redeemPoints(prisma, {
      dlmId: user.dlmId, discordUserId: user.discordUserId, sessionVersion: user.dlmUser.sessionVersion,
    }, {
      transactionId: body.transactionId,
      confirm: body.action === 'confirm' ? { version: body.version, index: body.index } : undefined,
    });
    if (result.quote) return send({ quote: result.quote });
    return send({ success: redemptionSuccess(result.redeemed) });
  } catch (error) {
    if (error instanceof RedemptionError) return send({ error: error.message, code: error.code }, 409);
    console.error('[point-redemption]', error);
    return send({ error: body.action === 'quote' ? messages.loadFailed : messages.unknown }, 503);
  }
}

import { resolveGiftOwner } from '@/lib/gift-loyalty-owner';
import { Prisma } from '@prisma/client';
import { canManagePointShop } from '@/lib/admin';
import { getServerSession } from '@/lib/session';
import { isSameOriginKnowledgeWrite } from '@/lib/knowledge-validation';
import { prisma } from '@/lib/prisma';
import { checkResult, LoyaltyError, object, requireValue, text, type Input, type Tx } from '@/lib/loyalty-actions';
import { changeRule, configuration } from '@/lib/loyalty-rules';
import { lookupAccount, adjustPoints } from '@/lib/loyalty-accounts';
import { pointTrial, previewShop, contribution, voucherSources, voucherTrial } from '@/lib/loyalty-trials';
import { analysis, auditPage, giftList, ledgerPage, redemptionReport } from '@/lib/loyalty-reports';
import { messages as m } from '@/lib/loyalty-console';
import { businessDay } from '@/lib/loyalty-spend';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

function send(data: unknown, status = 200) {
  return Response.json(data, { status, headers: { 'Cache-Control': 'private, no-store' } });
}
async function query(tx: Tx, input: Input, actor: string) {
  await tx.$executeRaw`SET TRANSACTION READ ONLY`;
  const day = businessDay(new Date());
  switch (input.query) {
    case 'configuration':
      return configuration(tx, day);
    case 'giftOwner': {
      const owner = await resolveGiftOwner(tx, '老板', text(input.term));
      requireValue(owner.valid && owner.dlmId, '未找到该老板，请检查 DLM ID 或 Discord ID。');
      return lookupAccount(tx, owner.dlmId, 'DLM');
    }
    case 'owner':
      return lookupAccount(tx, input.term, input.type);
    case 'balance':
      return contribution(tx, (await lookupAccount(tx, input.dlmId, 'DLM')).dlmId);
    case 'ledger':
      return ledgerPage(tx, input);
    case 'audit':
      return auditPage(tx, input);
    case 'gifts':
      return giftList(tx);
    case 'preview':
      return previewShop(tx, input, day);
    case 'points':
      return pointTrial(tx, input);
    case 'sources':
      return voucherSources(tx, (await lookupAccount(tx, input.dlmId, 'DLM')).dlmId, text(input.day));
    case 'voucher':
      return voucherTrial(tx, input);
    case 'redemptions':
      return redemptionReport(tx, input);
    case 'analysis':
      return analysis(tx, input);
    case 'result':
      return checkResult(tx, actor, text(input.id));
    default:
      throw new LoyaltyError(m.error);
  }
}
async function handle(request: Request) {
  const session = await getServerSession();
  const actor = session?.discordId;
  if (!actor) return send({ error: m.expired }, 401);
  if (!canManagePointShop(actor)) return send({ error: m.forbidden }, 403);
  let writing = false;
  try {
    let input: Input = { query: 'configuration' };
    if (request.method === 'POST') {
      if (
        !isSameOriginKnowledgeWrite(
          request,
          process.env.SITE_ORIGIN ?? process.env.NEXT_PUBLIC_SITE_URL ?? process.env.NEXTAUTH_URL,
        )
      )
        return send({ error: m.forbidden }, 403);
      requireValue(request.headers.get('content-type')?.split(';')[0].trim() === 'application/json', m.error);
      const body = await request.text();
      requireValue(body.length <= 1024 * 1024, m.error);
      input = object(
        await Promise.resolve()
          .then(() => JSON.parse(body))
          .catch(() => null),
      );
    }
    if (input.query)
      return send(
        await prisma.$transaction((tx) => query(tx, input, actor), {
          isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead,
          timeout: 20000,
        }),
      );
    writing = true;
    if (['ADD', 'DEBIT', 'CORRECT'].includes(text(input.action)))
      return send(await adjustPoints(prisma, actor, input));
    return send(await changeRule(prisma, actor, input));
  } catch (error) {
    if (error instanceof LoyaltyError) return send({ error: error.message }, 400);
    console.error(
      '[loyalty] request failed',
      error instanceof Prisma.PrismaClientKnownRequestError ? error.code : 'unknown',
    );
    return send({ error: writing ? m.unknown : m.error }, 503);
  }
}
export const GET = handle;
export const POST = handle;

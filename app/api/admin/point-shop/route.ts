import { NextResponse } from 'next/server';
import { canManagePointShop } from '@/lib/admin';
import { getServerSession } from '@/lib/session';
import { prisma } from '@/lib/prisma';
import { isSameOriginKnowledgeWrite } from '@/lib/knowledge-validation';
import { messages as m } from '@/lib/loyalty-console';
import { LoyaltyError } from '@/lib/loyalty-actions';
import { PointShopAdminError, readPointShopAdmin, saveAuditedPointShopItem } from '@/lib/point-shop-admin';
import { CopyImageStorageError } from '@/lib/editable-copy-image-storage';
import { copyImageFailureMessage } from '@/lib/editable-copy-image-policy';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

async function authorized() {
  const session = await getServerSession();
  return canManagePointShop(session?.discordId);
}
function failure(error: unknown) {
  if (error instanceof CopyImageStorageError) return NextResponse.json({ error: copyImageFailureMessage(error.code) }, { status: 400 });
  if (error instanceof PointShopAdminError) return NextResponse.json({ error: error.message }, { status: error.status });
  if ((error as { code?: string })?.code === 'P2034') {
    return NextResponse.json({ error: '该券已被修改，请刷新后重试' }, { status: 409 });
  }
  console.error('[admin/point-shop] read failed');
  return NextResponse.json({ error: '操作失败，请重试' }, { status: 503 });
}
export async function GET() {
  if (!await authorized()) return NextResponse.json({ error: '操作失败，请重试' }, { status: 403 });
  try { return NextResponse.json(await readPointShopAdmin(prisma), { headers: { 'Cache-Control': 'no-store' } }); }
  catch (error) { return failure(error); }
}
async function write(request: Request, create: boolean) {
  const actor=(await getServerSession())?.discordId;
  if (!actor) return NextResponse.json({ error:m.expired }, {status:401});
  if (!canManagePointShop(actor) || !isSameOriginKnowledgeWrite(request, process.env.SITE_ORIGIN ?? process.env.NEXT_PUBLIC_SITE_URL ?? process.env.NEXTAUTH_URL)) {
    return NextResponse.json({ error:m.forbidden }, {status:403});
  }
  try {
    const result=await saveAuditedPointShopItem(prisma,actor,await request.json().catch(()=>null),create);
    if(!result.ok)return NextResponse.json({error:result.message},{status:result.message.includes('已被修改')?409:400});
    return NextResponse.json(result);
  } catch (error) {
    if (error instanceof LoyaltyError) return NextResponse.json({ error:error.message }, {status:400});
    if (error instanceof PointShopAdminError || error instanceof CopyImageStorageError) return failure(error);
    return NextResponse.json({ error:m.unknown }, {status:503});
  }
}
export const POST = (request: Request) => write(request, true);
export const PATCH = (request: Request) => write(request, false);

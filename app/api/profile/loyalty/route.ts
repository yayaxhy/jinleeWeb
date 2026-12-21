import { NextResponse } from 'next/server';
import { getCurrentDlmUser } from '@/lib/current-dlm-user';
import { loyaltyHistory, parseCursor } from '@/lib/loyalty-history';
import { prisma } from '@/lib/prisma';

export const dynamic = 'force-dynamic';

export async function GET(request: Request) {
  const identity = await getCurrentDlmUser(request);
  if (!identity) return NextResponse.json({error: 'unauthorized'}, {status: 401});
  const params = new URL(request.url).searchParams;
  const before = parseCursor(params.get('before'));
  const after = parseCursor(params.get('after'));
  if ((params.has('before') && !before) || (params.has('after') && !after) || (before && after)) {
    return NextResponse.json({error: 'invalid_payload'}, {status: 400});
  }
  const page = await loyaltyHistory(prisma, identity.dlmId, before, after);
  return NextResponse.json(page, {headers: {'Cache-Control': 'private, no-store'}});
}

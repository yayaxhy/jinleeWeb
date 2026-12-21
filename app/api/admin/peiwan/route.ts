import { Prisma } from '@prisma/client';
import { NextResponse } from 'next/server';
import { canEditPeiwanInfo, isHowardReadOnlyDiscordId } from '@/lib/admin';
import { prisma } from '@/lib/prisma';
import { buildPeiwanDataObject, normalizePeiwanPayload } from '@/lib/peiwan/payload';
import { getServerSession } from '@/lib/session';
import { getNextPeiwanId, upsertPeiwanMember } from '@/lib/peiwan/registerPeiwan';

const peiwanIdConflict = () => NextResponse.json({ error: '该陪玩 ID 已被占用' }, { status: 409 });

const ensurePeiwanWriteSession = async () => {
  const session = await getServerSession();
  if (!session?.discordId || !canEditPeiwanInfo(session.discordId)) {
    return null;
  }
  if (isHowardReadOnlyDiscordId(session.discordId)) {
    return null;
  }
  return session;
};

export async function POST(request: Request) {
  const session = await ensurePeiwanWriteSession();
  if (!session) {
    return NextResponse.json({ error: '无权访问' }, { status: 403 });
  }

  try {
    const body = await request.json();
    const payload = normalizePeiwanPayload(body, { allowPeiwanId: true });
    const { discordUserId, peiwanId } = payload;

    const existing = await prisma.pEIWAN.findUnique({ where: { discordUserId } });
    if (existing) {
      return NextResponse.json({ error: '该 Discord ID 已存在陪玩资料' }, { status: 409 });
    }
    if (peiwanId) {
      const idConflict = await prisma.pEIWAN.findUnique({ where: { PEIWANID: peiwanId } });
      if (idConflict) return peiwanIdConflict();
    }

    const data = buildPeiwanDataObject(payload);
    // Creating a Member can provision a DLM account. If profile creation
    // fails, roll back the new account and any status change with it.
    const created = await prisma.$transaction(async (tx) => {
      await upsertPeiwanMember(tx, discordUserId);
      const nextPeiwanId = peiwanId ?? (await getNextPeiwanId(tx));
      return tx.pEIWAN.create({
        data: {
          PEIWANID: nextPeiwanId,
          discordUserId,
          baseCommissionRate: payload.commissionRate.toString(),
          ...data,
        },
        select: { PEIWANID: true, type: true },
      });
    });

    return NextResponse.json({ peiwanId: created.PEIWANID, type: created.type }, { status: 201 });
  } catch (error) {
    // Another admin may have submitted the same suggestion after the initial check.
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
      const target = error.meta?.target;
      if (Array.isArray(target) && target.includes('PEIWANID')) return peiwanIdConflict();
    }
    return NextResponse.json({ error: (error as Error).message }, { status: 400 });
  }
}

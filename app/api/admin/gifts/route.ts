import { NextRequest, NextResponse } from 'next/server';
import crypto from 'crypto';
import fs from 'fs/promises';
import path from 'path';
import { Prisma } from '@prisma/client';
import { resolveGiftOwner, giftOwnerView, giftOwnerSelection, boundGiftOwnerView } from '@/lib/gift-loyalty-owner';
import { prisma } from '@/lib/prisma';
import { getServerSession } from '@/lib/session';
import { canManageGifts, canManagePointShop } from '@/lib/admin';
import { isSameOriginKnowledgeWrite } from '@/lib/knowledge-validation';
import { LoyaltyError, runOperation, requireValue, text, type Audit, type Tx } from '@/lib/loyalty-actions';
import { messages as m, tabs } from '@/lib/loyalty-console';

export const runtime = 'nodejs';

const ALLOWED_EXTS = new Set(['.png', '.jpg', '.jpeg', '.gif']);
const TARGET_DIR = path.join(process.cwd(), 'public', 'gift-wall');

const toBuffer = async (file: File) => Buffer.from(await file.arrayBuffer());

const resolveFileName = (giftName: string, ext: string) => {
  const hash = crypto.createHash('sha1').update(giftName).digest('hex').slice(0, 12);
  return `gift_${hash}${ext}`;
};

const normalizeCategory = (value: string) => {
  const trimmed = value.trim();
  return trimmed ? trimmed : '默认';
};

const parsePrice = (raw: string, required: boolean) => {
  const trimmed = raw.trim();
  if (!trimmed) {
    return required ? { error: '请填写礼物价格' } : { price: null };
  }
  const numeric = Number(trimmed);
  if (!Number.isFinite(numeric) || numeric <= 0) {
    return { error: '礼物价格必须大于 0' };
  }
  return { price: new Prisma.Decimal(trimmed) };
};

const parseRate = (raw: string, required: boolean) => {
  const trimmed = raw.trim();
  if (!trimmed) {
    return required ? { error: '请填写 rate' } : { rate: null };
  }
  const numeric = Number(trimmed);
  if (!Number.isFinite(numeric) || numeric < 0) {
    return { error: 'rate 必须为 0 或正数' };
  }
  return { rate: new Prisma.Decimal(trimmed) };
};

const giftInclude = { giftImage: true, loyaltyOwners: { select: giftOwnerSelection } } as const;
const serializeGift = async (
  gift: {
    GiftName: string;
    loyaltyOwners: Parameters<typeof giftOwnerView>[0];
    price: Prisma.Decimal | null;
    url_link: string | null;
    rate: Prisma.Decimal | null;
    active: boolean;
    staffOnlyGift: boolean;
  },
  image: { fileName: string; category: string } | null,
  binding: boolean,
) => ({
  name: gift.GiftName,
  ...(binding
    ? await boundGiftOwnerView(gift.loyaltyOwners, undefined, prisma)
    : giftOwnerView(gift.loyaltyOwners)),
  price: gift.price?.toString() ?? '',
  urlLink: gift.url_link ?? '',
  rate: gift.rate?.toString() ?? '',
  active: gift.active,
  staffOnlyGift: gift.staffOnlyGift,
  category: image?.category ?? '默认',
  imageUrl: image?.fileName ? `/gift-wall/${image.fileName}` : null,
});

type GiftRow = Prisma.GiftGetPayload<{ include: typeof giftInclude }>;
class GiftError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}
const missing = '未找到该老板，请检查 DLM ID 或 Discord ID。';

async function handle(request: NextRequest) {
  const session = await getServerSession();
  const actor = session?.discordId;
  if (!actor || !canManageGifts(actor)) return NextResponse.json({ error: '无权访问' }, { status: 403 });
  const canBind = canManagePointShop(actor);
  const create = request.method === 'POST',
    remove = request.method === 'DELETE';
  const form = remove ? new FormData() : await request.formData();
  if (remove) {
    const body = await request.json().catch(() => null);
    for (const key of ['giftName', 'requestId', 'expectedOwner', 'targetOwner', 'reason']) {
      if (typeof body?.[key] === 'string') form.set(key, body[key]);
    }
  }
  const name = text(form.get('giftName'));
  if (!name) return NextResponse.json({ error: '缺少礼物名' }, { status: 400 });
  const target = text(form.get('newGiftName')) || name;
  const id = text(form.get('requestId'));
  const file = form.get('file');
  const hasFile = file instanceof File && file.size > 0;
  let newFile = '',
    previousFile = '';
  if (
    id &&
    (!canBind ||
      !isSameOriginKnowledgeWrite(
        request,
        process.env.SITE_ORIGIN ?? process.env.NEXT_PUBLIC_SITE_URL ?? process.env.NEXTAUTH_URL,
      ))
  ) {
    return NextResponse.json({ error: m.forbidden }, { status: 403 });
  }
  const save = async (tx: Tx, audit?: Audit): Promise<GiftRow | null> => {
    await tx.$executeRaw`SELECT 1 FROM "Gift" WHERE "GiftName"=${name} FOR UPDATE`;
    const existing = await tx.gift.findUnique({ where: { GiftName: name }, include: giftInclude });
    if (create && existing) throw new GiftError('礼物已存在', 409);
    if (!create && !existing)
      throw new GiftError(remove ? '该礼物已删除或不存在，请刷新页面' : '未找到该礼物', 404);
    if (target !== name && (await tx.gift.findUnique({ where: { GiftName: target } })))
      throw new GiftError('礼物名已存在', 409);
    const category = form.has('category')
      ? normalizeCategory(text(form.get('category')))
      : (existing?.giftImage?.category ?? '默认');
    const original = existing?.loyaltyOwners[0]?.dlmId ?? '';
    const impact = remove || target !== name || category !== (existing?.giftImage?.category ?? '默认');
    if (!canBind) {
      requireValue(!original || !impact, m.bound);
      requireValue(!text(form.get('ownerId')), m.forbidden);
    }
    let owner = original;
    if (remove || category !== '老板') owner = '';
    else if (canBind && form.has('ownerId')) {
      const resolved = await resolveGiftOwner(tx, category, text(form.get('ownerId')));
      requireValue(resolved.valid, missing);
      owner = resolved.dlmId ?? '';
    }
    if (original !== owner || audit) {
      requireValue(
        canBind &&
          audit &&
          original === text(form.get('expectedOwner')) &&
          owner === text(form.get('targetOwner')),
      );
      audit.before = { gift: name, owner: original };
      audit.after = { gift: target, owner };
    }
    if (remove) {
      await tx.gift.delete({ where: { GiftName: name } });
      return null;
    }
    const price = parsePrice(text(form.get('price')), create);
    const rate = parseRate(text(form.get('rate')), false);
    if ('error' in price) throw new GiftError(price.error!, 400);
    if ('error' in rate) throw new GiftError(rate.error!, 400);
    const bool = (key: string) => ['true', '1', 'on'].includes(text(form.get(key)));
    const fields = {
      ...(form.has('price') ? { price: price.price } : {}),
      ...(rate.rate ? { rate: rate.rate } : {}),
      ...(form.has('urlLink') ? { url_link: text(form.get('urlLink')) || null } : {}),
      ...(form.has('active') ? { active: bool('active') } : {}),
      ...(form.has('staffOnlyGift') ? { staffOnlyGift: bool('staffOnlyGift') } : {}),
    };
    if (hasFile) {
      const ext = path.extname(file.name).toLowerCase();
      if (!ALLOWED_EXTS.has(ext)) throw new GiftError(`不支持的文件类型：${ext}`, 400);
      await fs.mkdir(TARGET_DIR, { recursive: true });
      newFile = resolveFileName(target + '-' + crypto.randomUUID(), ext);
      previousFile = existing?.giftImage?.fileName ?? '';
      await fs.writeFile(path.join(TARGET_DIR, newFile), await toBuffer(file));
    }
    if (create) await tx.gift.create({ data: { GiftName: name, ...fields } });
    else {
      await tx.gift.update({
        where: { GiftName: name },
        data: { ...fields, ...(target !== name ? { GiftName: target } : {}) },
      });
      if (target !== name)
        await tx.giftAudit.updateMany({ where: { giftName: name }, data: { giftName: target } });
    }
    if (create || hasFile || form.has('category'))
      await tx.giftImage.upsert({
        where: { giftName: target },
        create: { giftName: target, fileName: newFile, category },
        update: { category, ...(newFile ? { fileName: newFile, uploadedAt: new Date() } : {}) },
      });
    if (owner !== original) {
      if (owner)
        await tx.giftLoyaltyOwner.upsert({
          where: { giftName: target },
          create: { giftName: target, dlmId: owner },
          update: { dlmId: owner },
        });
      else await tx.giftLoyaltyOwner.deleteMany({ where: { giftName: target } });
    }
    return tx.gift.findUniqueOrThrow({ where: { GiftName: target }, include: giftInclude });
  };
  try {
    let result: GiftRow | null;
    if (id) {
      const fields: Record<string, string> = {};
      for (const key of new Set(form.keys())) fields[key] = text(form.get(key));
      if (hasFile)
        fields.file =
          crypto
            .createHash('sha256')
            .update(await toBuffer(file))
            .digest('hex') + path.extname(file.name);
      const record = await runOperation(
        prisma,
        actor,
        { id, action: 'OWNER', method: request.method, fields, reason: fields.reason },
        { action: 'OWNER', module: tabs[2], subject: name },
        async (tx, _day, audit) => {
          try {
            await save(tx, audit);
          } catch (error) {
            if (error instanceof GiftError) throw new LoyaltyError(error.message);
            if (error instanceof Prisma.PrismaClientKnownRequestError) {
              if (error.code === 'P2002') throw new LoyaltyError(create ? '礼物已存在' : '礼物名已存在');
              if (error.code === 'P2003' && remove)
                throw new LoyaltyError('该礼物仍有关联资料，暂时无法删除，请先下架');
            }
            throw error;
          }
          return { message: m.repeat };
        },
      );
      if (!record.ok) {
        if (newFile) await fs.unlink(path.join(TARGET_DIR, newFile)).catch(() => {});
        return NextResponse.json({ error: record.message }, { status: 409 });
      }
      if (record.duplicate) return NextResponse.json({ ok: true, duplicate: true });
      result = remove
        ? null
        : await prisma.gift.findUniqueOrThrow({ where: { GiftName: target }, include: giftInclude });
    } else result = await prisma.$transaction((tx) => save(tx), { timeout: 20000 });
    if (previousFile && previousFile !== newFile && path.basename(previousFile) === previousFile) {
      await fs.unlink(path.join(TARGET_DIR, previousFile)).catch(() => {});
    }
    if (!result) return NextResponse.json({ ok: true, giftName: name });
    const gift = await serializeGift(
      canBind ? result : { ...result, loyaltyOwners: [] },
      result.giftImage,
      !!id && !!result.loyaltyOwners.length,
    );
    return NextResponse.json({ ok: true, gift });
  } catch (error) {
    if (error instanceof LoyaltyError || error instanceof GiftError)
      return NextResponse.json(
        { error: error.message },
        { status: error instanceof GiftError ? error.status : 409 },
      );
    if (error instanceof Prisma.PrismaClientKnownRequestError) {
      if (error.code === 'P2002')
        return NextResponse.json({ error: create ? '礼物已存在' : '礼物名已存在' }, { status: 409 });
      if (error.code === 'P2003' && remove)
        return NextResponse.json({ error: '该礼物仍有关联资料，暂时无法删除，请先下架' }, { status: 409 });
    }
    console.error('[admin/gifts] save failed');
    return NextResponse.json(
      { error: id ? m.unknown : remove ? '删除失败，请稍后重试' : m.error },
      { status: 500 },
    );
  }
}
export const POST = handle;
export const PATCH = handle;
export const DELETE = handle;

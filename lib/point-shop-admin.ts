import { isBlockedCrown, loadShopTermsTx, quoteListing } from './loyalty-shop';
import { LoyaltyError, runOperation, requireValue, text, type Tx } from './loyalty-actions';
import { tabs, messages as m } from './loyalty-console';
import { randomUUID } from 'node:crypto';
import { Prisma, type PrismaClient } from '@prisma/client';
import { normalizeVoucherDecimal, parseCustomVoucherRule, type CustomVoucherRule } from './custom-voucher';
import type { PointShopAdminData } from './point-shop-admin-types';
import { assertCopyImagesExist, copyImageName } from './editable-copy-image-storage';

export class PointShopAdminError extends Error {
  constructor(message: string, readonly status: number) { super(message); }
}
const invalid = () => new PointShopAdminError('请检查填写内容', 400);
const conflict = () => new PointShopAdminError('该券已被修改，请刷新后重试', 409);
const isRecord = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === 'object' && !Array.isArray(value);
const integer = (value: unknown, min: number, max = 2147483647) =>
  typeof value === 'number' && Number.isInteger(value) && value >= min && value <= max;
function parseImageUrl(value: unknown): string | null {
  if (value === null) return null;
  if (typeof value !== 'string' || !copyImageName(value)) throw invalid();
  return value;
}

export function parsePointShopAdminFields(body: unknown) {
  if (!isRecord(body)) throw invalid();
  const name = typeof body.name === 'string' ? body.name.trim() : '';
  const description = typeof body.description === 'string' ? body.description.trim() : '';
  const pointsCost = normalizeVoucherDecimal(body.pointsCost);
  const rule: CustomVoucherRule | null = body.voucherRule === null ? null : parseCustomVoucherRule(body.voucherRule);
  if (!name || name.length > 100 || description.length > 1000 || !pointsCost || Number(pointsCost) <= 0 ||
      (body.stock !== null && !integer(body.stock, 0)) ||
      !integer(body.couponExpireDays, 1, 36500) || !integer(body.sortOrder, 0) ||
      (Object.hasOwn(body, 'allowAllUsers') && typeof body.allowAllUsers !== 'boolean') ||
      typeof body.isActive !== 'boolean' || (body.voucherRule !== null && !rule)) throw invalid();
  return {
    name, description: description || null, pointsCost: new Prisma.Decimal(pointsCost),
    ...(Object.hasOwn(body, 'imageUrl') ? { imageUrl: parseImageUrl(body.imageUrl) } : {}),
    ...(typeof body.allowAllUsers === 'boolean' ? { allowAllUsers: body.allowAllUsers } : {}),
    stock: body.stock as number | null, couponExpireDays: body.couponExpireDays as number,
    sortOrder: body.sortOrder as number, isActive: body.isActive, voucherRule: rule,
  };
}

export async function readPointShopAdmin(db: Pick<PrismaClient, 'pointShopItem' | 'gift'>): Promise<PointShopAdminData> {
  const [items, gifts] = await Promise.all([
    db.pointShopItem.findMany({
      orderBy: [{ sortOrder: 'asc' }, { createdAt: 'asc' }],
    }),
    db.gift.findMany({
      where: { active: true, staffOnlyGift: false, price: { gt: 0 } },
      select: { GiftName: true }, orderBy: { GiftName: 'asc' },
    }),
  ]);
  return {
    items: items.map((item) => ({
      id: item.id, name: item.name, description: item.description ?? '',
      imageUrl: item.imageUrl,
      allowAllUsers: item.allowAllUsers,
      canEditVoucher: item.deliveryType === 'COUPON' || item.sku === 'BLOCK_STACK_VOUCHER',
      manualRedemption: item.deliveryType === 'MANUAL' && item.sku !== 'BLOCK_STACK_VOUCHER',
      pointsCost: item.pointsCost.toString(), stock: item.stock,
      couponExpireDays: item.couponExpireDays, sortOrder: item.sortOrder,
      isActive: item.isActive, voucherRule: parseCustomVoucherRule(item.voucherRule),
      updatedAt: item.updatedAt.toISOString(),
    })),
    gifts: gifts.map((gift) => gift.GiftName),
  };
}

export async function savePointShopAdmin(
  db: Pick<PrismaClient, '$transaction'>|Tx,
  body: unknown,
  create: boolean,
) {
  if (!isRecord(body)) throw invalid();
  const id = typeof body.id === 'string' ? body.id : '';
  const expectedUpdatedAt = typeof body.expectedUpdatedAt === 'string' ? new Date(body.expectedUpdatedAt) : null;
  const toggleOnly = !create && body.action === 'toggle';
  const imageOnly = !create && body.action === 'image';
  const audienceOnly = !create && body.action === 'audience';
  if (!create && (!id || !expectedUpdatedAt || !Number.isFinite(expectedUpdatedAt.getTime()))) throw invalid();
  if (toggleOnly && typeof body.isActive !== 'boolean') throw invalid();
  if (audienceOnly && typeof body.allowAllUsers !== 'boolean') throw invalid();
  const fields = toggleOnly || imageOnly || audienceOnly ? null : parsePointShopAdminFields(body);
  const imageUrl = imageOnly ? parseImageUrl(body.imageUrl) : fields?.imageUrl;
  if (imageUrl) await assertCopyImagesExist({ imageUrl }, new Set(['imageUrl']));
  if (create && !fields?.voucherRule) throw invalid();

  const apply=async(tx:Tx)=>{
    const current = create ? null : await tx.pointShopItem.findUnique({ where: { id } });
    if (!create && (!current || current.updatedAt.getTime() !== expectedUpdatedAt!.getTime())) throw conflict();
    // Manual items have no coupon editor. Their card can change the audience
    // without gaining access to stock, delivery details or balance products.
    if (audienceOnly && (current?.deliveryType !== 'MANUAL' || current.sku === 'BLOCK_STACK_VOUCHER')) throw invalid();
    const active = audienceOnly ? current?.isActive : fields?.isActive ?? body.isActive;
    if (!imageOnly && active && current?.deliveryType === 'BALANCE') throw new PointShopAdminError(m.balance, 400);
    if (current && !imageOnly && !audienceOnly && current.deliveryType !== 'COUPON' && current.sku !== 'BLOCK_STACK_VOUCHER') throw invalid();
    // Legacy coupons keep their identity and names: some pre-enum gift coupons
    // still use the original name during fulfillment. Never convert them in place.
    if (current && fields && ((current.voucherRule === null) !== (fields.voucherRule === null))) throw invalid();
    if (!imageOnly && current?.voucherRule != null && !parseCustomVoucherRule(current.voucherRule)) throw invalid();
    const rule = fields?.voucherRule ?? parseCustomVoucherRule(current?.voucherRule);
    if(!imageOnly && active && isBlockedCrown({sku:current?.sku??'',name:fields?.name??current?.name??'',
        couponType:current?.couponType??null,voucherRule:rule}))throw new PointShopAdminError(m.crown,400);
    if (!imageOnly && active && rule?.kind === 'GIFT') {
      const gift = await tx.gift.findUnique({ where: { GiftName: rule.giftName } });
      if (!gift?.active || gift.staffOnlyGift || !gift.price?.gt(0)) throw new PointShopAdminError(m.unavailable,400);
    }
    if (create) {
      return tx.pointShopItem.create({ data: {
        ...fields!, imageUrl: fields!.imageUrl ?? null, voucherRule: fields!.voucherRule!,
        sku: `CUSTOM_${randomUUID().replaceAll('-', '').toUpperCase()}`,
        deliveryType: 'COUPON', couponType: null,
      }, select: { id: true } });
    }
    const data = imageOnly ? { imageUrl } : audienceOnly ? { allowAllUsers: body.allowAllUsers as boolean } : fields ? {
      ...fields,
      name: current!.voucherRule === null ? current!.name : fields.name,
      voucherRule: fields.voucherRule ?? Prisma.DbNull,
    } : { isActive: body.isActive as boolean };
    // updatedAt also changes when stock is consumed: a stale inventory editor
    // must not restore units that have already been redeemed.
    const changed = await tx.pointShopItem.updateMany({
      where: { id, updatedAt: expectedUpdatedAt! }, data,
    });
    if (changed.count !== 1) throw conflict();
    return { id };
  };
  return '$transaction' in db ? db.$transaction(apply,{isolationLevel:Prisma.TransactionIsolationLevel.Serializable}):apply(db);
}

export async function saveAuditedPointShopItem(db:PrismaClient,actor:string,body:unknown,create:boolean) {
  if(!isRecord(body))throw invalid();
  const itemId=text(body.id);
  const input={id:text(body.requestId)||randomUUID(),action:'PRODUCT',create,body};
  return runOperation(db,actor,input,{module:tabs[3],action:'PRODUCT',subject:text(body.name)||itemId},async(tx,_day,audit)=>{
    const prior=create?null:await tx.pointShopItem.findUnique({where:{id:itemId}});
    audit.before=prior;
    audit.subject=prior?.name??audit.subject;
    try {
      const {id}=await savePointShopAdmin(tx,body,create);
      const saved=await tx.pointShopItem.findUniqueOrThrow({where:{id}});
      if (saved.isActive && body.action!=='image') {
        requireValue(saved.deliveryType!=='BALANCE',m.balance);
        requireValue(!isBlockedCrown(saved),m.crown);
        requireValue(quoteListing(saved,await loadShopTermsTx(tx,null)),m.unavailable);
      }
      audit.after=saved;
      audit.subject=saved.name;
      return {message:body.action==='toggle'?(saved.isActive?'已上架':'已下架'):'已保存'};
    }catch(error){
      if(error instanceof PointShopAdminError)throw new LoyaltyError(error.message);
      throw error;
    }
  });
}

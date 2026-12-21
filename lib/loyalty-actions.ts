import { createHash, randomUUID } from 'node:crypto';
import { Prisma, type PrismaClient, type LoyaltyOperation } from '@prisma/client';
import { canManagePointShop } from './admin';
import { businessDay } from './loyalty-spend';
import { actionLabels, messages as m, type Action, type Result } from './loyalty-console';

export type Tx = Prisma.TransactionClient;
export type Input = Record<string, unknown>;
export function object(value: unknown): Input {
  return typeof value === 'object' && value && !Array.isArray(value) ? (value as Input) : {};
}
export const text = (v: unknown) => (typeof v === 'string' ? v.trim() : '');
export class LoyaltyError extends Error {}
export function requireValue(value: unknown, message: string = m.changed): asserts value {
  if (!value) throw new LoyaltyError(message);
}
export function reasonOf(v: unknown) {
  const reason = text(v);
  requireValue(reason && Array.from(reason).length <= 200 && !reason.includes('\0'), m.reason);
  return reason;
}
export function decimal(input: unknown, dp: number, maximum: string, message: string, min = '0') {
  const raw = typeof input === 'number' ? String(input) : text(input);
  requireValue(new RegExp('^\\d{1,15}(?:\\.\\d{1,' + dp + '})?$').test(raw), message);
  const number = new Prisma.Decimal(raw);
  requireValue(number.gte(min) && number.lte(maximum), message);
  return number;
}
export function validId(id: string) {
  return /^[a-zA-Z0-9_-]{12,100}$/.test(id);
}
function canonical(input: unknown): string {
  if (Array.isArray(input)) return '[' + input.map(canonical).join(',') + ']';
  if (typeof input === 'object' && input) {
    return (
      '{' +
      Object.keys(input)
        .sort()
        .map((key) => JSON.stringify(key) + ':' + canonical(object(input)[key]))
        .join(',') +
      '}'
    );
  }
  return JSON.stringify(input);
}
export const fingerprint = (value: unknown) => createHash('sha256').update(canonical(value)).digest('hex');
export const json = (value: unknown): Prisma.InputJsonValue =>
  JSON.parse(JSON.stringify(value, (_k, v) => (typeof v === 'bigint' ? v.toString() : v)));

export type Audit = {
  module: string;
  action: Action;
  subject: string;
  before?: unknown;
  after?: unknown;
  related?: string;
  corrects?: string;
};
export type Written = { message: string; balance?: string; delta?: string; ruleId?: number };
type Apply = (tx: Tx, day: string, audit: Audit) => Promise<Written>;
export function replay(previous: LoyaltyOperation) {
  const result = previous.result as unknown as Result;
  return { ...result, duplicate: true };
}

// One receipt covers both the asset change and the audit entry. Serialise
// duplicate IDs across workers before taking the relevant domain locks.
export async function runOperation(
  client: PrismaClient,
  actor: string,
  input: Input,
  audit: Audit,
  apply: Apply,
): Promise<Result> {
  requireValue(canManagePointShop(actor), m.forbidden);
  const id = text(input.id);
  requireValue(validId(id) && Object.hasOwn(actionLabels, audit.action));
  const hash = fingerprint({ actor, input });
  return client.$transaction(
    async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${id},29481))`;
      const previous = await tx.loyaltyOperation.findUnique({ where: { id } });
      const base = { id, actor, fingerprint: hash, reason: text(input.reason).replaceAll('\0', '').slice(0, 400) };
      if (previous) {
        if (previous.actor === actor && previous.fingerprint === hash) return replay(previous);
        const result = { id, ok: false, message: m.conflict };
        await tx.loyaltyOperation.create({
          data: {
            ...base,
            id: randomUUID(),
            action: audit.action,
            module: audit.module,
            subject: previous.subject,
            related: id,
            status: 'REFUSED',
            result,
          },
        });
        return result;
      }
      await tx.$executeRaw`SAVEPOINT loyalty_mutation`;
      let result: Result;
      try {
        if (audit.action !== 'SAVE' && audit.action !== 'DELETE' && audit.action !== 'PRODUCT')
          reasonOf(input.reason);
        result = { id, ok: true, ...(await apply(tx, businessDay(new Date()), audit)) };
      } catch (error) {
        // We can only say "not applied" once the rollback has actually succeeded.
        // If the connection or the transaction is lost, the caller must query
        // the original receipt instead of treating it as a failed write.
        await tx.$executeRaw`ROLLBACK TO SAVEPOINT loyalty_mutation`;
        const adjust = ['ADD', 'DEBIT', 'CORRECT'].includes(audit.action);
        if (!(error instanceof LoyaltyError)) {
          console.error(
            '[loyalty] reverted',
            audit.action,
            error instanceof Prisma.PrismaClientKnownRequestError ? error.code : 'unknown',
          );
        }
        result = {
          id,
          ok: false,
          message: error instanceof LoyaltyError ? error.message : adjust ? m.adjustFailed : m.saveFailed,
        };
      }
      await tx.loyaltyOperation.create({
        data: {
          ...base,
          module: audit.module,
          action: audit.action,
          subject: audit.subject.replaceAll('\0', '').slice(0, 200),
          before: audit.before == null ? undefined : json(audit.before),
          after: result.ok && audit.after != null ? json(audit.after) : undefined,
          related: audit.related,
          corrects: result.ok ? audit.corrects : undefined,
          status: result.ok ? 'SUCCESS' : 'REFUSED',
          result: json(result),
        },
      });
      return result;
    },
    { maxWait: 5000, timeout: 20000 },
  );
}
export async function checkResult(tx: Tx, actor: string, id: string): Promise<Result> {
  requireValue(canManagePointShop(actor), m.forbidden);
  requireValue(validId(id));
  const previous = await tx.loyaltyOperation.findUnique({ where: { id } });
  return previous?.actor === actor
    ? (previous.result as unknown as Result)
    : { id, ok: false, message: m.unknown };
}

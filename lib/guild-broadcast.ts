import { PEIWAN_GAME_OPTIONS } from '../constants/peiwan';

export const BROADCAST_LIMIT = 2000;
export const DISPATCH_LIMIT = 1800;
export const DISPATCH_ROLE_LIMIT = 3;
export type BroadcastMode = 'broadcast' | 'dispatch';
export type DispatchOrder = { url: string; createdAt: number; summary: string };

export type BroadcastRole = { id: string; name: string; color: number };
export type BroadcastEmoji = { id: string; name: string; animated: boolean };
type SingleRole = { roleId: string; roleName: string };
export type BroadcastTarget = Pick<BroadcastRole, 'id' | 'name'>;
// Keep the single-role wire format so pending jobs and older clients still work.
export type BroadcastDraft = (SingleRole | { roleIds: string[] }) & { content: string };
export type BroadcastJob = (SingleRole | { roles: BroadcastTarget[] }) & {
  mode?: 'dispatch';
  id: string;
  content: string;
  state: 'preview' | 'sending' | 'completed';
  total: number;
  success: number;
  failed: number;
};
export type BroadcastCatalog = {
  roles: BroadcastRole[];
  emojis: BroadcastEmoji[];
  active: BroadcastJob | null;
};
export type BroadcastCommand = { mode?: 'dispatch' } & (
  | { action: 'catalog' }
  | { action: 'orders'; mode: 'dispatch' }
  | ({ action: 'preview' } & BroadcastDraft)
  | { action: 'send' | 'status'; id: string }
);

export function broadcastTargets(job: BroadcastJob): BroadcastTarget[] {
  return 'roles' in job ? job.roles : [{ id: job.roleId, name: job.roleName }];
}

const dispatchPriority = ['男陪陪', '女陪陪', '技术陪陪'];
const dispatchGames = new Set([
  ...PEIWAN_GAME_OPTIONS.filter(({ code }) => code !== 'CHAT' && code !== 'SINGER')
    .flatMap(({ code, label }) => [code.toLowerCase(), label.toLowerCase()]),
  '瓦', '无畏契约', '英雄联盟', '永劫无间', '守望先锋', '三角洲行动', '塔科夫', 'cs', 'cs2', 'pubg', 'r6', 'steam',
]);

export function sortDispatchRoles(roles: readonly BroadcastRole[]): BroadcastRole[] {
  const pinned = dispatchPriority.map<BroadcastRole[]>(() => []);
  const games: BroadcastRole[] = [];
  const others: BroadcastRole[] = [];
  for (const role of roles) {
    // Match whole game tags after removing Discord decorations, tiers and trailing notes.
    // Awards containing a game name keep their original position among other roles.
    const name = role.name.normalize('NFKC').toLowerCase().trim()
      .replace(/\([^()]*\)$/, '').replace(/[^a-z0-9\u4e00-\u9fff]/g, '');
    const priority = dispatchPriority.indexOf(name);
    if (priority >= 0) {
      pinned[priority].push(role);
      continue;
    }
    const game = name.replace(/(?:陪玩|陪陪)$/, '').replace(/(?:见习技术|技术|娱乐|大神|魔王护)$/, '');
    if (dispatchGames.has(game)) games.push(role);
    else others.push(role);
  }
  return [...pinned.flat(), ...games, ...others];
}

export function emojiCode(emoji: BroadcastEmoji) {
  return `<${emoji.animated ? 'a' : ''}:${emoji.name}:${emoji.id}>`;
}

export function emojiUrl(emoji: BroadcastEmoji) {
  return `https://cdn.discordapp.com/emojis/${emoji.id}.${emoji.animated ? 'gif' : 'webp'}?size=64&quality=lossless`;
}

export function broadcastUrl(value: string): string | undefined {
  if (!/^https?:\/\/[^/]/i.test(value) || /[\s<>\\]/.test(value)) return;
  try {
    const url = new URL(value);
    if (url.hostname && !url.username && !url.password) return url.href;
  } catch {
    // Incomplete links stay as plain text while typing.
  }
}

// Track only picker insertions. Literal :name: text stays untouched, even if
// two guild emojis have the same name or the catalog changes while editing.
type EmojiRange = { start: number; end: number; emoji: BroadcastEmoji };
export type BroadcastText = {
  text: string;
  ranges: EmojiRange[];
  orderLink?: { start: number; url: string };
};

export function editBroadcastText(
  draft: BroadcastText, text: string, caret: number, inserted?: BroadcastEmoji,
): BroadcastText {
  const shift = text.length - draft.text.length;
  let end = caret - shift;
  if (end < 0 || end > draft.text.length || draft.text.slice(end) !== text.slice(caret)) {
    end = draft.text.length;
    while (end > 0 && end + shift > 0 && draft.text[end - 1] === text[end + shift - 1]) end--;
  }
  let start = 0;
  if (inserted) start = caret - inserted.name.length - 2;
  else while (start < Math.min(end, end + shift) && draft.text[start] === text[start]) start++;

  const ranges = draft.ranges.filter(range => range.end <= start);
  if (inserted) ranges.push({ start, end: caret, emoji: inserted });
  for (const range of draft.ranges) {
    if (range.start >= end) ranges.push({ ...range, start: range.start + shift, end: range.end + shift });
  }
  const next: BroadcastText = { text, ranges };
  const link = draft.orderLink;
  if (link) {
    if (link.start + link.url.length <= start) next.orderLink = link;
    else if (link.start >= end) next.orderLink = { ...link, start: link.start + shift };
  }
  return next;
}

export function discordContent({ text, ranges }: BroadcastText) {
  let content = '';
  let cursor = 0;
  for (const range of ranges) {
    content += text.slice(cursor, range.start) + emojiCode(range.emoji);
    cursor = range.end;
  }
  return content + text.slice(cursor);
}

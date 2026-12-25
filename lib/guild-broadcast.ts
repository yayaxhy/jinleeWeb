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

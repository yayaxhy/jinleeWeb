export const BROADCAST_LIMIT = 2000;

export type BroadcastRole = { id: string; name: string; color: number };
export type BroadcastEmoji = { id: string; name: string; animated: boolean };
export type BroadcastDraft = { roleId: string; roleName: string; content: string };
export type BroadcastJob = BroadcastDraft & {
  id: string;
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
export type BroadcastCommand =
  | { action: 'catalog' }
  | ({ action: 'preview' } & BroadcastDraft)
  | { action: 'send' | 'status'; id: string };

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
export type BroadcastText = { text: string; ranges: EmojiRange[] };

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
  return { text, ranges };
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

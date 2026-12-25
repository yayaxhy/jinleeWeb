import type { BroadcastText } from './guild-broadcast';

const inline = {
  bold: ['**'], italic: ['*'], boldItalic: ['**', '*'], underline: ['__'], strike: ['~~'],
  underlineBold: ['__', '**'], underlineBoldItalic: ['__', '**', '*'],
  spoiler: ['||'], code: ['`'], codeBlock: ['```\n'],
};
const prefixes = {
  h1: '# ', h2: '## ', h3: '### ', subtext: '-# ', quote: '> ', multiQuote: '>>> ',
  bullet: '- ', ordered: '1. ',
};
type LineAction = keyof typeof prefixes;
type InlineAction = keyof typeof inline;
export type FormatAction = LineAction | InlineAction;
export type TextSelection = { start: number; end: number };
export type EditResult = { draft: BroadcastText; selection: TextSelection };
type Change = TextSelection & { value: string };

const graphemes = typeof Intl.Segmenter === 'function'
  ? new Intl.Segmenter(undefined, { granularity: 'grapheme' }) : null;

// Textarea offsets are UTF-16 indices. Keep picker entries, pasted Discord
// emoji codes and complete graphemes intact even when selected only in part.
export function expandSelection(draft: BroadcastText, selection: TextSelection): TextSelection {
  const { text } = draft;
  let start = Math.max(0, Math.min(selection.start, selection.end, text.length));
  let end = Math.min(text.length, Math.max(selection.start, selection.end, 0));
  function expand(from: number, to: number) {
    if (from < start && start < to) start = from;
    if (from < end && end < to) end = to;
  }
  const segments = graphemes?.segment(text);
  for (const index of [start, end]) {
    const segment = segments?.containing(index);
    if (segment) expand(segment.index, segment.index + segment.segment.length);
    else if ((text.codePointAt(index - 1) ?? 0) > 0xffff) expand(index - 1, index + 1);
  }
  for (const mark of draft.ranges) expand(mark.start, mark.end);
  for (const match of text.matchAll(/<a?:[^<>:\n]+:\d+>/g)) expand(match.index, match.index + match[0].length);
  return { start, end };
}

// All edits use offsets in the original string. Moving each untouched range
// by the cumulative delta avoids guessing which of two :name: entries moved.
function apply(draft: BroadcastText, changes: Change[]): BroadcastText {
  if (!changes.length) return draft;
  const ranges: BroadcastText['ranges'] = [];
  let orderLink: BroadcastText['orderLink'];
  let text = '', cursor = 0, mark = 0;
  function copy(until: number) {
    const shift = text.length - cursor;
    const link = draft.orderLink;
    if (link && cursor <= link.start && link.start + link.url.length <= until) {
      orderLink = { ...link, start: link.start + shift };
    }
    while (mark < draft.ranges.length && draft.ranges[mark].end <= until) {
      const { start, end, emoji } = draft.ranges[mark++];
      if (start >= cursor) ranges.push({ start: start + shift, end: end + shift, emoji });
    }
    text += draft.text.slice(cursor, until);
  }
  for (const change of changes) {
    copy(change.start);
    text += change.value;
    cursor = change.end;
  }
  copy(draft.text.length);
  return { text, ranges, ...(orderLink && { orderLink }) };
}

// Only replace a link that the order picker inserted and the author left intact.
export function insertOrderLink(draft: BroadcastText, url: string): EditResult {
  const previous = draft.orderLink;
  const start = previous?.start ?? draft.text.length;
  const newline = !previous && start && !draft.text.endsWith('\n') ? '\n' : '';
  const end = start + (previous?.url.length ?? 0);
  const caret = start + newline.length + url.length;
  const selection = { start: caret, end: caret };
  if (previous?.url === url) return { draft, selection };
  const next = apply(draft, [{ start, end, value: newline + url }]);
  next.orderLink = { start: start + newline.length, url };
  return { draft: next, selection };
}

const markers = ['||', '~~', '__', '**', '*', '```\n', '``', '`'];
const pairs = ['***', ...markers];
const close = (marker: string) => marker === '```\n' ? '\n```' : marker;

function wrappers(text: string, selection: TextSelection) {
  let { start, end } = selection;
  const selected = text.slice(start, end);
  if (selected.trim()) {
    start += selected.length - selected.trimStart().length;
    end -= selected.length - selected.trimEnd().length;
  }
  let left = start, right = end;
  const found = new Set<string>();
  for (;;) {
    const outside = pairs.find(m => text.endsWith(m, left) && text.startsWith(close(m), right));
    const inside = !outside && pairs.find(m => end - start >= 2 * m.length &&
      text.startsWith(m, start) && text.endsWith(close(m), end) &&
      !text.slice(start + m.length, end - m.length).includes(m));
    const marker = outside || inside;
    if (!marker || found.has(marker) || (marker === '***' && found.has('**'))) break;
    if (inside) {
      start += marker.length;
      end -= marker.length;
    } else {
      left -= marker.length;
      right += marker.length;
    }
    if (marker === '***') found.add('**').add('*');
    else found.add(marker);
    if (marker.startsWith('`')) break;
  }
  return { start, end, left, right, found };
}

type Span = ReturnType<typeof wrappers>;

function selectedSpans(text: string, selection: TextSelection, rows: ReturnType<typeof lines>): Span[] {
  const whole = wrappers(text, selection);
  if (selection.start === selection.end || whole.found.size || (rows.length === 1 && !rows[0].prefix)) return [whole];
  // Keep heading, quote and list markers at the beginning of their own
  // lines. Discord stops inline formatting at a block boundary.
  const spans: Span[] = [];
  for (const row of rows) {
    const start = Math.max(selection.start, row.end);
    const end = Math.min(selection.end, row.stop);
    if (start < end && !row.blank) spans.push(wrappers(text, { start, end }));
  }
  return spans.length ? spans : [whole];
}

function includesFormat(span: Span, action: InlineAction) {
  return inline[action].every(m => span.found.has(m)) || (action === 'code' && span.found.has('``'));
}

function toggleInline(draft: BroadcastText, selection: TextSelection, action: InlineAction): EditResult {
  const spans = action === 'codeBlock' ? [wrappers(draft.text, selection)]
    : selectedSpans(draft.text, selection, lines(draft.text, selection));
  const remove = spans.every(span => includesFormat(span, action));
  const changes: Change[] = [];
  for (const { left, right, start, end, found } of spans) {
    if (action === 'code' || action === 'codeBlock') {
      found.delete('```\n');
      found.delete('``');
      found.delete('`');
    }
    for (const marker of inline[action]) {
      if (remove) found.delete(marker);
      else if (action === 'code' && draft.text.slice(start, end).includes('`')) found.add('``');
      else found.add(marker);
    }
    const opening = markers.filter(m => found.has(m));
    changes.push({ start: left, end: start, value: opening.join('') });
    changes.push({ start: end, end: right, value: opening.reverse().map(close).join('') });
  }
  const next = apply(draft, changes);
  const first = spans[0];
  if (spans.length === 1) {
    const start = first.left + changes[0].value.length;
    return { draft: next, selection: { start, end: start + first.end - first.start } };
  }
  const end = spans[spans.length - 1].right + next.text.length - draft.text.length;
  return { draft: next, selection: { start: first.left, end } };
}

function lines(text: string, { start, end }: TextSelection) {
  let offset = start ? text.lastIndexOf('\n', start - 1) + 1 : 0;
  const stop = text.indexOf('\n', Math.max(start, end - 1));
  return text.slice(offset, stop < 0 ? undefined : stop).split('\n').map(line => {
    const prefix = /^(?:#{1,3}|-#|>>>|>| *(?:[-*]|\d+\.)) /.exec(line)?.[0] ?? '';
    const row = { start: offset, end: offset + prefix.length, stop: offset + line.length, prefix, blank: !line.trim() };
    offset += line.length + 1;
    return row;
  });
}

function hasPrefix(prefix: string, action: LineAction) {
  if (action === 'ordered') return /^ *\d+\. $/.test(prefix);
  if (action === 'bullet') return /^ *[-*] $/.test(prefix);
  return prefix === prefixes[action];
}

function toggleLines(draft: BroadcastText, selection: TextSelection, action: LineAction): EditResult {
  const rows = lines(draft.text, selection);
  const targets = action === 'multiQuote' ? rows.slice(0, 1)
    : rows.filter(row => !row.blank || rows.length === 1 || action === 'quote');
  const remove = targets.every(row => hasPrefix(row.prefix, action));
  const changes = targets.map(({ start, end, prefix }, index) => {
    const marker = action === 'ordered' ? (index + 1) + '. ' : prefixes[action];
    const indent = action === 'ordered' || action === 'bullet' ? prefix.match(/^ */)?.[0] ?? '' : '';
    return { start, end, value: indent + (remove ? '' : marker) };
  });
  function move(offset: number) {
    let delta = 0;
    for (const change of changes) {
      if (offset < change.start) break;
      if (offset <= change.end) return change.start + delta + change.value.length;
      delta += change.value.length - (change.end - change.start);
    }
    return offset + delta;
  }
  return { draft: apply(draft, changes), selection: { start: move(selection.start), end: move(selection.end) } };
}

export function activeFormats(draft: BroadcastText, selection: TextSelection): Set<FormatAction> {
  const span = expandSelection(draft, selection);
  const rows = lines(draft.text, span);
  const spans = selectedSpans(draft.text, span, rows);
  const active = new Set<FormatAction>();
  for (const action of Object.keys(inline) as InlineAction[]) {
    if (spans.every(item => includesFormat(item, action))) active.add(action);
  }
  for (const action of Object.keys(prefixes) as LineAction[]) {
    if (action === 'multiQuote' ? hasPrefix(rows[0].prefix, action)
      : rows.some(row => !row.blank) && rows.every(row => row.blank || hasPrefix(row.prefix, action))) active.add(action);
  }
  return active;
}

export function formatSelection(draft: BroadcastText, selection: TextSelection, action: FormatAction): EditResult {
  const span = expandSelection(draft, selection);
  return action in inline ? toggleInline(draft, span, action as InlineAction)
    : toggleLines(draft, span, action as LineAction);
}

export const FONT_STYLES = ['normal', 'bold', 'boldItalic', 'doubleStruck', 'script', 'fraktur', 'fullwidth', 'circled'] as const;
export type FontStyle = typeof FONT_STYLES[number];
const alphabets: Record<FontStyle, string[]> = {
  normal: [...'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz'],
  bold: [...'𝗔𝗕𝗖𝗗𝗘𝗙𝗚𝗛𝗜𝗝𝗞𝗟𝗠𝗡𝗢𝗣𝗤𝗥𝗦𝗧𝗨𝗩𝗪𝗫𝗬𝗭𝗮𝗯𝗰𝗱𝗲𝗳𝗴𝗵𝗶𝗷𝗸𝗹𝗺𝗻𝗼𝗽𝗾𝗿𝘀𝘁𝘂𝘃𝘄𝘅𝘆𝘇'],
  boldItalic: [...'𝘼𝘽𝘾𝘿𝙀𝙁𝙂𝙃𝙄𝙅𝙆𝙇𝙈𝙉𝙊𝙋𝙌𝙍𝙎𝙏𝙐𝙑𝙒𝙓𝙔𝙕𝙖𝙗𝙘𝙙𝙚𝙛𝙜𝙝𝙞𝙟𝙠𝙡𝙢𝙣𝙤𝙥𝙦𝙧𝙨𝙩𝙪𝙫𝙬𝙭𝙮𝙯'],
  doubleStruck: [...'𝔸𝔹ℂ𝔻𝔼𝔽𝔾ℍ𝕀𝕁𝕂𝕃𝕄ℕ𝕆ℙℚℝ𝕊𝕋𝕌𝕍𝕎𝕏𝕐ℤ𝕒𝕓𝕔𝕕𝕖𝕗𝕘𝕙𝕚𝕛𝕜𝕝𝕞𝕟𝕠𝕡𝕢𝕣𝕤𝕥𝕦𝕧𝕨𝕩𝕪𝕫'],
  script: [...'𝓐𝓑𝓒𝓓𝓔𝓕𝓖𝓗𝓘𝓙𝓚𝓛𝓜𝓝𝓞𝓟𝓠𝓡𝓢𝓣𝓤𝓥𝓦𝓧𝓨𝓩𝓪𝓫𝓬𝓭𝓮𝓯𝓰𝓱𝓲𝓳𝓴𝓵𝓶𝓷𝓸𝓹𝓺𝓻𝓼𝓽𝓾𝓿𝔀𝔁𝔂𝔃'],
  fraktur: [...'𝔄𝔅ℭ𝔇𝔈𝔉𝔊ℌℑ𝔍𝔎𝔏𝔐𝔑𝔒𝔓𝔔ℜ𝔖𝔗𝔘𝔙𝔚𝔛𝔜ℨ𝔞𝔟𝔠𝔡𝔢𝔣𝔤𝔥𝔦𝔧𝔨𝔩𝔪𝔫𝔬𝔭𝔮𝔯𝔰𝔱𝔲𝔳𝔴𝔵𝔶𝔷'],
  fullwidth: [...'ＡＢＣＤＥＦＧＨＩＪＫＬＭＮＯＰＱＲＳＴＵＶＷＸＹＺａｂｃｄｅｆｇｈｉｊｋｌｍｎｏｐｑｒｓｔｕｖｗｘｙｚ'],
  circled: [...'ⒶⒷⒸⒹⒺⒻⒼⒽⒾⒿⓀⓁⓂⓃⓄⓅⓆⓇⓈⓉⓊⓋⓌⓍⓎⓏⓐⓑⓒⓓⓔⓕⓖⓗⓘⓙⓚⓛⓜⓝⓞⓟⓠⓡⓢⓣⓤⓥⓦⓧⓨⓩ'],
};
const letters = new Map<string, number>();
for (const alphabet of Object.values(alphabets)) alphabet.forEach((glyph, index) => letters.set(glyph, index));

function convert(text: string, font: FontStyle) {
  return Array.from(text, char => alphabets[font][letters.get(char) ?? -1] ?? char).join('');
}

export function fontSample(font: FontStyle) {
  return convert('DLM Club', font);
}

export function styleSelection(draft: BroadcastText, selection: TextSelection, font: FontStyle): EditResult {
  const { start, end } = expandSelection(draft, selection);
  const changes: Change[] = [];
  let cursor = start;
  function transform(until: number) {
    if (until <= cursor) return;
    const text = draft.text.slice(cursor, until);
    const value = convert(text, font);
    if (text !== value) changes.push({ start: cursor, end: until, value });
  }
  const reserved = /<a?:[^<>:\n]+:\d+>|<t:\d+(?::[a-z])?>|\]\(https?:\/\/[^\s<>)]*\)|(?:https?:\/\/|www\.)[^\s<>]+/gi;
  const protectedSpans: TextSelection[] = [...draft.ranges];
  for (const match of draft.text.matchAll(reserved)) {
    protectedSpans.push({ start: match.index, end: match.index + match[0].length });
  }
  for (const token of protectedSpans.sort((a, b) => a.start - b.start)) {
    if (token.start >= end) break;
    transform(token.start);
    cursor = Math.max(cursor, token.end);
  }
  transform(end);
  const next = apply(draft, changes);
  return { draft: next, selection: { start, end: end + next.text.length - draft.text.length } };
}

export function linkSelection(draft: BroadcastText, selection: TextSelection, label: string, url: string): EditResult {
  const { start, end } = expandSelection(draft, selection);
  const href = url.replace(/\(/g, '%28').replace(/\)/g, '%29');
  const title = label.trim() ? label : url;
  const original = draft.text.slice(start, end);
  let source = draft;
  if (title !== original) {
    // Preserve the identity and order of picker entries between edited
    // words. Never infer an ID for a newly typed :name:.
    const from = [...original.matchAll(/:[^\s:<>/]+:/g)];
    const to = [...title.matchAll(/:[^\s:<>/]+:/g)];
    const edits: Change[] = [];
    let left = start, right = 0;
    if (from.length === to.length && from.every((match, i) => match[0] === to[i][0])) {
      for (const [index, match] of from.entries()) {
        const pos = start + match.index;
        edits.push({ start: left, end: pos, value: title.slice(right, to[index].index) });
        left = pos + match[0].length;
        right = to[index].index + match[0].length;
      }
    }
    edits.push({ start: left, end, value: title.slice(right) });
    source = apply(draft, edits);
  }
  const changes: Change[] = [{ start, end: start, value: '[' }];
  for (const match of title.matchAll(/[\r\n]+|[\\[\]]/g)) {
    const pos = start + match.index;
    const value = /[\r\n]/.test(match[0]) ? ' ' : '\\' + match[0];
    changes.push({ start: pos, end: pos + match[0].length, value });
  }
  const at = start + title.length;
  changes.push({ start: at, end: at, value: '](' + href + ')' });
  const next = apply(source, changes);
  const caret = end + next.text.length - draft.text.length;
  return { draft: next, selection: { start: caret, end: caret } };
}

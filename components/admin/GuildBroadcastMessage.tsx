'use client';

import Image from 'next/image';
import { memo, useState, type ReactNode } from 'react';
import { BROADCAST_LIMIT, broadcastUrl, emojiCode, emojiUrl, type BroadcastEmoji } from '@/lib/guild-broadcast';
import type { BroadcastLabels } from '@/lib/admin/guild-broadcast-labels';

type Props = { content: string; emojis: BroadcastEmoji[]; labels: BroadcastLabels };
type Context = { codes: Map<string, BroadcastEmoji>; labels: BroadcastLabels };

function Spoiler({ children, labels }: { children: ReactNode; labels: BroadcastLabels }) {
  const [open, setOpen] = useState(false);
  return (
    <span className="gb-spoiler" role="button" tabIndex={0} aria-expanded={open}
      aria-label={open ? labels.hide : labels.reveal}
      onClick={event => {
        if (!(event.target instanceof Element && event.target.closest('a'))) setOpen(!open);
      }}
      onKeyDown={event => {
        if (event.target === event.currentTarget && (event.key === 'Enter' || event.key === ' ')) {
          event.preventDefault();
          setOpen(!open);
        }
      }}>
      <span inert={!open} aria-hidden={!open}>{children}</span>
    </span>
  );
}

function readLink(source: string, stack: Frame[]) {
  const label = /^\[((?:\\.|[^\]\\\n])+)\]\((?=<?https?:\/\/)/i.exec(source);
  if (label) {
    // URLs can contain balanced or escaped parentheses. A partially typed
    // destination must not consume the rest of the message.
    const start = label[0].length;
    let depth = 1;
    for (let i = start; i < source.length && !/\s/.test(source[i]); i++) {
      if (source[i] === '\\') i++;
      else if (source[i] === '(') depth++;
      else if (source[i] === ')' && --depth === 0) {
        const target = source.slice(start, i).replace(/^<(.+)>$/, '$1').replace(/\\([()])/g, '$1');
        const href = broadcastUrl(target);
        if (href) return { href, size: i + 1, text: label[1], masked: true };
        return;
      }
    }
    return;
  }
  const angle = /^<(https?:\/\/[^\s<>]+)>/i.exec(source);
  let target = angle?.[1] ?? /^https?:\/\/[^\s<>|]+/i.exec(source)?.[0];
  if (!target) return;
  if (!angle) {
    target = target.replace(/[.,:;!?"'，。；：！？、）\]]+$/, '');
    for (let i = 1; i < stack.length; i++) {
      const { marker } = stack[i];
      if (target.endsWith(marker)) target = target.slice(0, -marker.length);
    }
    if (target.endsWith(')') && target.split(')').length > target.split('(').length) target = target.slice(0, -1);
  }
  const href = broadcastUrl(target);
  if (href) return { href, size: angle?.[0].length ?? target.length, text: target, masked: false };
}

type Frame = { marker: string; start: number; children: ReactNode[] };
const tags = { '**': 'strong', '*': 'em', _: 'em', '__': 'u', '~~': 's' } as const;

// Consume a run of delimiters once. A closing *** can end either * inside **
// or ** inside *, so we close the innermost matching delimiter first.
function delimiters(run: string, index: number, source: string, stack: Frame[], labels: BroadcastLabels) {
  let offset = 0;
  while (offset < run.length) {
    const top = stack[stack.length - 1];
    const rest = run.slice(offset);
    const single = top.marker.length === 1;
    if (top.marker && rest.startsWith(top.marker) && top.start < index &&
      (!single || (rest.length !== 2 && !/\s/.test(source[index - 1])))) {
      stack.pop();
      const Tag = tags[top.marker as keyof typeof tags];
      stack[stack.length - 1].children.push(top.marker === '||'
        ? <Spoiler key={top.start + source.slice(top.start, index)} labels={labels}>{top.children}</Spoiler>
        : <Tag key={top.start}>{top.children}</Tag>);
      offset += top.marker.length;
      continue;
    }
    const marker = rest.slice(0, 2);
    const next = source[index + run.length];
    const innerWord = marker === '_' && /\w/.test(source[index - 1] ?? '');
    if (!next || innerWord || stack.length > 16 || marker === '~' || marker === '|' ||
      (marker.length === 1 && /\s/.test(next))) {
      top.children.push(rest);
      return;
    }
    stack.push({ marker, start: index + offset, children: [] });
    offset += marker.length;
  }
}

function inline(source: string, ctx: Context, links = true): ReactNode[] {
  const stack: Frame[] = [{ marker: '', start: 0, children: [] }];
  for (let i = 0; i < source.length;) {
    const { children } = stack[stack.length - 1];
    const text = source.slice(i);
    const escape = /^\\([^a-zA-Z0-9\s])/.exec(text);
    if (escape) {
      children.push(escape[1]);
      i += 2;
      continue;
    }
    const ticks = /^`+/.exec(text)?.[0];
    if (ticks) {
      const end = text.indexOf(ticks, ticks.length);
      if (end > ticks.length) {
        const code = text.slice(ticks.length, end);
        children.push(ticks.length >= 3
          ? <pre key={i}><code>{code.replace(/^[\w+#.-]*\n/, '').replace(/\n$/, '')}</code></pre>
          : <code key={i}>{code.replace(/^ (.+) $/, '$1')}</code>);
        i += end + ticks.length;
      } else {
        children.push(ticks);
        i += ticks.length;
      }
      continue;
    }
    const custom = /^<a?:[^<>:\s]+:\d+>/.exec(text)?.[0];
    if (custom) {
      const emoji = ctx.codes.get(custom);
      const label = emoji ? ':' + emoji.name + ':' : '';
      children.push(emoji ? <Image key={i} unoptimized draggable={false} width={44} height={44}
        alt={label} title={label} src={emojiUrl(emoji)} /> : custom);
      i += custom.length;
      continue;
    }
    const link = links && readLink(text, stack);
    if (link) {
      children.push(<a key={i} href={link.href} target="_blank" rel="noopener noreferrer" title={link.href}>
        {link.masked ? inline(link.text, ctx, false) : link.text}
      </a>);
      i += link.size;
      continue;
    }
    const run = /^(\*+|_+|~{2,}|\|{2,})/.exec(text)?.[0];
    if (run && run.length <= 6) {
      delimiters(run, i, source, stack, ctx.labels);
      i += run.length;
    } else {
      const plain = run ?? /^[^\\`<[*_|~hH]+/.exec(text)?.[0] ?? text[0];
      children.push(plain);
      i += plain.length;
    }
  }
  // While typing, matched inner spans stay formatted even if the outer
  // delimiter has not yet been closed.
  while (stack.length > 1) {
    const frame = stack.pop()!;
    stack[stack.length - 1].children.push(frame.marker, ...frame.children);
  }
  return stack[0].children;
}

const item = /^( *)(?:[-*]|(\d{1,9})\.) +(.+)$/;
const heading = /^(#{1,3}|-#) +(.+)$/;
const fence = /^```[\w+#.-]*$/;

function blocks(lines: string[], ctx: Context, depth = 0, quoted = false): ReactNode[] {
  const nodes: ReactNode[] = [];
  for (let i = 0; i < lines.length;) {
    const start = i;
    const line = lines[i++];
    const title = heading.exec(line);
    const first = item.exec(line);
    const close = fence.test(line) ? lines.indexOf('```', i) : -1;
    if (close !== -1) {
      nodes.push(<pre key={start}><code>{lines.slice(i, close).join('\n')}</code></pre>);
      i = close + 1;
    } else if (title) {
      const Tag = title[1] === '-#' ? 'small' : (['h1', 'h2', 'h3'] as const)[title[1].length - 1];
      nodes.push(<Tag key={start}>{inline(title[2], ctx)}</Tag>);
    } else if (!quoted && /^ *>(?:>>)? /.test(line)) {
      const quote = [line.replace(/^ *>(?:>>)? /, '')];
      if (/^ *>>> /.test(line)) {
        quote.push(...lines.slice(i));
        i = lines.length;
      } else {
        while (i < lines.length && /^ *> /.test(lines[i])) quote.push(lines[i++].replace(/^ *> /, ''));
      }
      nodes.push(<blockquote key={start}>{blocks(quote, ctx, depth, true)}</blockquote>);
    } else if (first && depth < 5) {
      const entries: ReactNode[] = [];
      const indent = first[1].length;
      let row = first;
      for (;;) {
        const rowIndex = i - 1;
        const children = [row[3]];
        while (i < lines.length && lines[i].startsWith(' '.repeat(indent + 2))) {
          children.push(lines[i++].slice(indent + 2));
        }
        entries.push(<li key={rowIndex}>{blocks(children, ctx, depth + 1, quoted)}</li>);
        const next = i < lines.length ? item.exec(lines[i]) : null;
        if (!next || next[1].length !== indent || Boolean(next[2]) !== Boolean(first[2])) break;
        row = next;
        i++;
      }
      nodes.push(first[2] ? <ol key={start} start={Number(first[2])}>{entries}</ol> : <ul key={start}>{entries}</ul>);
    } else {
      // Keep consecutive lines together so emphasis and code spans can cross
      // newlines. Fenced code also shields apparent list and header prefixes.
      let fenced = !fence.test(line) && line.split('```').length % 2 === 0;
      while (i < lines.length) {
        const next = lines[i];
        if (!fenced && (heading.test(next) || item.test(next) || fence.test(next) || /^ *>(?:>>)? /.test(next))) break;
        if (next.split('```').length % 2 === 0) fenced = !fenced;
        i++;
      }
      const paragraph = lines.slice(start, i).join('\n');
      nodes.push(<div key={start}>{inline(paragraph, ctx)}{(!paragraph || paragraph.endsWith('\n')) && <br />}</div>);
    }
  }
  return nodes;
}

const graphemes = typeof Intl.Segmenter === 'function' ? new Intl.Segmenter() : null;
const emojiGlyph = new RegExp('[\\p{Extended_Pictographic}\\p{Regional_Indicator}\\u20e3]', 'u');
function emojiOnly(text: string, ctx: Context) {
  if (!graphemes) return false;
  const plain = text.replace(/<a?:[^<>:\s]+:\d+>/g, code => ctx.codes.has(code) ? '🙂' : code);
  let count = 0;
  for (const { segment } of graphemes.segment(plain)) {
    if (!segment.trim()) continue;
    if (!emojiGlyph.test(segment) || ++count > 27) return false;
  }
  return count > 0;
}

export const GuildBroadcastMessage = memo(function GuildBroadcastMessage({ content, emojis, labels }: Props) {
  const ctx = { codes: new Map(emojis.map(emoji => [emojiCode(emoji), emoji])), labels };
  // Keep oversized pastes editable without expanding them into thousands of
  // DOM nodes. The sender already disallows messages beyond BROADCAST_LIMIT.
  const render = content.length <= BROADCAST_LIMIT * 2;
  return (
    <div className="gb-message" dir="auto" data-emoji-only={render && emojiOnly(content, ctx)}>
      {render ? blocks(content.replace(/\r\n?/g, '\n').split('\n'), ctx) : content}
    </div>
  );
});

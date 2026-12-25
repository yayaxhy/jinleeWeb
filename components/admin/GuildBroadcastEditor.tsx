'use client';

import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import {
  ArrowUturnLeftIcon, ArrowUturnRightIcon, BoldIcon, ChevronDownIcon,
  CodeBracketIcon, CodeBracketSquareIcon, EyeSlashIcon, H1Icon, H2Icon, H3Icon,
  ItalicIcon, LinkIcon, ListBulletIcon, NumberedListIcon, StrikethroughIcon, UnderlineIcon,
} from '@heroicons/react/24/outline';
import type { BroadcastLabels } from '@/lib/admin/guild-broadcast-labels';
import { broadcastUrl } from '@/lib/guild-broadcast';
import { activeFormats, FONT_STYLES, fontSample, type FormatAction, type TextSelection } from '@/lib/guild-broadcast-format';
import type { useBroadcastEditor } from './useBroadcastEditor';

type Editor = ReturnType<typeof useBroadcastEditor>;
type Props = { labels: BroadcastLabels; editor: Editor };

function LinkDialog({ labels, editor, range, dismiss }: Props & { range: TextSelection; dismiss: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const urlField = useRef<HTMLInputElement>(null);
  const [text, setText] = useState(editor.draft.text.slice(range.start, range.end));
  const [url, setUrl] = useState('');
  const [invalid, setInvalid] = useState(false);

  useLayoutEffect(() => {
    dialog.current?.showModal();
    if (range.end > range.start) urlField.current?.focus();
  }, [range]);

  function cancel() {
    dismiss();
    editor.focus();
  }

  return (
    <dialog ref={dialog} className="gb-link-dialog" aria-labelledby="gb-link-title" onCancel={cancel}>
      <form noValidate onSubmit={event => {
        event.preventDefault();
        const address = url.trim();
        if (!broadcastUrl(address)) {
          setInvalid(true);
          urlField.current?.focus();
          return;
        }
        dismiss();
        editor.link(range, text, address);
      }}>
        <h2 id="gb-link-title"><LinkIcon />{labels.link}</h2>
        <label>{labels.displayText}
          <input value={text} onChange={event => setText(event.target.value)} />
        </label>
        <label>{labels.url}
          <input ref={urlField} type="url" inputMode="url" autoComplete="off" spellCheck={false}
            aria-invalid={invalid} aria-describedby={invalid ? 'gb-link-error' : undefined}
            value={url} onChange={event => { setUrl(event.target.value); setInvalid(false); }} />
        </label>
        {invalid && <p className="gb-error" id="gb-link-error" role="alert">{labels.invalidUrl}</p>}
        <div className="gb-actions">
          <button className="gb-button" type="button" onClick={cancel}>{labels.cancel}</button>
          <button className="gb-button gb-primary" type="submit">{labels.insert}</button>
        </div>
      </form>
    </dialog>
  );
}

function Tool({ label, onClick, children, pressed, expanded, disabled }: {
  label: string; onClick: () => void; children: ReactNode;
  pressed?: boolean; expanded?: boolean; disabled?: boolean;
}) {
  return (
    <button type="button" aria-label={label} title={label} aria-pressed={pressed} aria-expanded={expanded}
      disabled={disabled} onMouseDown={event => event.preventDefault()} onClick={onClick}>
      {children}
    </button>
  );
}

function QuoteIcon({ multiple = false }: { multiple?: boolean }) {
  return (
    <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round">
      <path d="M4 4v16" strokeWidth="3" />
      <path d={multiple ? 'M9 6h11M9 12h11M9 18h7' : 'M9 12h11'} />
    </svg>
  );
}

export function GuildBroadcastEditor({ labels, editor, tooLong }: Props & { tooLong: boolean }) {
  const [menu, setMenu] = useState<'format' | 'font' | null>(null);
  const [linkRange, setLinkRange] = useState<TextSelection | null>(null);
  const tools = useRef<HTMLDivElement>(null);
  const { draft, selection, field } = editor;
  const active = activeFormats(draft, selection);

  useEffect(() => {
    if (!menu) return;
    function closeOutside(event: Event) {
      if (event.target instanceof Node && !tools.current?.contains(event.target)) setMenu(null);
    }
    function escape(event: globalThis.KeyboardEvent) {
      if (event.key === 'Escape') {
        setMenu(null);
        tools.current?.querySelector<HTMLButtonElement>('[aria-expanded="true"]')?.focus();
      }
    }
    document.addEventListener('pointerdown', closeOutside);
    document.addEventListener('focusin', closeOutside);
    document.addEventListener('keydown', escape);
    return () => {
      document.removeEventListener('pointerdown', closeOutside);
      document.removeEventListener('focusin', closeOutside);
      document.removeEventListener('keydown', escape);
    };
  }, [menu]);

  function openLink() {
    setLinkRange(editor.selected());
    setMenu(null);
  }

  function tool(action: FormatAction, icon: ReactNode) {
    return (
      <Tool label={labels[action]} pressed={active.has(action)}
        onClick={() => { setMenu(null); editor.format(action); }}>
        {icon}
      </Tool>
    );
  }

  return (
    <div className="gb-editor" data-invalid={tooLong}>
      <div className="gb-tools" role="group" aria-label={labels.format} ref={tools}>
        <div className="gb-tool-group gb-basic">
          {tool('bold', <BoldIcon />)}
          {tool('italic', <ItalicIcon />)}
          {tool('underline', <UnderlineIcon />)}
          {tool('strike', <StrikethroughIcon />)}
          <Tool label={labels.format} expanded={menu === 'format'}
            onClick={() => setMenu(menu === 'format' ? null : 'format')}>
            <ChevronDownIcon />
          </Tool>
          {menu === 'format' && (
            <div className="gb-choices">
              {tool('boldItalic', <b><em>{labels.boldItalic}</em></b>)}
              {tool('underlineBold', <u><b>{labels.underlineBold}</b></u>)}
              {tool('underlineBoldItalic', <u><b><em>{labels.underlineBoldItalic}</em></b></u>)}
            </div>
          )}
        </div>
        <div className="gb-tool-group gb-inline">
          {tool('spoiler', <EyeSlashIcon />)}
          {tool('code', <CodeBracketIcon />)}
          {tool('codeBlock', <CodeBracketSquareIcon />)}
          <Tool label={labels.link} onClick={openLink}><LinkIcon /></Tool>
        </div>
        <div className="gb-tool-group gb-history">
          <Tool label={labels.undo} disabled={!editor.canUndo} onClick={editor.undo}><ArrowUturnLeftIcon /></Tool>
          <Tool label={labels.redo} disabled={!editor.canRedo} onClick={editor.redo}><ArrowUturnRightIcon /></Tool>
        </div>
        <div className="gb-tool-group gb-headings">
          {tool('h1', <H1Icon />)}
          {tool('h2', <H2Icon />)}
          {tool('h3', <H3Icon />)}
          {tool('subtext', <span aria-hidden="true">-#</span>)}
        </div>
        <div className="gb-tool-group gb-blocks">
          {tool('quote', <QuoteIcon />)}
          {tool('multiQuote', <QuoteIcon multiple />)}
          {tool('bullet', <ListBulletIcon />)}
          {tool('ordered', <NumberedListIcon />)}
        </div>
        <div className="gb-tool-group gb-font">
          <Tool label={labels.font} expanded={menu === 'font'}
            onClick={() => { editor.syncSelection(); setMenu(menu === 'font' ? null : 'font'); }}>
            {labels.font}<ChevronDownIcon />
          </Tool>
          {menu === 'font' && (
            <div className="gb-choices">
              {FONT_STYLES.map(style => {
                const sample = style === 'normal' ? labels.normal : fontSample(style);
                return <Tool key={style} label={sample} disabled={selection.start === selection.end}
                  onClick={() => { setMenu(null); editor.font(style); }}>{sample}</Tool>;
              })}
            </div>
          )}
        </div>
      </div>
      <textarea id="gb-editor" ref={field} placeholder={labels.write} value={draft.text} rows={6}
        aria-invalid={tooLong}
        onSelect={event => editor.select(event.currentTarget)}
        onChange={event => editor.change(event.currentTarget, (event.nativeEvent as InputEvent).inputType, event.timeStamp)}
        onKeyDown={event => editor.keyDown(event, openLink)} />
      {linkRange && <LinkDialog labels={labels} editor={editor} range={linkRange} dismiss={() => setLinkRange(null)} />}
    </div>
  );
}

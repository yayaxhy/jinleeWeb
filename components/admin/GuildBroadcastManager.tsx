'use client';

import Image from 'next/image';
import { useEffect, useRef, useState } from 'react';
import {
  ArrowPathIcon, CheckCircleIcon, CheckIcon, EyeIcon, FaceSmileIcon, MagnifyingGlassIcon,
  PaperAirplaneIcon, PencilSquareIcon, UserGroupIcon,
} from '@heroicons/react/24/outline';
import {
  BROADCAST_LIMIT, discordContent, editBroadcastText, emojiCode, emojiUrl,
  type BroadcastEmoji, type BroadcastRole, type BroadcastText,
} from '@/lib/guild-broadcast';
import type { BroadcastLabels } from '@/lib/admin/guild-broadcast-labels';
import { useGuildBroadcast } from './useGuildBroadcast';

function Search({ label, value, change }: { label: string; value: string; change: (value: string) => void }) {
  return (
    <label className="gb-search">
      <MagnifyingGlassIcon />
      <input aria-label={label} type="search" placeholder={label} value={value}
        onChange={event => change(event.target.value)} />
    </label>
  );
}

function RoleName({ role }: { role: BroadcastRole }) {
  const color = role.color ? '#' + role.color.toString(16).padStart(6, '0') : 'var(--muted)';
  return <><i style={{ backgroundColor: color }} /><span>{role.name}</span></>;
}

function EmojiImage({ emoji }: { emoji: BroadcastEmoji }) {
  return <Image src={emojiUrl(emoji)} width={32} height={32} unoptimized draggable={false}
    alt={`:${emoji.name}:`} title={`:${emoji.name}:`} />;
}

function Message({ content, emojis }: { content: string; emojis: BroadcastEmoji[] }) {
  const codes = new Map(emojis.map(emoji => [emojiCode(emoji), emoji]));
  return (
    <div className="gb-message" dir="auto">
      {content.split(/(<a?:[^<>:\r\n]+:\d+>)/g).map((part, index) => {
        const emoji = codes.get(part);
        return emoji ? <EmojiImage key={index} emoji={emoji} /> : part;
      })}
    </div>
  );
}

export function GuildBroadcastManager({ actorId, labels }: { actorId: string; labels: BroadcastLabels }) {
  const { catalog, job, issue, loading, refresh, preview, confirm, reset } = useGuildBroadcast(actorId);
  const [roleId, setRoleId] = useState('');
  const [roleQuery, setRoleQuery] = useState('');
  const [emojiQuery, setEmojiQuery] = useState('');
  const [draft, setDraft] = useState<BroadcastText>({ text: '', ranges: [] });
  const content = discordContent(draft);
  const editor = useRef<HTMLTextAreaElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const selected = catalog?.roles.find(role => role.id === roleId);
  const roles = catalog?.roles.filter(role => role.name.toLowerCase().includes(roleQuery.trim().toLowerCase())
    || role.id.includes(roleQuery.trim())) ?? [];
  const emojis = catalog?.emojis.filter(emoji => emoji.name.toLowerCase().includes(emojiQuery.trim().toLowerCase())) ?? [];
  const tooLong = content.length > BROADCAST_LIMIT;
  const uncertain = issue === 'unknown' || issue === 'missing';

  useEffect(() => {
    if (job?.id) heading.current?.focus();
  }, [job?.id]);

  function insert(emoji: BroadcastEmoji) {
    const field = editor.current;
    if (!field) return;
    field.setRangeText(`:${emoji.name}:`, field.selectionStart, field.selectionEnd, 'end');
    setDraft(editBroadcastText(draft, field.value, field.selectionEnd, emoji));
    field.focus({ preventScroll: true });
  }

  function edit() {
    if (job?.state === 'preview') {
      setRoleId(job.roleId);
      if (content !== job.content) setDraft({ text: job.content, ranges: [] });
    } else {
      setDraft({ text: '', ranges: [] });
      setRoleId('');
      setRoleQuery('');
      setEmojiQuery('');
    }
    reset();
    requestAnimationFrame(() => editor.current?.focus());
  }

  return (
    <main className="gb" aria-busy={loading}>
      <header className="gb-header">
        <h1 ref={heading} tabIndex={-1}>{labels.title}</h1>
        {!job && !uncertain && catalog && (
          <button className="gb-button" type="button" disabled={loading} onClick={refresh}>
            <ArrowPathIcon />{labels.refresh}
          </button>
        )}
      </header>
      {issue && (
        <div className="gb-error" role="alert">
          <span>{issue === 'missing' ? labels.unknown : labels[issue]}</span>
          {issue === 'missing' && (
            <button className="gb-button" type="button" onClick={edit}>{labels.another}</button>
          )}
          {(uncertain || (!catalog && issue === 'load')) && (
            <button className="gb-button" type="button" disabled={loading} onClick={refresh}>
              <ArrowPathIcon />{uncertain ? labels.refresh : labels.retry}
            </button>
          )}
        </div>
      )}
      {!catalog && loading && <div role="status" className="gb-panel gb-empty">{labels.loading}</div>}
      {catalog && !job && !uncertain && (
        <fieldset className="gb-layout" disabled={loading}>
          <section className="gb-panel gb-roles">
            <h2><UserGroupIcon />{labels.role}</h2>
            <Search label={labels.searchRole} value={roleQuery} change={setRoleQuery} />
            <div className="gb-options" role="radiogroup" aria-label={labels.role}>
              {roles.map(role => (
                <label key={role.id} title={role.name + ' · ' + role.id}>
                  <input type="radio" name="broadcast-role" value={role.id} checked={selected?.id === role.id}
                    onChange={() => setRoleId(role.id)} />
                  <RoleName role={role} />
                  {role.id === selected?.id && <CheckIcon />}
                </label>
              ))}
              {!roles.length && <p className="gb-empty">{labels.noRole}</p>}
            </div>
          </section>
          <section className="gb-panel gb-compose">
            <div className="gb-row">
              <h2><PencilSquareIcon /><label htmlFor="gb-editor">{labels.message}</label></h2>
              <span className="gb-count" data-invalid={tooLong}>{content.length} / {BROADCAST_LIMIT}</span>
            </div>
            <textarea id="gb-editor" ref={editor} placeholder={labels.write} value={draft.text} rows={6}
              aria-invalid={tooLong}
              onChange={({ target }) => setDraft(editBroadcastText(draft, target.value, target.selectionEnd))}
              onKeyDown={event => {
                const field = event.currentTarget;
                if (event.nativeEvent.isComposing || field.selectionStart !== field.selectionEnd) return;
                const range = draft.ranges.find(mark =>
                  (event.key === 'Backspace' && mark.end === field.selectionStart) ||
                  (event.key === 'Delete' && mark.start === field.selectionStart));
                if (range) field.setSelectionRange(range.start, range.end);
              }} />
            {tooLong && <p role="alert" className="gb-error">{labels.tooLong}</p>}
            <div className="gb-row gb-emoji-header">
              <h2><FaceSmileIcon />{labels.emoji}</h2>
              <Search label={labels.searchEmoji} value={emojiQuery} change={setEmojiQuery} />
            </div>
            <div className="gb-emojis">
              {emojis.map(emoji => (
                <button key={emoji.id} type="button" aria-label={`:${emoji.name}:`} onClick={() => insert(emoji)}
                  onMouseDown={event => event.preventDefault()}>
                  <EmojiImage emoji={emoji} />
                </button>
              ))}
              {!emojis.length && <p className="gb-empty">{labels.noEmoji}</p>}
            </div>
            {content.trim() && (
              <div className="gb-preview">
                <h2><EyeIcon />{labels.preview}</h2>
                <Message content={content} emojis={catalog.emojis} />
              </div>
            )}
            <div className="gb-actions">
              {selected && <div className="gb-selection"><RoleName role={selected} /></div>}
              <button type="button" className="gb-button gb-primary"
                disabled={loading || !selected || !content.trim() || tooLong}
                onClick={() => selected && preview({ roleId: selected.id, roleName: selected.name, content })}>
                <EyeIcon />{loading ? labels.loading : labels.prepare}
              </button>
            </div>
          </section>
        </fieldset>
      )}
      {job && catalog && (
        <section className="gb-panel gb-review">
          <div className="gb-row">
            <h2><EyeIcon />{labels.preview}</h2>
            <span className="gb-count">{job.content.length} / {BROADCAST_LIMIT}</span>
          </div>
          <Message content={job.content} emojis={catalog.emojis} />
          {!uncertain && job.state === 'preview' && (
            <>
              <p className="gb-audience">{job.total
                ? labels.audience.replace('{人数}', String(job.total)).replace('{身份组}', () => job.roleName)
                : labels.noAudience}</p>
              <div className="gb-actions">
                <button type="button" className="gb-button" disabled={loading} onClick={edit}>{labels.back}</button>
                <button type="button" className="gb-button gb-primary" disabled={loading || !job.total} onClick={confirm}>
                  <PaperAirplaneIcon />{loading ? labels.loading : labels.confirm}
                </button>
              </div>
            </>
          )}
          {!uncertain && job.state !== 'preview' && (
            <div className="gb-progress" role="status">
              <div className="gb-row">
                <h2>{job.state === 'completed' ? <><CheckCircleIcon />{labels.done}</>
                  : labels.sending.replace('{已处理}', String(job.success + job.failed)).replace('{总数}', String(job.total))}</h2>
                <span>{job.roleName}</span>
              </div>
              <progress aria-label={labels.title} max={job.total} value={job.success + job.failed} />
              <p>{labels.results.replace('{成功}', String(job.success)).replace('{失败}', String(job.failed))}</p>
              {job.state === 'completed' && (
                <div className="gb-actions">
                  <button type="button" className="gb-button gb-primary" onClick={edit}>{labels.another}</button>
                </div>
              )}
            </div>
          )}
        </section>
      )}
    </main>
  );
}

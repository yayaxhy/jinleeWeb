'use client';

import Image from 'next/image';
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import {
  ArrowPathIcon, CheckCircleIcon, EyeIcon, FaceSmileIcon, MagnifyingGlassIcon,
  PaperAirplaneIcon, PencilSquareIcon, UserGroupIcon, XMarkIcon,
} from '@heroicons/react/24/outline';
import {
  BROADCAST_LIMIT, DISPATCH_LIMIT, DISPATCH_ROLE_LIMIT, broadcastTargets, discordContent, emojiUrl, sortDispatchRoles,
  type BroadcastEmoji, type BroadcastMode, type BroadcastRole,
} from '@/lib/guild-broadcast';
import type { BroadcastLabels } from '@/lib/admin/guild-broadcast-labels';
import { DispatchOrderPicker } from './DispatchOrderPicker';
import { GuildBroadcastEditor } from './GuildBroadcastEditor';
import { GuildBroadcastMessage } from './GuildBroadcastMessage';
import { useBroadcastEditor } from './useBroadcastEditor';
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

function subscribeMode(change: () => void) {
  window.addEventListener('hashchange', change);
  return () => window.removeEventListener('hashchange', change);
}

// Keep editor history, role choices and any in-flight confirmation local to each mode.
function useComposer(actorId: string, mode: BroadcastMode, active: boolean) {
  const service = useGuildBroadcast(actorId, mode, active);
  const [roleIds, setRoleIds] = useState<string[]>([]);
  const [roleQuery, setRoleQuery] = useState('');
  const [emojiQuery, setEmojiQuery] = useState('');
  const editor = useBroadcastEditor();
  return { ...service, editor, roleIds, setRoleIds, roleQuery, setRoleQuery, emojiQuery, setEmojiQuery };
}

export function GuildBroadcastManager({ actorId, labels }: { actorId: string; labels: BroadcastLabels }) {
  const dispatch = useSyncExternalStore(subscribeMode, () => window.location.hash === '#dispatch', () => false);
  const broadcast = useComposer(actorId, 'broadcast', !dispatch);
  const assignment = useComposer(actorId, 'dispatch', dispatch);
  const { catalog, job, issue, loading, refresh, preview, confirm, reset, editor,
    roleIds, setRoleIds, roleQuery, setRoleQuery, emojiQuery, setEmojiQuery } = dispatch ? assignment : broadcast;
  const raw = discordContent(editor.draft);
  const content = dispatch ? raw.trim() : raw;
  const limit = dispatch ? DISPATCH_LIMIT : BROADCAST_LIMIT;
  const heading = useRef<HTMLHeadingElement>(null);
  const orderedRoles = useMemo(() => {
    const roles = catalog?.roles ?? [];
    return dispatch ? sortDispatchRoles(roles) : roles;
  }, [catalog, dispatch]);
  const byId = new Map(orderedRoles.map(role => [role.id, role]));
  const selected = dispatch ? orderedRoles.filter(role => roleIds.includes(role.id))
    : roleIds.map(id => byId.get(id)).filter(role => role !== undefined);
  const targets = job ? broadcastTargets(job) : [];
  const targetNames = targets.map(role => role.name).join('、');
  const multiple = !dispatch && targets.length > 1;
  const audience = dispatch ? labels.dispatchAudience : multiple ? labels.multiAudience : labels.audience;
  const emptyAudience = dispatch ? labels.dispatchEmpty : multiple ? labels.multiEmpty : labels.noAudience;
  const roles = orderedRoles.filter(role => role.name.toLowerCase().includes(roleQuery.trim().toLowerCase())
    || role.id.includes(roleQuery.trim()));
  const emojis = dispatch ? [] : catalog?.emojis.filter(emoji => emoji.name.toLowerCase().includes(emojiQuery.trim().toLowerCase())) ?? [];
  const tooLong = raw.length > limit;
  const uncertain = issue === 'unknown' || issue === 'missing';

  useEffect(() => {
    if (job?.id) heading.current?.focus();
  }, [job?.id]);

  function toggleRole(id: string) {
    setRoleIds(current => {
      if (current.includes(id)) return current.filter(value => value !== id);
      const remaining = current.filter(value => byId.has(value));
      if (dispatch && remaining.length >= DISPATCH_ROLE_LIMIT) return remaining;
      return [...remaining, id];
    });
  }

  function prepare() {
    if (!selected.length || tooLong || !content.trim()) return;
    const [first] = selected;
    return preview(!dispatch && selected.length === 1
      ? { roleId: first.id, roleName: first.name, content }
      : { roleIds: selected.map(role => role.id), content });
  }

  function edit() {
    if (job?.state === 'preview') {
      setRoleIds(targets.map(role => role.id));
      if (content !== job.content) editor.reset({ text: job.content, ranges: [] });
      else editor.focus();
    } else {
      editor.reset();
      setRoleIds([]);
      setRoleQuery('');
      setEmojiQuery('');
    }
    reset();
    requestAnimationFrame(() => editor.field.current?.focus());
  }

  return (
    <main className="gb" aria-busy={loading}>
      <header className="gb-header">
        <h1 ref={heading} tabIndex={-1} className="gb-modes" aria-label={dispatch ? labels.dispatch : labels.title}>
          <button type="button" aria-pressed={!dispatch} onClick={() => { window.location.hash = 'broadcast'; }}>
            {labels.title}
          </button>
          <button type="button" aria-pressed={dispatch} onClick={() => { window.location.hash = 'dispatch'; }}>
            {labels.dispatch}
          </button>
        </h1>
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
        <fieldset key={dispatch ? 'dispatch' : 'broadcast'} className="gb-layout" disabled={loading}>
          <section className="gb-panel gb-roles">
            <div className="gb-row">
              <h2><UserGroupIcon />{labels.role}</h2>
              {dispatch && <span className="gb-count">{selected.length} / {DISPATCH_ROLE_LIMIT}</span>}
            </div>
            {(dispatch || selected.length > 1) && (
              <p className="gb-role-hint">{dispatch ? labels.dispatchHint : labels.multiHint}</p>
            )}
            <Search label={labels.searchRole} value={roleQuery} change={setRoleQuery} />
            <div className="gb-options" role="group" aria-label={labels.role}>
              {roles.map(role => (
                <label key={role.id} title={role.name + ' · ' + role.id}>
                  <input type="checkbox" name="broadcast-role" value={role.id} checked={roleIds.includes(role.id)}
                    disabled={dispatch && selected.length >= DISPATCH_ROLE_LIMIT && !roleIds.includes(role.id)}
                    onChange={() => toggleRole(role.id)} />
                  <RoleName role={role} />
                </label>
              ))}
              {!roles.length && <p className="gb-empty">{labels.noRole}</p>}
            </div>
          </section>
          <section className="gb-panel gb-compose">
            <div className="gb-row">
              <h2><PencilSquareIcon /><label htmlFor="gb-editor">{labels.message}</label></h2>
              <span className="gb-count" data-invalid={tooLong}>{raw.length} / {limit}</span>
            </div>
            <GuildBroadcastEditor labels={labels} editor={editor} tooLong={tooLong} />
            {tooLong && <p role="alert" className="gb-error">{dispatch ? labels.dispatchTooLong : labels.tooLong}</p>}
            {content.trim() && (
              <div className="gb-preview">
                <h2><EyeIcon />{labels.preview}</h2>
                <GuildBroadcastMessage labels={labels} content={content} emojis={catalog.emojis} />
              </div>
            )}
            {dispatch ? (
              <DispatchOrderPicker labels={labels} catalog={catalog} selected={editor.draft.orderLink?.url}
                insert={editor.insertOrder} />
            ) : (
              <>
                <div className="gb-row gb-emoji-header">
                  <h2><FaceSmileIcon />{labels.emoji}</h2>
                  <Search label={labels.searchEmoji} value={emojiQuery} change={setEmojiQuery} />
                </div>
                <div className="gb-emojis">
                  {emojis.map(emoji => (
                    <button key={emoji.id} type="button" aria-label={`:${emoji.name}:`} onClick={() => editor.insert(emoji)}
                      onMouseDown={event => event.preventDefault()}>
                      <EmojiImage emoji={emoji} />
                    </button>
                  ))}
                  {!emojis.length && <p className="gb-empty">{labels.noEmoji}</p>}
                </div>
              </>
            )}
            <div className="gb-actions">
              {selected.length > 0 && (
                <div className="gb-selection" role="group" aria-label={labels.role}>
                  {selected.map(role => (
                    <button key={role.id} type="button" className="gb-tag" aria-pressed="true"
                      title={role.name + ' · ' + role.id} onClick={() => toggleRole(role.id)}>
                      <RoleName role={role} /><XMarkIcon />
                    </button>
                  ))}
                </div>
              )}
              <button type="button" className="gb-button gb-primary"
                disabled={loading || !selected.length || !content.trim() || tooLong}
                onClick={prepare}>
                <EyeIcon />{loading ? labels.loading : labels.prepare}
              </button>
            </div>
          </section>
        </fieldset>
      )}
      {job && catalog && (
        <section key={job.id} className="gb-panel gb-review">
          <div className="gb-row">
            <h2><EyeIcon />{labels.preview}</h2>
            <span className="gb-count">{job.content.length} / {limit}</span>
          </div>
          <GuildBroadcastMessage labels={labels} content={job.content} emojis={catalog.emojis} />
          {!uncertain && job.state === 'preview' && (
            <>
              <p className="gb-audience">{job.total
                ? audience.replace('{人数}', String(job.total)).replace('{身份组}', () => targetNames)
                : emptyAudience}</p>
              {(multiple || (dispatch && !job.total)) && (
                <div className="gb-selection gb-targets">
                  {targets.map(role => (
                    <span key={role.id} className="gb-tag" title={role.name + ' · ' + role.id}>
                      <RoleName role={{ ...role, color: byId.get(role.id)?.color ?? 0 }} />
                    </span>
                  ))}
                </div>
              )}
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
                <span>{targetNames}</span>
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

'use client';

import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import {
  KnowledgeAccessError, normalizeKnowledgeAccessState, parseDiscordIdText,
  type KnowledgeAccessState, type KnowledgeAudience,
} from '@/lib/knowledge-access-contract';

const endpoint = '/api/admin/knowledge/access';
const inputClass = 'w-full rounded-2xl border border-white/20 bg-black/20 p-4 text-sm text-white focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-cyan-200 disabled:opacity-50';
const buttonClass = 'inline-flex min-h-11 items-center justify-center gap-2 rounded-full bg-white/15 px-5 py-3 text-sm text-white hover:bg-white/25 focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-cyan-200 disabled:cursor-wait disabled:opacity-50';

export function KnowledgeAccessManager() {
  const [state, setState] = useState<KnowledgeAccessState | null>(null);
  const [enabled, setEnabled] = useState(false);
  const [audience, setAudience] = useState<KnowledgeAudience>('selected');
  const [allowedText, setAllowedText] = useState('');
  const [blockedText, setBlockedText] = useState('');
  const [busy, setBusy] = useState(true);
  const [loadFailed, setLoadFailed] = useState(false);
  const [notice, setNotice] = useState<{ text: string; error: boolean } | null>(null);
  const [invalidField, setInvalidField] = useState<string | undefined>();
  const requestRef = useRef<AbortController | null>(null);
  const savingRef = useRef(false);

  const applyState = useCallback((next: KnowledgeAccessState) => {
    setState(next);
    setEnabled(next.settings.enabled);
    setAudience(next.settings.audience);
    setAllowedText(next.settings.allowedDiscordIds.join('\n'));
    setBlockedText(next.settings.blockedDiscordIds.join('\n'));
  }, []);

  const load = useCallback(async () => {
    requestRef.current?.abort();
    const controller = new AbortController();
    requestRef.current = controller;
    const timeout = setTimeout(() => controller.abort(), 15_000);
    setBusy(true); setLoadFailed(false); setNotice(null);
    try {
      const response = await fetch(endpoint, { cache: 'no-store', signal: controller.signal });
      if (!response.ok) throw new Error('load_failed');
      applyState(normalizeKnowledgeAccessState(await response.json()));
    } catch {
      if (requestRef.current === controller) {
        setLoadFailed(true);
        setNotice({ text: '暂时无法读取设置，请稍后重试。', error: true });
      }
    } finally {
      clearTimeout(timeout);
      if (requestRef.current === controller) { requestRef.current = null; setBusy(false); }
    }
  }, [applyState]);

  useEffect(() => {
    void load();
    return () => {
      requestRef.current?.abort();
      requestRef.current = null;
    };
  }, [load]);

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!state || busy || savingRef.current) return;
    setNotice(null); setInvalidField(undefined);
    let settings;
    try {
      settings = {
        schemaVersion: 1 as const, enabled, audience,
        // Preserve the saved allowlist while its editor is hidden in all-user mode.
        allowedDiscordIds: audience === 'selected'
          ? parseDiscordIdText(allowedText, 'allowedDiscordIds') : state.settings.allowedDiscordIds,
        blockedDiscordIds: parseDiscordIdText(blockedText, 'blockedDiscordIds'),
      };
    } catch (error) {
      if (error instanceof KnowledgeAccessError && error.code === 'knowledge_access_invalid_ids') {
        setInvalidField(error.field);
        setNotice({ text: '请输入正确的 Discord 用户 ID，每行一个。', error: true });
      } else setNotice({ text: '保存失败，请稍后重试。', error: true });
      return;
    }
    savingRef.current = true;
    setBusy(true);
    const controller = new AbortController();
    requestRef.current = controller;
    const timeout = setTimeout(() => controller.abort(), 15_000);
    try {
      const response = await fetch(endpoint, {
        method: 'POST', cache: 'no-store', signal: controller.signal,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ expectedRevision: state.revision, settings }),
      });
      const body = await response.json();
      if (!response.ok) {
        if (response.status === 409) setNotice({ text: '设置已被修改，请刷新后再保存。', error: true });
        else if (body.error === 'knowledge_access_invalid_ids') {
          setInvalidField(body.field);
          setNotice({ text: '请输入正确的 Discord 用户 ID，每行一个。', error: true });
        } else setNotice({ text: '保存失败，请稍后重试。', error: true });
        return;
      }
      applyState(normalizeKnowledgeAccessState(body));
      setNotice({ text: '设置已保存。', error: false });
    } catch {
      if (requestRef.current === controller) setNotice({ text: '保存失败，请稍后重试。', error: true });
    } finally {
      clearTimeout(timeout);
      savingRef.current = false;
      if (requestRef.current === controller) { requestRef.current = null; setBusy(false); }
    }
  }

  return <section className="max-w-3xl space-y-6 text-white">
    <h2 className="text-2xl font-semibold">机器人百科</h2>
    {notice && <p id="knowledge-notice" role={notice.error ? 'alert' : 'status'} className={notice.error ? 'text-sm text-rose-200' : 'text-sm text-emerald-200'}>{notice.text}</p>}
    {loadFailed && <button type="button" onClick={() => void load()} className={buttonClass}>重新读取</button>}
    <form onSubmit={save} noValidate aria-busy={busy} className="space-y-6">
      <fieldset disabled={!state || busy} className="space-y-6 rounded-3xl border border-white/10 bg-white/5 p-5 sm:p-6">
        <label className="flex min-h-11 cursor-pointer items-center gap-3 text-base font-medium">
          <input type="checkbox" role="switch" checked={enabled} onChange={event => setEnabled(event.target.checked)} className="h-5 w-5 accent-cyan-200" />
          开启机器人百科
        </label>
        <fieldset className="space-y-2">
          <legend className="mb-2 text-sm font-medium">开放范围</legend>
          <div className="flex flex-wrap gap-x-6 gap-y-1">
            {([['all', '所有用户可用'], ['selected', '仅指定用户可用']] as const).map(([value, label]) => <label key={value} className="flex min-h-11 cursor-pointer items-center gap-2 text-sm">
              <input type="radio" name="knowledge-audience" value={value} checked={audience === value} onChange={() => setAudience(value)} className="h-4 w-4 accent-cyan-200" />{label}
            </label>)}
          </div>
        </fieldset>
        {audience === 'selected' && <div className="space-y-2">
          <label htmlFor="knowledge-allowed" className="block text-sm font-medium">可用用户 Discord ID</label>
          <p id="knowledge-allowed-help" className="text-sm leading-6 text-white/70">每行填写一个 Discord 用户 ID，只有名单里的用户可以使用。</p>
          <textarea id="knowledge-allowed" rows={5} value={allowedText} onChange={event => setAllowedText(event.target.value)} spellCheck={false} autoCapitalize="off" autoComplete="off" aria-invalid={invalidField === 'allowedDiscordIds'} aria-describedby={`knowledge-allowed-help${invalidField === 'allowedDiscordIds' ? ' knowledge-notice' : ''}`} className={inputClass} />
        </div>}
        <div className="space-y-2">
          <label htmlFor="knowledge-blocked" className="block text-sm font-medium">黑名单 Discord ID</label>
          <p id="knowledge-blocked-help" className="text-sm leading-6 text-white/70">每行填写一个 Discord 用户 ID。黑名单中的用户始终不能使用机器人百科。</p>
          <textarea id="knowledge-blocked" rows={5} value={blockedText} onChange={event => setBlockedText(event.target.value)} spellCheck={false} autoCapitalize="off" autoComplete="off" aria-invalid={invalidField === 'blockedDiscordIds'} aria-describedby={`knowledge-blocked-help${invalidField === 'blockedDiscordIds' ? ' knowledge-notice' : ''}`} className={inputClass} />
        </div>
        <button type="submit" className={buttonClass}>
          {busy && <span aria-hidden="true" className="h-4 w-4 animate-spin rounded-full border-2 border-white/30 border-t-white motion-reduce:animate-none" />}
          保存设置
        </button>
      </fieldset>
    </form>
  </section>;
}

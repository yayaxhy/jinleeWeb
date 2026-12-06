'use client';

import { useEffect, useRef, useState } from 'react';
import {
  ARTICLE_CONTENT_LIMIT,
  ARTICLE_TITLE_LIMIT,
  type ArticleCommand,
  type ArticleDetail,
  type ArticlePage,
} from '@/lib/knowledge-article-contract';

const endpoint = '/api/admin/knowledge/articles';
const button =
  'inline-flex min-h-11 items-center justify-center rounded-full border border-white/20 px-4 py-2 text-sm hover:bg-white/10 focus-visible:outline-cyan-200 disabled:cursor-not-allowed disabled:opacity-45';
const primary = button + ' bg-cyan-200 text-slate-950 hover:bg-cyan-100';
const input =
  'w-full rounded-xl border border-white/20 bg-black/20 px-3 py-2 text-white focus-visible:outline-cyan-200';
const label = { PUBLISHED: '已发布', DRAFT: '草稿', ARCHIVED: '已撤下', REMOVED: '已撤下' };
type Editor = { id: string; detail: ArticleDetail | null; title: string; content: string };
type Notice = { text: string; error?: boolean };

async function responseJson<T>(url: string, init: RequestInit = {}): Promise<T> {
  const response = await fetch(url, { ...init, cache: 'no-store', signal: AbortSignal.timeout(15_000) });
  if (!response.ok) throw new Error(String(response.status));
  return response.json();
}

export function KnowledgeArticleManager({ listRevision = 0 }: { listRevision?: number }) {
  const [page, setPage] = useState<ArticlePage | null>(null);
  const [cursors, setCursors] = useState<string[]>(['']);
  const [editor, setEditor] = useState<Editor | null>(null);
  const [preview, setPreview] = useState(false);
  const [withdraw, setWithdraw] = useState(false);
  const [busy, setBusy] = useState(true);
  const [notice, setNotice] = useState<Notice | null>(null);
  const [retry, setRetry] = useState(false);
  const pending = useRef(false);
  const panel = useRef<HTMLHeadingElement>(null);
  const loadedRevision = useRef(0);

  function show(detail: ArticleDetail) {
    setEditor({ id: detail.id, detail, ...detail.text });
    setPreview(false);
    setWithdraw(false);
  }
  async function readPage(history: string[]) {
    const after = history[history.length - 1];
    const data = await responseJson<ArticlePage>(
      endpoint + (after ? '?after=' + encodeURIComponent(after) : ''),
    );
    setPage(data);
    setCursors(history);
  }
  useEffect(() => {
    let mounted = true;
    responseJson<ArticlePage>(endpoint)
      .then((data) => {
        if (mounted) setPage(data);
      })
      .catch(() => {
        if (mounted) {
          setNotice({ text: '暂时无法读取资料，请稍后重试。', error: true });
          setRetry(true);
        }
      })
      .finally(() => {
        if (mounted) setBusy(false);
      });
    return () => {
      mounted = false;
    };
  }, []);

  useEffect(() => {
    if (editor || busy || loadedRevision.current === listRevision) return;
    let active = true;
    responseJson<ArticlePage>(endpoint)
      .then((result) => {
        if (!active) return;
        loadedRevision.current = listRevision;
        setPage(result);
        setCursors(['']);
      })
      .catch(() => {
        if (!active) return;
        loadedRevision.current = listRevision;
        setNotice({ text: '暂时无法读取资料，请稍后重试。', error: true });
        setRetry(true);
      });
    return () => {
      active = false;
    };
  }, [listRevision, editor, busy]);

  async function run(work: () => Promise<void>, loading = false) {
    if (pending.current) return;
    pending.current = true;
    setBusy(true);
    setNotice(null);
    setRetry(false);
    try {
      await work();
    } catch (error) {
      const code = error instanceof Error ? error.message : '';
      const conflict = code === '409';
      setNotice({
        text: conflict
          ? '资料已被修改，请重新读取。'
          : loading
            ? '暂时无法读取资料，请稍后重试。'
            : '操作失败，请稍后重试。',
        error: true,
      });
      setRetry(conflict || loading);
    } finally {
      pending.current = false;
      setBusy(false);
    }
  }
  async function refreshCurrent() {
    await readPage(cursors);
    if (editor) {
      try {
        show(await responseJson<ArticleDetail>(endpoint + '?id=' + encodeURIComponent(editor.id)));
      } catch (error) {
        if (editor.detail || !(error instanceof Error) || error.message !== '404') throw error;
      }
    }
  }
  async function commit(command: ArticleCommand) {
    const result = await responseJson<ArticleDetail>(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(command),
    });
    show(result);
    if (preview && (command.action === 'save' || command.action === 'create')) setPreview(true);
    // A failed refresh must not disguise a successful publication as a failed write.
    const item = { id: result.id, status: result.status, hasDraft: result.hasDraft, title: result.title };
    setPage(
      (previous) =>
        previous && {
          ...previous,
          items: previous.items.some((entry) => entry.id === result.id)
            ? previous.items.map((entry) => (entry.id === result.id ? item : entry))
            : [item, ...previous.items],
        },
    );
    setNotice({
      text:
        command.action === 'publish'
          ? '资料已发布。'
          : command.action === 'withdraw'
            ? '资料已撤下。'
            : '草稿已保存。',
    });
  }
  const dirty =
    !!editor &&
    (editor.title !== (editor.detail?.text.title ?? '') ||
      editor.content !== (editor.detail?.text.content ?? ''));
  function saveDraft() {
    if (!editor) return;
    const title = editor.title.trim(),
      content = editor.content.trim();
    if (!title || !content) {
      setNotice({ text: '请填写标题和正文。', error: true });
      return;
    }
    const common = { id: editor.id, title, content };
    void run(() =>
      commit(
        editor.detail
          ? { ...common, action: 'save', token: editor.detail.token }
          : { ...common, action: 'create' },
      ),
    );
  }
  const current = editor?.detail;
  return (
    <section className="mt-10 max-w-3xl space-y-4 border-t border-white/15 pt-8 text-white" aria-busy={busy}>
      <div className="flex flex-wrap items-center justify-between gap-4">
        <h2 tabIndex={-1} ref={panel} className="text-2xl font-semibold">
          百科资料
        </h2>
        {!editor && (
          <button
            className={button}
            disabled={busy || !page}
            onClick={() => {
              setEditor({ id: crypto.randomUUID(), detail: null, title: '', content: '' });
              setPreview(false);
              setWithdraw(false);
              setNotice(null);
              setRetry(false);
            }}
          >
            新增资料
          </button>
        )}
      </div>
      {notice && (
        <p
          role={notice.error ? 'alert' : 'status'}
          className={notice.error ? 'text-sm text-rose-200' : 'text-sm text-emerald-200'}
        >
          {notice.text}
        </p>
      )}
      {retry && (
        <button disabled={busy} className={button} onClick={() => void run(refreshCurrent, true)}>
          重新读取
        </button>
      )}
      {!editor && page && (
        <>
          {page.items.length === 0 ? (
            <p className="text-sm text-white/70">还没有百科资料。</p>
          ) : (
            <ul className="divide-y divide-white/10">
              {page.items.map((item) => (
                <li key={item.id}>
                  <button
                    disabled={busy}
                    type="button"
                    className="flex min-h-12 w-full items-center justify-between gap-4 rounded-lg py-2 text-left hover:bg-white/5 focus-visible:outline-cyan-200"
                    onClick={() =>
                      void run(
                        async () =>
                          show(
                            await responseJson<ArticleDetail>(
                              endpoint + '?id=' + encodeURIComponent(item.id),
                            ),
                          ),
                        true,
                      )
                    }
                  >
                    <span className="min-w-0 break-words">{item.title}</span>
                    <span className="shrink-0 text-xs text-white/65">
                      {label[item.status]}
                      {item.status === 'PUBLISHED' && item.hasDraft ? ' · 草稿' : ''}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          )}
          <div className="flex gap-2">
            {cursors.length > 1 && (
              <button
                disabled={busy}
                className={button}
                onClick={() => void run(() => readPage(cursors.slice(0, -1)), true)}
              >
                上一页
              </button>
            )}
            {page.nextCursor && (
              <button
                disabled={busy}
                className={button}
                onClick={() => void run(() => readPage([...cursors, page.nextCursor!]), true)}
              >
                下一页
              </button>
            )}
          </div>
        </>
      )}
      {editor && (
        <fieldset disabled={busy} className="space-y-4 rounded-2xl border border-white/15 p-4 sm:p-5">
          {preview ? (
            <>
              <h3 className="font-medium">
                {current?.hasDraft || dirty ? '待发布内容' : current?.published ? '当前发布内容' : '预览'}
              </h3>
              <p className="break-words font-semibold">{editor.title}</p>
              <p className="whitespace-pre-wrap break-words text-sm leading-7">{editor.content}</p>
              {current?.evidence && (
                <pre className="max-h-64 overflow-auto whitespace-pre-wrap break-all text-xs text-white/65">
                  {[current.evidence.hash, ...current.evidence.files].join('\n')}
                </pre>
              )}
              {current?.published && (current.hasDraft || dirty) && (
                <details>
                  <summary className="cursor-pointer py-2 text-sm text-white/75">当前发布内容</summary>
                  <p className="break-words font-semibold">{current.published.title}</p>
                  <p className="whitespace-pre-wrap break-words text-sm leading-7">
                    {current.published.content}
                  </p>
                </details>
              )}
            </>
          ) : (
            <>
              <label className="block space-y-2">
                <span>标题</span>
                <input
                  className={input}
                  maxLength={ARTICLE_TITLE_LIMIT}
                  value={editor.title}
                  onChange={(event) => setEditor({ ...editor, title: event.target.value })}
                />
              </label>
              <label className="block space-y-2">
                <span>正文</span>
                <textarea
                  rows={7}
                  className={input}
                  maxLength={ARTICLE_CONTENT_LIMIT}
                  value={editor.content}
                  onChange={(event) => setEditor({ ...editor, content: event.target.value })}
                />
              </label>
            </>
          )}
          {withdraw ? (
            <div className="space-y-3">
              <p>撤下后，机器人将不再使用这条资料回答问题。</p>
              <div className="flex gap-2">
                <button className={button} onClick={() => setWithdraw(false)}>
                  取消
                </button>
                <button
                  className={primary}
                  onClick={() =>
                    current &&
                    void run(() => commit({ action: 'withdraw', id: current.id, token: current.token }))
                  }
                >
                  确认撤下
                </button>
              </div>
            </div>
          ) : (
            <div className="flex flex-wrap gap-2">
              {!preview && (
                <button className={button} onClick={() => setPreview(true)}>
                  预览
                </button>
              )}
              {(!current || dirty || (!current.hasDraft && !current.published)) && (
                <button className={primary} onClick={saveDraft}>
                  保存草稿
                </button>
              )}
              {preview && current?.publishable && !dirty && (
                <button
                  className={primary}
                  onClick={() =>
                    void run(() => commit({ action: 'publish', id: current.id, token: current.token }))
                  }
                >
                  发布
                </button>
              )}
              {current?.published && !dirty && (
                <button className={button} onClick={() => setWithdraw(true)}>
                  撤下
                </button>
              )}
              <button
                className={button}
                onClick={() => {
                  if (preview) setPreview(false);
                  else {
                    setEditor(null);
                    panel.current?.focus();
                  }
                  setNotice(null);
                  setRetry(false);
                }}
              >
                取消
              </button>
            </div>
          )}
        </fieldset>
      )}
    </section>
  );
}

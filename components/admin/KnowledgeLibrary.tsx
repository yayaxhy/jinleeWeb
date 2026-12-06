'use client';

import { useCallback, useState } from 'react';
import type { SourceJobStatus } from '@/lib/knowledge-source-contract';
import { KnowledgeArticleManager } from './KnowledgeArticleManager';
import { useKnowledgeSources } from './useKnowledgeSources';

const button =
  'inline-flex min-h-11 items-center justify-center rounded-full border border-white/20 px-4 py-2 text-sm hover:bg-white/10 focus-visible:outline-cyan-200 disabled:opacity-45';
const section = 'mt-10 max-w-3xl space-y-5 border-t border-white/15 pt-8 text-white';
const field =
  'w-full rounded-xl border border-white/20 bg-slate-950 px-3 py-2 text-white focus-visible:outline-cyan-200';
const statusText: Record<SourceJobStatus, string> = {
  IDLE: '等待同步',
  RUNNING: '正在处理',
  SUCCEEDED: '已完成',
  FAILED: '处理失败',
};
const notice = {
  saved: '频道已保存。',
  submitted: '任务已提交。',
  invalid: '请选择频道和至少一个可信身份组。',
  conflict: '资料已被修改，请重新读取。',
  readError: '暂时无法读取资料，请稍后重试。',
  writeError: '操作失败，请稍后重试。',
};

export function KnowledgeLibrary() {
  const [revision, setRevision] = useState(0);
  const cardsReady = useCallback(() => setRevision((previous) => previous + 1), []);
  const s = useKnowledgeSources(cardsReady);
  const { data, form, feedback, busy } = s;
  const current = data?.sources.find((source) => source.channelId === form.channelId);
  const channels = new Map((data?.catalog?.channels ?? []).map((c) => [c.id, c.name]));
  for (const row of data?.sources ?? [])
    if (!channels.has(row.channelId)) channels.set(row.channelId, row.channelName ?? row.channelId);
  const roles = new Map((data?.catalog?.roles ?? []).map((r) => [r.id, r.name]));
  for (const id of form.roles) if (!roles.has(id)) roles.set(id, id);
  const running = s.job?.status === 'RUNNING';
  const stale = feedback === 'conflict';
  const alert =
    (!feedback && data !== null && !data.catalog) ||
    feedback === 'invalid' ||
    stale ||
    feedback === 'readError' ||
    feedback === 'writeError';
  const message = feedback ? notice[feedback] : data && !data.catalog ? notice.readError : null;
  const analyzed = s.job?.analysis ? s.job : data?.latestAnalysis;
  const changed =
    !!current &&
    (current.enabled !== form.enabled ||
      [...current.trustedRoleIds].sort().join(',') !== [...form.roles].sort().join(','));
  return (
    <>
      <KnowledgeArticleManager listRevision={revision} />
      <section className={section} aria-labelledby="knowledge-sources-title" aria-busy={busy}>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h2 id="knowledge-sources-title" className="text-2xl font-semibold">
            资料频道
          </h2>
          <button type="button" className={button} disabled={busy} onClick={() => void s.reread(stale)}>
            {stale || feedback === 'readError' || (data && !data.catalog) ? '重新读取' : '刷新状态'}
          </button>
        </div>
        {message && (
          <p
            role={alert ? 'alert' : 'status'}
            className={alert ? 'text-sm text-rose-200' : 'text-sm text-emerald-200'}
          >
            {message}
          </p>
        )}
        {data && (
          <>
            <div className="flex flex-wrap items-center gap-3">
              <button
                type="button"
                className={button}
                disabled={busy || running}
                onClick={() => void s.start({ action: 'analyze' })}
              >
                生成操作说明草稿
              </button>
              {analyzed && (
                <span className="text-sm text-white/70" role="status">
                  {statusText[analyzed.status]}
                </span>
              )}
            </div>
            <fieldset disabled={busy} className="space-y-4 rounded-2xl border border-white/15 p-4 sm:p-5">
              <label className="block space-y-2">
                <span>频道</span>
                <select
                  className={field}
                  value={form.channelId}
                  onChange={(event) => s.select(event.target.value)}
                >
                  <option value="">频道</option>
                  {[...channels].map(([id, name]) => (
                    <option key={id} value={id}>
                      {name}
                    </option>
                  ))}
                </select>
              </label>
              <label className="flex min-h-11 items-center gap-3 text-sm">
                <input
                  type="checkbox"
                  className="size-5 accent-cyan-200"
                  checked={form.enabled}
                  disabled={!form.channelId || (!data.catalog && !form.enabled)}
                  onChange={(e) => s.setForm({ ...form, enabled: e.target.checked })}
                />
                收录这个频道
              </label>
              <fieldset disabled={!form.channelId || !data.catalog || (!!current && !form.enabled)}>
                <legend className="mb-2 font-medium">可信身份组</legend>
                <div className="flex max-h-52 flex-wrap gap-x-4 gap-y-1 overflow-auto">
                  {[...roles].map(([id, name]) => (
                    <label key={id} className="flex min-h-11 items-center gap-2 text-sm">
                      <input
                        type="checkbox"
                        checked={form.roles.includes(id)}
                        className="size-4 accent-cyan-200"
                        onChange={(e) =>
                          s.setForm({
                            ...form,
                            roles: e.target.checked
                              ? [...form.roles, id]
                              : form.roles.filter((item) => item !== id),
                          })
                        }
                      />
                      {name}
                    </label>
                  ))}
                </div>
              </fieldset>
              <div className="flex flex-wrap items-center gap-3">
                <button
                  type="button"
                  className={button}
                  disabled={!form.channelId || (!data.catalog && (!current || form.enabled))}
                  onClick={() => void s.save()}
                >
                  保存频道
                </button>
                {current?.enabled && (
                  <button
                    type="button"
                    className={button}
                    disabled={changed || running || current.syncStatus === 'RUNNING' || !data.catalog}
                    onClick={() => void s.start({ action: 'sync', sourceId: current.id })}
                  >
                    同步历史消息
                  </button>
                )}
              </div>
            </fieldset>
            {s.job && !s.job.analysis && (
              <p role="status" className="text-sm text-white/70">
                同步历史消息 · {statusText[s.job.status]}
              </p>
            )}
            {!data.sources.length ? (
              <p className="text-sm text-white/70">还没有资料频道。</p>
            ) : (
              <ul className="divide-y divide-white/10">
                {data.sources.map((row) => (
                  <li key={row.id}>
                    <button
                      type="button"
                      disabled={busy}
                      className="flex min-h-12 w-full items-center justify-between gap-3 rounded-lg py-2 text-left focus-visible:outline-cyan-200"
                      onClick={() => s.select(row.channelId)}
                    >
                      <span className="min-w-0 break-words">
                        {channels.get(row.channelId) ?? row.channelId}
                      </span>
                      <span className="shrink-0 text-xs text-white/65">
                        {row.enabled ? '已开启' : '已关闭'} · {statusText[row.syncStatus]}
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </>
        )}
      </section>
      <section className={section} aria-labelledby="knowledge-questions-title">
        <h2 id="knowledge-questions-title" className="text-2xl font-semibold">
          未解答的问题
        </h2>
        {data &&
          (data.questions.length === 0 ? (
            <p className="text-sm text-white/70">暂时没有未解答的问题。</p>
          ) : (
            <ul className="divide-y divide-white/10">
              {data.questions.map((q) => (
                <li key={q.id} className="space-y-1 py-3">
                  <p className="whitespace-pre-wrap break-words">{q.question}</p>
                  <time dateTime={q.createdAt} className="text-xs text-white/60">
                    {new Date(q.createdAt).toLocaleString('zh-CN')}
                  </time>
                </li>
              ))}
            </ul>
          ))}
        {data && (
          <div className="flex gap-2">
            {s.history.length > 1 && (
              <button
                type="button"
                className={button}
                disabled={busy}
                onClick={() => void s.navigate(s.history.slice(0, -1))}
              >
                上一页
              </button>
            )}
            {data.nextCursor && (
              <button
                type="button"
                className={button}
                disabled={busy}
                onClick={() => void s.navigate([...s.history, data.nextCursor!])}
              >
                下一页
              </button>
            )}
          </div>
        )}
      </section>
    </>
  );
}

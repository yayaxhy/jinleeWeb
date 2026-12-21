'use client';

import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import type { PointShopAdminData, PointShopAdminItem } from '@/lib/point-shop-admin-types';
import { COPY_IMAGE_MAX_BYTES, copyImageFailureMessage } from '@/lib/editable-copy-image-policy';
import { PointShopProductImage } from '@/components/profile/PointShopProductImage';

import { messages as loyalty, newRequestId, type Result } from '@/lib/loyalty-console';
import { request } from './loyalty/common';

const endpoint = '/api/admin/point-shop';
const imageTypes = 'image/jpeg,image/png,image/webp,image/gif,.jpg,.jpeg,.png,.webp,.gif';
const pendingKey = 'dlm.loyalty.pending.product';
const button = 'rounded-xl border border-white/20 px-4 py-2 text-sm hover:bg-white/10 disabled:opacity-40 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-violet-400';
const input = 'w-full rounded-xl border border-white/20 bg-[#15141c] px-3 py-2 text-white disabled:opacity-50 focus:outline-2 focus:outline-violet-400';
const displayDiscount = (rate: string) => String(Number((Number(rate) * 10).toFixed(3)));

function RedemptionSwitch({ checked, disabled, onChange }: {
  checked: boolean;
  disabled?: boolean;
  onChange: (enabled: boolean) => void;
}) {
  const help = useId();
  return <div className="space-y-2">
    <label className="flex items-center gap-3 text-sm">
      <input type="checkbox" role="switch" checked={checked} disabled={disabled} aria-describedby={help}
        onChange={(event) => onChange(event.target.checked)} />
      允许所有用户兑换
    </label>
    <p id={help} className="text-xs leading-5 text-white/60">开启后，所有用户都能看到并用积分兑换这件商品，不受个人返利额度限制。积分、库存和限购规则仍然生效。</p>
  </div>;
}

type Editor = {
  original: PointShopAdminItem | null;
  name: string; description: string; pointsCost: string; stock: string; unlimited: boolean;
  couponExpireDays: string; sortOrder: string; isActive: boolean;
  kind: 'ORDER_DISCOUNT' | 'GIFT'; discount: string; maxDiscountAmount: string;
  giftName: string; free: boolean;
  imageUrl: string | null;
  allowAllUsers: boolean;
};
function openEditor(item: PointShopAdminItem | null): Editor {
  const rule = item?.voucherRule;
  return {
    original: item, name: item?.name ?? '', description: item?.description ?? '',
    imageUrl: item?.imageUrl ?? null,
    allowAllUsers: item?.allowAllUsers ?? false,
    pointsCost: item?.pointsCost ?? '', stock: String(item?.stock ?? 0), unlimited: item?.stock == null,
    couponExpireDays: String(item?.couponExpireDays ?? 30), sortOrder: String(item?.sortOrder ?? 0),
    isActive: item?.isActive ?? false, kind: rule?.kind ?? 'ORDER_DISCOUNT',
    discount: rule ? displayDiscount(rule.payRate) : '9',
    maxDiscountAmount: rule?.kind === 'ORDER_DISCOUNT' ? rule.maxDiscountAmount : '',
    giftName: rule?.kind === 'GIFT' ? rule.giftName : '', free: rule?.kind === 'GIFT' ? rule.payRate === '0' : true,
  };
}
function hasUnsavedChanges(editor: Editor | null) {
  if (!editor) return false;
  const original = openEditor(editor.original);
  return (Object.keys(original) as Array<keyof Editor>).some((key) => key !== 'original' && editor[key] !== original[key]);
}
class PointShopRequestError extends Error {}
const requestErrorText = (error: unknown) => error instanceof PointShopRequestError ? error.message : '操作失败，请重试';

export function PointShopAdminManager({onSaved}:{onSaved?:()=>void}={}) {
  const baseId = useId();
  const [data, setData] = useState<PointShopAdminData | null>(null);
  const [editor, setEditor] = useState<Editor | null>(null);
  const [busy, setBusy] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [initialLoading, setInitialLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [needsRefresh, setNeedsRefresh] = useState(false);
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState<'all' | 'active' | 'inactive'>('all');
  const [editorConflict, setEditorConflict] = useState(false);
  const uploadInFlight = useRef(false);
  const refreshInFlight = useRef(false);
  const imageInput = useRef<HTMLInputElement>(null);
  const cardImageInput = useRef<HTMLInputElement>(null);
  const cardTarget = useRef<PointShopAdminItem | null>(null);
  const [quickImage, setQuickImage] = useState(false);
  const editorDialog = useRef<HTMLDialogElement>(null);
  const editorBody = useRef<HTMLDivElement>(null);
  const editorNotice = useRef<HTMLParagraphElement>(null);
  const writeInFlight = useRef(false);
  const [message, setMessage] = useState<{ text: string; error: boolean } | null>(null);
  const [editorMessage, setEditorMessage] = useState<{ text: string; error: boolean } | null>(null);
  const editorOpen = editor !== null;
  const dirty = hasUnsavedChanges(editor);
  const [pending,setPending] = useState('');
  useEffect(() => {
    try { setPending(sessionStorage.getItem(pendingKey) ?? ''); } catch {}
  }, []);
  function remember(id: string) {
    setPending(id);
    try {
      if (id) sessionStorage.setItem(pendingKey, id);
      else sessionStorage.removeItem(pendingKey);
    } catch {}
  }
  async function checkSaved() {
    if (!pending || writeInFlight.current) return;
    writeInFlight.current = true;
    setBusy(true);
    try {
      const result = await request<Result>({query:'result',id:pending});
      if (result.id !== pending || result.message === loyalty.unknown) return;
      remember('');
      if (result.ok) {
        editorDialog.current?.close();
        setEditor(null);
        setMessage({text:result.message,error:false});
        onSaved?.();
        await load().catch(() => { setNeedsRefresh(true); });
      } else if (editor) setEditorMessage({text:result.message,error:true});
      else setMessage({text:result.message,error:true});
    } catch {
      // Only a definitive receipt can release the submit lock.
    } finally {
      writeInFlight.current = false;
      setBusy(false);
    }
  }

  async function load(signal?: AbortSignal) {
    const response = await fetch(endpoint, { cache: 'no-store', signal });
    const result = await response.json().catch(() => null);
    if (!response.ok) throw new PointShopRequestError(result?.error || '操作失败，请重试');
    if (!result || !Array.isArray(result.items) || !Array.isArray(result.gifts)) throw new PointShopRequestError('操作失败，请重试');
    setData(result);
    setNeedsRefresh(false);
    return result as PointShopAdminData;
  }
  useEffect(() => {
    const controller = new AbortController();
    void load(controller.signal).catch((error: unknown) => {
      if (!controller.signal.aborted) setMessage({ error: true, text: requestErrorText(error) });
    }).finally(() => { if (!controller.signal.aborted) setInitialLoading(false); });
    return () => controller.abort();
  }, []);
  useEffect(() => {
    if (!editorOpen || !editorDialog.current) return;
    const dialog = editorDialog.current;
    const previousOverflow = document.body.style.overflow;
    if (!dialog.open) dialog.showModal();
    document.body.style.overflow = 'hidden';
    dialog.querySelector<HTMLElement>('[data-editor-heading]')?.focus();
    return () => {
      dialog.close();
      document.body.style.overflow = previousOverflow;
    };
  }, [editorOpen]);
  useEffect(() => {
    if (editorMessage) editorNotice.current?.focus();
    if (pending && !busy) editorBody.current?.scrollTo({top:0});
  }, [editorMessage,pending,busy]);
  useEffect(() => {
    if (!dirty && !uploading) return;
    const confirmLeaving = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = '';
    };
    window.addEventListener('beforeunload', confirmLeaving);
    return () => window.removeEventListener('beforeunload', confirmLeaving);
  }, [dirty, uploading]);

  function beginEditor(item: PointShopAdminItem | null, file?: File) {
    if (writeInFlight.current || uploadInFlight.current || refreshInFlight.current) return;
    if (dirty && !window.confirm('有未保存的修改，确定放弃吗？')) return;
    setEditor(openEditor(item));
    setQuickImage(!!file);
    setEditorConflict(false);
    setEditorMessage(null);
    setMessage(null);
    if (file) void uploadImage(file);
  }
  function closeEditor() {
    if (writeInFlight.current || uploadInFlight.current || refreshInFlight.current) return;
    if (dirty && !window.confirm('有未保存的修改，确定放弃吗？')) return;
    editorDialog.current?.close();
    setEditor(null);
    setEditorMessage(null);
    setEditorConflict(false);
  }

  async function refreshList() {
    if (writeInFlight.current || uploadInFlight.current || refreshInFlight.current) return;
    refreshInFlight.current = true;
    setRefreshing(true);
    setMessage(null);
    try { await load(); }
    catch (error) { setMessage({ error: true, text: requestErrorText(error) }); }
    finally { refreshInFlight.current = false; setRefreshing(false); }
  }
  async function reloadEditor() {
    if (!editor?.original || writeInFlight.current || uploadInFlight.current || refreshInFlight.current) return;
    if (!window.confirm('重新载入会丢弃当前修改，是否继续？')) return;
    const id = editor.original.id;
    refreshInFlight.current = true;
    setRefreshing(true);
    try {
      const fresh = await load();
      const current = fresh.items.find((item) => item.id === id);
      if (!current) throw new PointShopRequestError('该券已被修改，请刷新后重试');
      // Rebuild every field, including stock, from the new server snapshot.
      setEditor(openEditor(current));
      setEditorMessage(null);
      setEditorConflict(false);
      editorBody.current?.scrollTo({ top: 0 });
      editorDialog.current?.querySelector<HTMLElement>('[data-editor-heading]')?.focus();
    } catch (error) { setEditorMessage({ error: true, text: requestErrorText(error) }); }
    finally { refreshInFlight.current = false; setRefreshing(false); }
  }

  function change<K extends keyof Editor>(key: K, value: Editor[K]) {
    setEditor((current) => current ? { ...current, [key]: value } : null);
  }
  async function uploadImage(file: File) {
    if (writeInFlight.current || uploadInFlight.current || refreshInFlight.current) return;
    uploadInFlight.current = true;
    setUploading(true);
    setEditorMessage(null);
    try {
      if (file.size > COPY_IMAGE_MAX_BYTES) throw new Error(copyImageFailureMessage('too_large'));
      const response = await fetch(`${endpoint}/image`, { method: 'POST', headers: { 'Content-Type': file.type || 'application/octet-stream' }, body: file });
      const result = await response.json().catch(() => ({}));
      if (!response.ok || !result.ok || typeof result.url !== 'string') {
        const known = ['too_large', 'unsupported', 'unreadable', 'dimensions', 'missing'].includes(result.error);
        throw new Error(copyImageFailureMessage(known ? result.error : 'upload_failed'));
      }
      change('imageUrl', result.url);
    } catch (error) {
      setEditorMessage({ error: true, text: error instanceof Error && error.message.startsWith('图片') ? error.message : copyImageFailureMessage('upload_failed') });
    } finally {
      uploadInFlight.current = false;
      setUploading(false);
    }
  }
  async function write(payload: Record<string, unknown>, create: boolean, success: string, fromEditor = false) {
    if (pending || writeInFlight.current || uploadInFlight.current || refreshInFlight.current || (fromEditor && editorConflict)) return;
    writeInFlight.current = true;
    setBusy(true);
    if (fromEditor) setEditorMessage(null);
    else setMessage(null);
    const requestId = newRequestId();
    remember(requestId);
    try {
      const response = await fetch(endpoint, {
        method: create ? 'POST' : 'PATCH', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({...payload,requestId}), signal: AbortSignal.timeout(25000),
      });
      const result = await response.json();
      if (result?.error === loyalty.unknown || (response.ok ? (!result?.ok || result.id !== requestId) : !result?.error)) return;
      remember('');
      if (!response.ok) {
        if (response.status === 409) {
          if (fromEditor) setEditorConflict(true);
          await load().catch(() => { setNeedsRefresh(true); });
        }
        throw new PointShopRequestError(result.error || '操作失败，请重试');
      }
      if (fromEditor) {
        editorDialog.current?.close();
        setEditor(null);
      }
      setMessage({ text: result.duplicate ? loyalty.repeat : success, error: false });
      onSaved?.();
      // The mutation has completed. A later list refresh must not turn it into
      // a failed save or encourage the administrator to submit a duplicate.
      await load().catch(() => {
        setNeedsRefresh(true);
        setMessage({ text: '已保存，列表刷新失败，请刷新列表查看。', error: false });
      });
    } catch (error) {
      if (!(error instanceof PointShopRequestError)) return;
      const notice = { error: true, text: requestErrorText(error) };
      if (fromEditor) setEditorMessage(notice);
      else setMessage(notice);
    } finally { writeInFlight.current = false; setBusy(false); }
  }
  function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!editor || editorConflict) return;
    if (editor.original && (quickImage || !editor.original.canEditVoucher)) {
      void write({ action: 'image', id: editor.original.id, expectedUpdatedAt: editor.original.updatedAt, imageUrl: editor.imageUrl }, false, '已保存', true);
      return;
    }
    const legacy = !!editor.original && !editor.original.voucherRule;
    const rate = editor.kind === 'GIFT' && editor.free ? '0' : (Number(editor.discount) / 10).toFixed(4);
    const voucherRule = legacy ? null : editor.kind === 'ORDER_DISCOUNT'
      ? { version: 1, kind: 'ORDER_DISCOUNT', payRate: rate, maxDiscountAmount: editor.maxDiscountAmount }
      : { version: 1, kind: 'GIFT', payRate: rate, giftName: editor.giftName };
    void write({
      id: editor.original?.id, expectedUpdatedAt: editor.original?.updatedAt,
      name: editor.name, description: editor.description, pointsCost: editor.pointsCost,
      imageUrl: editor.imageUrl,
      allowAllUsers: editor.allowAllUsers,
      stock: editor.unlimited ? null : Number(editor.stock), couponExpireDays: Number(editor.couponExpireDays),
      sortOrder: Number(editor.sortOrder), isActive: editor.isActive, voucherRule,
    }, !editor.original, '已保存', true);
  }

  const field = (key: keyof Editor, label: string, control: React.ReactNode, help?: string) => <div className="space-y-2">
    <label htmlFor={`${baseId}-${key}`} className="text-sm text-white/75">{label}</label>{control}
    {help && <p id={`${baseId}-${key}-help`} className="text-xs leading-5 text-white/50">{help}</p>}
  </div>;
  const numberField = (key: 'pointsCost' | 'stock' | 'couponExpireDays' | 'sortOrder' | 'discount' | 'maxDiscountAmount', label: string, min: string, step = '1', max?: string, help?: string) =>
    field(key, label, <input id={`${baseId}-${key}`} className={input} type="number" min={min} max={max} step={step} required
      aria-describedby={help ? `${baseId}-${key}-help` : undefined}
      value={editor?.[key] ?? ''} onChange={(event) => change(key, event.target.value)} />, help);
  const legacy = !!editor?.original && !editor.original.voucherRule;
  const imageOnly = quickImage || editor?.original?.canEditVoucher === false;
  const working = busy || uploading || refreshing || !!pending;
  const uncertain = pending && !busy && <div role="status" className="flex flex-wrap items-center gap-3">
    {loyalty.unknown}<button type="button" className={button} onClick={checkSaved}>查询结果</button>
  </div>;
  const normalizedQuery = query.trim().toLocaleLowerCase();
  const visibleItems = data?.items.filter((item) => item.name.toLocaleLowerCase().includes(normalizedQuery) &&
    (filter === 'all' || item.isActive === (filter === 'active'))) ?? [];
  const filtered = !!query || filter !== 'all';

  return <div className="space-y-6" aria-busy={working || initialLoading}>
    <input ref={cardImageInput} type="file" accept={imageTypes} hidden onChange={(event) => {
      const file = event.currentTarget.files?.[0];
      const target = cardTarget.current;
      event.currentTarget.value = '';
      cardTarget.current = null;
      if (target && file && !editor && !working && !needsRefresh) beginEditor(target, file);
    }} />
    {!editor && uncertain}
    {message && <p role={message.error ? 'alert' : 'status'} className={`rounded-xl border px-4 py-3 text-sm ${message.error ? 'border-red-400/30 text-red-200' : 'border-emerald-400/30 text-emerald-200'}`}>{message.text}</p>}
    <div className="space-y-4 rounded-2xl border border-white/10 bg-white/[0.025] p-4 sm:p-5">
      <div className="flex flex-wrap gap-3">
        <div className="min-w-0 flex-1 basis-56">
          <label htmlFor={`${baseId}-search`} className="sr-only">搜索商品名称</label>
          <input id={`${baseId}-search`} type="search" className={input} placeholder="搜索商品名称" value={query} onChange={(event) => setQuery(event.target.value)} />
        </div>
        <button className={button} disabled={working || initialLoading} onClick={() => void refreshList()}>{data ? '刷新列表' : '重试'}</button>
        <button className={`${button} bg-violet-600/50`} disabled={working || !data || needsRefresh} onClick={() => beginEditor(null)}>新增券</button>
      </div>
      <div className="flex flex-wrap gap-2">
        {([['all', '全部商品'], ['active', '已上架'], ['inactive', '已下架']] as const).map(([value, label]) => <button
          key={value} type="button" aria-pressed={filter === value} className={`${button} ${filter === value ? 'border-violet-400/60 bg-violet-500/20 text-violet-100' : 'text-white/60'}`}
          onClick={() => setFilter(value)}>{label}</button>)}
        {filtered && <button type="button" className={`${button} text-white/60`} onClick={() => { setQuery(''); setFilter('all'); }}>清除筛选</button>}
      </div>
    </div>

    {editor && <dialog ref={editorDialog} aria-labelledby={`${baseId}-editor-title`} onCancel={(event) => { event.preventDefault(); closeEditor(); }}
      className={`m-auto max-h-[90dvh] w-[calc(100%_-_2rem)] ${imageOnly ? 'max-w-md' : 'max-w-4xl'} overflow-hidden rounded-3xl border border-white/15 bg-[#101018] p-0 text-white shadow-2xl backdrop:bg-black/70`}>
      <form onSubmit={save} className="flex max-h-[90dvh] min-h-0 flex-col">
      <div className="shrink-0 border-b border-white/10 px-5 py-4 sm:px-7">
        <h2 id={`${baseId}-editor-title`} data-editor-heading tabIndex={-1} className="text-xl font-semibold outline-none">{editor.original ? '编辑' : '新增券'}</h2>
        {editor.original && <p className="mt-1 break-words text-sm text-white/60">{editor.name}</p>}
      </div>
      <div ref={editorBody} className="min-h-0 flex-1 space-y-5 overflow-y-auto overscroll-contain p-5 sm:p-7">
      {uncertain}
      {editorMessage && <p ref={editorNotice} tabIndex={-1} role={editorMessage.error ? 'alert' : 'status'} className="rounded-xl border border-red-400/30 bg-red-400/5 px-4 py-3 text-sm text-red-200 outline-none">{editorMessage.text}</p>}
      {editorConflict && <button type="button" className={button} disabled={working} onClick={() => void reloadEditor()}>重新载入商品</button>}
      <fieldset disabled={working} className="min-w-0 space-y-7">
        <section aria-labelledby={`${baseId}-information-heading`} className="space-y-4">
          <h3 id={`${baseId}-information-heading`} className="font-semibold text-white/90">商品信息</h3>
          {editor.original?.canEditVoucher === false && <p className="text-sm leading-6 text-white/60">此商品仅支持修改图片。</p>}
          <div className={imageOnly ? 'min-w-0' : 'grid min-w-0 gap-5 sm:grid-cols-[13rem_minmax(0,1fr)]'}>
            <div className={imageOnly ? 'space-y-3 text-center' : 'space-y-3'}>
              <label htmlFor={`${baseId}-imageUrl`} className="text-sm text-white/75">商品图片</label>
              <div className={imageOnly ? 'mx-auto max-w-[min(18rem,36dvh)]' : 'max-w-[13rem]'}><PointShopProductImage imageUrl={editor.imageUrl} /></div>
              <input ref={imageInput} id={`${baseId}-imageUrl`} type="file" accept={imageTypes} className="sr-only" tabIndex={-1}
                aria-describedby={`${baseId}-image-help`} onChange={(event) => { const file = event.currentTarget.files?.[0]; event.currentTarget.value = ''; if (file) void uploadImage(file); }} />
              <button type="button" className={button} disabled={working} onClick={() => imageInput.current?.click()}>{uploading ? '上传中…' : editor.imageUrl ? '更换图片' : '上传图片'}</button>
              <p id={`${baseId}-image-help`} className="text-xs leading-5 text-white/50">图片上传后，点击保存才会生效。</p>
            </div>
            {!imageOnly && <div className="min-w-0 space-y-5">
              {field('name', '券名称', <input id={`${baseId}-name`} className={input} value={editor.name} required maxLength={100} disabled={legacy} onChange={(event) => change('name', event.target.value)} />)}
              {field('description', '券说明', <textarea id={`${baseId}-description`} rows={4} className={input} value={editor.description} maxLength={1000} onChange={(event) => change('description', event.target.value)} />)}
            </div>}
          </div>
        </section>
        {!imageOnly && <>
          <section aria-labelledby={`${baseId}-effect-heading`} className="space-y-4 border-t border-white/10 pt-6">
            <h3 id={`${baseId}-effect-heading`} className="font-semibold text-white/90">券效果</h3>
            {legacy ? <p className="text-sm leading-6 text-white/60">原有券的名称和券效果不能修改。</p> : <>
              <div className="grid min-w-0 gap-5 md:grid-cols-2">
                {field('kind', '券类型', <select id={`${baseId}-kind`} className={input} value={editor.kind} onChange={(event) => change('kind', event.target.value as Editor['kind'])}>
                  <option value="ORDER_DISCOUNT">订单折扣券</option><option value="GIFT">指定礼物券</option>
                </select>)}
                {editor.kind === 'GIFT' && <>
                  {field('giftName', '指定礼物', <select id={`${baseId}-giftName`} className={input} required value={editor.giftName} onChange={(event) => change('giftName', event.target.value)}>
                    <option value="" />
                    {[...new Set([...(data?.gifts ?? []), ...(editor.giftName ? [editor.giftName] : [])])].map((name) => <option key={name} value={name}>{name}</option>)}
                  </select>)}
                  <label className="flex items-center gap-3 text-sm"><input type="checkbox" checked={editor.free} onChange={(event) => {
                    change('free', event.target.checked);
                    if (!event.target.checked && Number(editor.discount) <= 0) change('discount', '9');
                  }} />免费兑换</label>
                </>}
                {(editor.kind === 'ORDER_DISCOUNT' || !editor.free) && numberField('discount', '折扣', '0.001', '0.001', '9.999', '例如：8.5 表示 8.5 折。')}
                {editor.kind === 'ORDER_DISCOUNT' && numberField('maxDiscountAmount', '最高优惠金额', '0.0001', '0.0001', undefined, '每张券最多返还的金额，单位：元。')}
              </div>
              {editor.original && <p className="text-xs leading-5 text-white/50">修改券效果只影响后续兑换，已兑换的券保留原规则。</p>}
            </>}
          </section>
          <section aria-labelledby={`${baseId}-redemption-heading`} className="space-y-4 border-t border-white/10 pt-6">
            <h3 id={`${baseId}-redemption-heading`} className="font-semibold text-white/90">兑换设置</h3>
            <div className="grid min-w-0 gap-5 md:grid-cols-2">
              {numberField('pointsCost', '兑换积分', '0.0001', '0.0001')}
              <div className="space-y-2">
                <label className="flex items-center gap-3 text-sm"><input type="checkbox" checked={editor.unlimited} onChange={(event) => change('unlimited', event.target.checked)} />不限量</label>
                {!editor.unlimited && numberField('stock', '库存', '0', '1', '2147483647')}
              </div>
              {numberField('couponExpireDays', '有效天数', '1', '1', '36500', '有效期从兑换成功时开始计算。')}
              {numberField('sortOrder', '排序', '0', '1', '2147483647', '数字越小，展示越靠前。')}
            </div>
            <RedemptionSwitch checked={editor.allowAllUsers} onChange={(enabled) => change('allowAllUsers', enabled)} />
            <label className="flex items-center gap-3 text-sm"><input type="checkbox" checked={editor.isActive} onChange={(event) => change('isActive', event.target.checked)} />上架</label>
            <p className="text-xs leading-5 text-white/50">下架后将停止新的兑换，已兑换的券仍按原规则使用。</p>
          </section>
        </>}
      </fieldset>
      </div>
      <div className="flex shrink-0 justify-end gap-3 border-t border-white/10 bg-[#101018] px-5 py-4 sm:px-7">
        <button className={button} type="button" disabled={working} onClick={closeEditor}>取消</button>
        <button className={`${button} bg-violet-600/50`} type="submit" disabled={working || editorConflict}>{busy ? '保存中…' : '保存'}</button>
      </div>
    </form></dialog>}

    {!data && initialLoading && <div className="h-32 animate-pulse rounded-2xl bg-white/5" />}
    {data && visibleItems.length === 0 && <p className="rounded-2xl border border-dashed border-white/15 px-5 py-10 text-center text-sm text-white/60">没有匹配的商品</p>}
    <div className="space-y-3">
      {visibleItems.map((item, index) => <article key={item.id} className="grid min-w-0 gap-4 rounded-2xl border border-white/15 bg-white/[0.035] p-4 sm:grid-cols-[7rem_minmax(0,1fr)] sm:p-5" aria-labelledby={`${baseId}-item-${index}`}>
        <div className="w-24 sm:w-full"><PointShopProductImage imageUrl={item.imageUrl} /></div>
        <div className="min-w-0 space-y-3">
        <div className="flex items-start justify-between gap-3"><h2 id={`${baseId}-item-${index}`} className="break-words text-lg font-semibold">{item.name}</h2>
          <span className={`shrink-0 text-sm ${item.isActive ? 'text-emerald-300' : 'text-white/50'}`}>{item.isActive ? '已上架' : '已下架'}</span></div>
        {item.allowAllUsers && <span className="inline-flex rounded-full bg-violet-400/15 px-2.5 py-1 text-xs text-violet-200">所有用户可兑</span>}
        {item.description && <p className="whitespace-pre-wrap break-words text-sm text-white/65">{item.description}</p>}
        <dl className="grid grid-cols-2 gap-x-5 gap-y-3 text-sm sm:grid-cols-3 xl:grid-cols-4">
          <div><dt className="text-white/50">兑换积分</dt><dd>{item.pointsCost}</dd></div>
          <div><dt className="text-white/50">库存</dt><dd>{item.stock ?? '不限量'}</dd></div>
          {item.canEditVoucher && <div><dt className="text-white/50">有效天数</dt><dd>{item.couponExpireDays ?? 30}</dd></div>}
          <div><dt className="text-white/50">排序</dt><dd>{item.sortOrder}</dd></div>
          {item.voucherRule && <>
            <div><dt className="text-white/50">券类型</dt><dd>{item.voucherRule.kind === 'ORDER_DISCOUNT' ? '订单折扣券' : '指定礼物券'}</dd></div>
            {item.voucherRule.kind === 'GIFT' && <div><dt className="text-white/50">指定礼物</dt><dd>{item.voucherRule.giftName}</dd></div>}
            <div><dt className="text-white/50">折扣</dt><dd>{item.voucherRule.payRate === '0' ? '免费兑换' : displayDiscount(item.voucherRule.payRate)}</dd></div>
            {item.voucherRule.kind === 'ORDER_DISCOUNT' && <div><dt className="text-white/50">最高优惠金额</dt><dd>{item.voucherRule.maxDiscountAmount}</dd></div>}
          </>}
        </dl>
        {item.manualRedemption && <RedemptionSwitch checked={item.allowAllUsers} disabled={working || needsRefresh}
          onChange={(enabled) => void write({ action: 'audience', id: item.id, expectedUpdatedAt: item.updatedAt, allowAllUsers: enabled }, false, '已保存')} />}
        <div className="flex flex-wrap gap-3">
          <button className={button} disabled={working || needsRefresh} aria-describedby={`${baseId}-item-${index}`} onClick={() => beginEditor(item)}>编辑</button>
          <button type="button" className={button} disabled={working || needsRefresh} aria-describedby={`${baseId}-item-${index}`}
            onClick={() => { cardTarget.current = item; cardImageInput.current?.click(); }}>
            {item.imageUrl ? '更换图片' : '上传图片'}
          </button>
          {item.canEditVoucher && <button className={button} disabled={working || needsRefresh} aria-describedby={`${baseId}-item-${index}`} onClick={() => void write({ action: 'toggle', id: item.id, expectedUpdatedAt: item.updatedAt, isActive: !item.isActive }, false, item.isActive ? '已下架' : '已上架')}>{item.isActive ? '下架' : '上架'}</button>}
        </div>
        </div>
      </article>)}
    </div>
  </div>;
}

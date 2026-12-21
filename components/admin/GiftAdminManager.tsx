'use client';

import Image from 'next/image';
import { useMemo, useState } from 'react';
import { useGiftOwnership } from './loyalty/GiftOwnership';

type GiftItem = {
  name: string;
  price: string;
  urlLink: string;
  rate: string;
  active: boolean;
  staffOnlyGift: boolean;
  category: string;
  ownerId: string;
  ownerDisplayName: string;
  imageUrl: string | null;
};

type ApiGift = {
  name: string;
  price: string;
  urlLink: string;
  rate: string;
  active: boolean;
  staffOnlyGift: boolean;
  category: string;
  ownerId: string;
  ownerDisplayName: string;
  imageUrl: string | null;
};

type ApiResponse = {
  ok?: boolean;
  gift?: ApiGift;
  error?: string;
};

type Props = {
  initialGifts: GiftItem[];
  canBind?:boolean;
  endpoint: string;
};

type GiftSnapshot = {
  price: string;
  urlLink: string;
  rate: string;
  category: string;
  ownerId: string;
  active: boolean;
  staffOnlyGift: boolean;
};

const normalizeCategory = (value: string) => {
  const trimmed = value.trim();
  return trimmed ? trimmed : '默认';
};

const withoutKey = <T,>(record: Record<string, T>, key: string) => {
  const next = { ...record };
  delete next[key];
  return next;
};

const normalizeSnapshot = (gift: GiftItem): GiftSnapshot => ({
  price: gift.price.trim(),
  urlLink: gift.urlLink.trim(),
  rate: gift.rate.trim(),
  category: normalizeCategory(gift.category),
  ownerId: gift.ownerId.trim(),
  active: gift.active,
  staffOnlyGift: gift.staffOnlyGift,
});

export function GiftAdminManager({ initialGifts, endpoint, canBind=false }: Props) {
  const binding=useGiftOwnership(canBind);
  const [gifts, setGifts] = useState<GiftItem[]>(() => initialGifts);
  const [giftOrder, setGiftOrder] = useState<string[]>(() => initialGifts.map((gift) => gift.name));
  const [displayCategories, setDisplayCategories] = useState<Record<string, string>>(() => {
    const map: Record<string, string> = {};
    initialGifts.forEach((gift) => {
      map[gift.name] = normalizeCategory(gift.category);
    });
    return map;
  });
  const [savedSnapshots, setSavedSnapshots] = useState<Record<string, GiftSnapshot>>(() => {
    const map: Record<string, GiftSnapshot> = {};
    initialGifts.forEach((gift) => {
      map[gift.name] = normalizeSnapshot(gift);
    });
    return map;
  });
  const [files, setFiles] = useState<Record<string, File | null>>({});
  const [saving, setSaving] = useState<Record<string, boolean>>({});
  const [messages, setMessages] = useState<Record<string, string>>({});
  const [inputKeys, setInputKeys] = useState<Record<string, number>>({});
  const [renameInputs, setRenameInputs] = useState<Record<string, string>>({});
  const [selectedCategory, setSelectedCategory] = useState('全部');
  const [deleteTarget, setDeleteTarget] = useState<string | null>(null);
  const [deleting, setDeleting] = useState<string | null>(null);
  const [deleteError, setDeleteError] = useState('');
  const [deleteMessage, setDeleteMessage] = useState('');
  const [createForm, setCreateForm] = useState({
    name: '',
    price: '',
    urlLink: '',
    rate: '1',
    category: '默认',
    ownerId: '',
    active: true,
    staffOnlyGift: false,
    file: null as File | null,
  });
  const [createMessage, setCreateMessage] = useState('');
  const [creating, setCreating] = useState(false);
  const [createInputKey, setCreateInputKey] = useState(0);

  const giftMap = useMemo(() => new Map(gifts.map((gift) => [gift.name, gift])), [gifts]);
  const categoryOptions = useMemo(() => {
    const set = new Set<string>();
    giftOrder.forEach((name) => {
      const category = displayCategories[name];
      if (category) set.add(category);
    });
    return ['全部', ...Array.from(set).sort((a, b) => a.localeCompare(b, 'zh-Hans-CN'))];
  }, [displayCategories, giftOrder]);
  const activeCategory = categoryOptions.includes(selectedCategory) ? selectedCategory : '全部';
  const groupedGifts = useMemo(() => {
    const groups: Array<{ category: string; items: GiftItem[] }> = [];
    const map = new Map<string, GiftItem[]>();
    giftOrder.forEach((name) => {
      const gift = giftMap.get(name);
      if (!gift) return;
      const category = normalizeCategory(displayCategories[name] ?? gift.category);
      if (activeCategory !== '全部' && category !== activeCategory) return;
      let group = map.get(category);
      if (!group) {
        group = [];
        map.set(category, group);
        groups.push({ category, items: group });
      }
      group.push(gift);
    });
    return groups;
  }, [displayCategories, giftMap, giftOrder, activeCategory]);
  const isGiftDirty = (giftName: string) => {
    const current = giftMap.get(giftName);
    if (!current) return false;
    const snapshot = savedSnapshots[giftName];
    const normalized = normalizeSnapshot(current);
    const hasFieldChanges =
      !snapshot ||
      snapshot.price !== normalized.price ||
      snapshot.urlLink !== normalized.urlLink ||
      snapshot.rate !== normalized.rate ||
      snapshot.category !== normalized.category ||
      snapshot.ownerId !== normalized.ownerId ||
      snapshot.active !== normalized.active ||
      snapshot.staffOnlyGift !== normalized.staffOnlyGift;
    const renameValue = (renameInputs[giftName] ?? '').trim();
    const hasRename = !!renameValue && renameValue !== giftName;
    const hasFile = !!files[giftName];
    return hasFieldChanges || hasRename || hasFile;
  };

  const handleGiftFieldChange = (giftName: string, field: keyof GiftItem, value: string | boolean) => {
    setGifts((prev) =>
      prev.map((gift) => (gift.name === giftName ? { ...gift, [field]: value } : gift))
    );
  };

  const handleFileChange = (giftName: string, file: File | null) => {
    setFiles((prev) => ({ ...prev, [giftName]: file }));
    setMessages((prev) => ({ ...prev, [giftName]: '' }));
  };

  const handleUpdate = async (giftName: string) => {
    const current = giftMap.get(giftName);
    if (!current || saving[giftName] || deleteTarget === giftName || deleting === giftName) return;

    setSaving((prev) => ({ ...prev, [giftName]: true }));
    setMessages((prev) => ({ ...prev, [giftName]: '' }));

    try {
      const formData = new FormData();
      formData.append('giftName', giftName);
      formData.append('price', current.price.trim());
      formData.append('urlLink', current.urlLink.trim());
      formData.append('rate', current.rate.trim());
      formData.append('category', normalizeCategory(current.category));
      if (canBind && (current.ownerId.trim() !== savedSnapshots[giftName]?.ownerId || current.category.trim() !== savedSnapshots[giftName]?.category)) {
        formData.append('ownerId', current.ownerId.trim());
      }
      formData.append('active', current.active ? 'true' : 'false');
      formData.append('staffOnlyGift', current.staffOnlyGift ? 'true' : 'false');
      const renameValue = (renameInputs[giftName] ?? '').trim();
      if (renameValue && renameValue !== giftName) {
        formData.append('newGiftName', renameValue);
      }

      const file = files[giftName];
      if (file) {
        formData.append('file', file);
      }

      const response=await binding.submit(endpoint,'PATCH',formData,savedSnapshots[giftName]?.ownerId??'',current.ownerDisplayName);
      if(!response)return;
      const data = (await response.json().catch(() => ({}))) as ApiResponse;
      if (!response.ok || !data.gift) {
        throw new Error(data.error ?? '更新失败');
      }

      const nextName = data.gift.name;
      setGifts((prev) => prev.map((gift) => (gift.name === giftName ? data.gift! : gift)));
      setGiftOrder((prev) => prev.map((name) => (name === giftName ? nextName : name)));
      setDisplayCategories((prev) => {
        const preserved = normalizeCategory(data.gift!.category);
        const next = { ...prev, [nextName]: preserved };
        if (nextName !== giftName) {
          delete next[giftName];
        }
        return next;
      });
      setSavedSnapshots((prev) => {
        const next = { ...prev, [nextName]: normalizeSnapshot(data.gift!) };
        if (nextName !== giftName) {
          delete next[giftName];
        }
        return next;
      });
      setFiles((prev) => {
        const next = { ...prev };
        delete next[giftName];
        return { ...next, [nextName]: null };
      });
      setInputKeys((prev) => {
        const next = { ...prev, [nextName]: (prev[giftName] ?? 0) + 1 };
        delete next[giftName];
        return next;
      });
      setMessages((prev) => {
        const next = { ...prev, [nextName]: '已更新' };
        delete next[giftName];
        return next;
      });
      setRenameInputs((prev) => {
        const next = { ...prev };
        delete next[giftName];
        return next;
      });
    } catch (err) {
      const message = err instanceof Error ? err.message : '更新失败';
      setMessages((prev) => ({ ...prev, [giftName]: message }));
    } finally {
      setSaving((prev) => ({ ...prev, [giftName]: false }));
    }
  };

  const handleDelete = async (giftName: string) => {
    if (deleteTarget !== giftName || deleting || saving[giftName]) return;
    setDeleting(giftName);
    setDeleteError('');
    setDeleteMessage('');

    try {
      const form=new FormData();form.set('giftName',giftName);
      const response=await binding.submit(endpoint,'DELETE',form,savedSnapshots[giftName]?.ownerId??'',giftMap.get(giftName)?.ownerDisplayName??'');
      if(!response)return;
      const data = (await response.json().catch(() => ({}))) as ApiResponse;
      if (!response.ok || !data.ok) {
        throw new Error(data.error ?? '删除失败，请稍后重试');
      }

      setGifts((prev) => prev.filter((gift) => gift.name !== giftName));
      setGiftOrder((prev) => prev.filter((name) => name !== giftName));
      setDisplayCategories((prev) => withoutKey(prev, giftName));
      setSavedSnapshots((prev) => withoutKey(prev, giftName));
      setFiles((prev) => withoutKey(prev, giftName));
      setSaving((prev) => withoutKey(prev, giftName));
      setMessages((prev) => withoutKey(prev, giftName));
      setInputKeys((prev) => withoutKey(prev, giftName));
      setRenameInputs((prev) => withoutKey(prev, giftName));
      setDeleteTarget(null);
      setDeleteMessage(`已删除「${giftName}」，历史打赏和交易流水已保留。`);
    } catch (error) {
      setDeleteError(error instanceof Error ? error.message : '删除失败，请稍后重试');
    } finally {
      setDeleting(null);
    }
  };

  const handleCreate = async () => {
    if (!createForm.name.trim()) {
      setCreateMessage('请填写礼物名称');
      return;
    }
    if (!createForm.price.trim()) {
      setCreateMessage('请填写礼物价格');
      return;
    }

    setCreating(true);
    setCreateMessage('');

    try {
      const formData = new FormData();
      formData.append('giftName', createForm.name.trim());
      formData.append('price', createForm.price.trim());
      formData.append('urlLink', createForm.urlLink.trim());
      formData.append('rate', createForm.rate.trim());
      formData.append('category', normalizeCategory(createForm.category));
      if(canBind && createForm.category.trim()==='老板')formData.append('ownerId',createForm.ownerId.trim());
      formData.append('active', createForm.active ? 'true' : 'false');
      formData.append('staffOnlyGift', createForm.staffOnlyGift ? 'true' : 'false');
      if (createForm.file) {
        formData.append('file', createForm.file);
      }

      const response=await binding.submit(endpoint,'POST',formData,'','');
      if(!response)return;
      const data = (await response.json().catch(() => ({}))) as ApiResponse;
      if (!response.ok || !data.gift) {
        throw new Error(data.error ?? '创建失败');
      }

      setGifts((prev) => [...prev, data.gift!]);
      setGiftOrder((prev) => [...prev, data.gift!.name]);
      setDisplayCategories((prev) => ({
        ...prev,
        [data.gift!.name]: normalizeCategory(data.gift!.category),
      }));
      setSavedSnapshots((prev) => ({
        ...prev,
        [data.gift!.name]: normalizeSnapshot(data.gift!),
      }));
      setCreateForm({
        name: '',
        price: '',
        urlLink: '',
        rate: '1',
        category: '默认',
        ownerId: '',
        active: true,
        staffOnlyGift: false,
        file: null,
      });
      setCreateInputKey((prev) => prev + 1);
      setCreateMessage('创建成功');
    } catch (err) {
      const message = err instanceof Error ? err.message : '创建失败';
      setCreateMessage(message);
    } finally {
      setCreating(false);
    }
  };

  return (
    <div className="space-y-8">
      {binding.dialog}
      <div className="rounded-3xl border border-white/10 bg-white/5 p-5 space-y-4">
        <div className="space-y-1">
          <p className="text-sm uppercase tracking-[0.3em] text-white/60">新增礼物</p>
          <p className="text-xs text-white/50">创建礼物后会自动加入礼物墙配置。</p>
        </div>
        <div className="grid gap-3 md:grid-cols-2">
          <label className="space-y-2">
            <span className="text-xs text-white/70">礼物名称</span>
            <input
              type="text"
              value={createForm.name}
              onChange={(event) => setCreateForm((prev) => ({ ...prev, name: event.target.value }))}
              className="w-full rounded-xl border border-white/10 bg-white/5 px-4 py-2 text-sm text-white"
              placeholder="例如：123"
            />
          </label>
          <label className="space-y-2">
            <span className="text-xs text-white/70">礼物价格</span>
            <input
              type="text"
              value={createForm.price}
              onChange={(event) => setCreateForm((prev) => ({ ...prev, price: event.target.value }))}
              className="w-full rounded-xl border border-white/10 bg-white/5 px-4 py-2 text-sm text-white"
              placeholder="例如：10"
            />
          </label>
          <label className="space-y-2">
            <span className="text-xs text-white/70">url_link（可选）</span>
            <input
              type="text"
              value={createForm.urlLink}
              onChange={(event) => setCreateForm((prev) => ({ ...prev, urlLink: event.target.value }))}
              className="w-full rounded-xl border border-white/10 bg-white/5 px-4 py-2 text-sm text-white"
              placeholder="https://..."
            />
          </label>
          <label className="space-y-2">
            <span className="text-xs text-white/70">rate（可选）</span>
            <input
              type="text"
              value={createForm.rate}
              onChange={(event) => setCreateForm((prev) => ({ ...prev, rate: event.target.value }))}
              className="w-full rounded-xl border border-white/10 bg-white/5 px-4 py-2 text-sm text-white"
              placeholder="默认 1"
            />
          </label>
          <label className="space-y-2">
            <span className="text-xs text-white/70">分类</span>
            <input
              type="text"
              value={createForm.category}
              onChange={(event) => setCreateForm((prev) => ({ ...prev, category: event.target.value }))}
              className="w-full rounded-xl border border-white/10 bg-white/5 px-4 py-2 text-sm text-white"
              placeholder="例如：节日"
            />
          </label>
          {canBind && createForm.category.trim() === '老板' && <label className="space-y-2">
            <span className="text-xs text-white/70">归属老板（DLM ID 或 Discord ID）</span>
            <input type="text" spellCheck={false} autoComplete="off" placeholder="留空表示未绑定"
              value={createForm.ownerId}
              onChange={event => setCreateForm(prev => ({...prev, ownerId: event.target.value}))}
              className="w-full rounded-xl border border-white/10 bg-white/5 px-4 py-2 text-sm text-white" />
          </label>}
          <label className="flex items-center gap-3 rounded-xl border border-white/10 bg-white/5 px-4 py-2 text-sm text-white/80">
            <input
              type="checkbox"
              checked={createForm.active}
              onChange={(event) => setCreateForm((prev) => ({ ...prev, active: event.target.checked }))}
              className="h-4 w-4"
            />
            上架可打赏
          </label>
          <label className="flex items-center gap-3 rounded-xl border border-white/10 bg-white/5 px-4 py-2 text-sm text-white/80">
            <input
              type="checkbox"
              checked={createForm.staffOnlyGift}
              onChange={(event) => setCreateForm((prev) => ({ ...prev, staffOnlyGift: event.target.checked }))}
              className="h-4 w-4"
            />
            仅客服可打赏
          </label>
        </div>
        <div className="flex flex-col gap-3 md:flex-row md:items-center">
          <input
            key={createInputKey}
            type="file"
            accept="image/png,image/jpeg,image/gif"
            className="flex-1 cursor-pointer rounded-xl border border-white/10 bg-white/5 px-4 py-2 text-xs text-white file:mr-4 file:rounded-md file:border-0 file:bg-[#5c43a3] file:px-3 file:py-1 file:text-white hover:border-white/20"
            onChange={(event) =>
              setCreateForm((prev) => ({ ...prev, file: event.target.files?.[0] ?? null }))
            }
            disabled={creating}
          />
          <button
            type="button"
            onClick={handleCreate}
            disabled={creating}
            className="inline-flex items-center justify-center rounded-full bg-[#5c43a3] px-6 py-2 text-xs uppercase tracking-[0.3em] text-white hover:bg-[#4a3388] disabled:opacity-60"
          >
            {creating ? '创建中…' : '创建礼物'}
          </button>
        </div>
        {createMessage ? (
          <p className={`text-xs ${createMessage === '创建成功' ? 'text-emerald-300' : 'text-rose-300'}`}>
            {createMessage}
          </p>
        ) : null}
      </div>

      <p role="status" className="text-sm text-emerald-300 empty:hidden">{deleteMessage}</p>

      {gifts.length === 0 ? (
        <p className="text-sm text-white/60">暂无礼物配置。</p>
      ) : (
        <div className="space-y-6">
          <div className="flex flex-wrap items-center gap-3">
            <p className="text-xs uppercase tracking-[0.3em] text-white/50">按分类筛选</p>
            <select
              value={activeCategory}
              onChange={(event) => setSelectedCategory(event.target.value)}
              className="rounded-full border border-white/10 bg-white/5 px-4 py-2 text-xs text-white"
            >
              {categoryOptions.map((category) => (
                <option key={category} value={category} className="text-black">
                  {category}
                </option>
              ))}
            </select>
          </div>

          {groupedGifts.length === 0 ? (
            <p className="text-sm text-white/60">当前分类暂无礼物。</p>
          ) : (
            groupedGifts.map((group) => (
              <div key={group.category} className="space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h3 className="text-lg font-semibold text-white">{group.category}</h3>
                  <span className="text-xs uppercase tracking-[0.3em] text-white/40">
                    {group.items.length} 件
                  </span>
                </div>
                <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
                  {group.items.map((gift) => {
                    const status = messages[gift.name];
                    const isSaving = saving[gift.name];
                    const isDeleting = deleting === gift.name;
                    const isConfirmingDelete = deleteTarget === gift.name;
                    const inputKey = inputKeys[gift.name] ?? 0;
                    const current = giftMap.get(gift.name);
                    const isDirty = isGiftDirty(gift.name);

                    return (
                      <div key={gift.name} className="rounded-3xl border border-white/10 bg-white/5 p-5 space-y-4">
                        <div className="flex items-start gap-4">
                          <div className="relative h-24 w-24 shrink-0 overflow-hidden rounded-2xl border border-white/10 bg-black/30">
                            {current?.imageUrl ? (
                              <Image
                                width={96}
                                height={96}
                                unoptimized
                                src={current.imageUrl}
                                alt={gift.name}
                                className="h-full w-full object-cover"
                                loading="lazy"
                              />
                            ) : (
                              <div className="h-full w-full flex items-center justify-center text-xs text-white/40">
                                暂无图片
                              </div>
                            )}
                          </div>
                          <div className="space-y-1">
                            <p className="text-sm uppercase tracking-[0.3em] text-white/50">礼物</p>
                            <p className="text-lg font-semibold text-white">{gift.name}</p>
                            <p className="text-xs text-white/50 break-all">{current?.imageUrl ?? '未设置'}</p>
                          </div>
                        </div>

                        <fieldset disabled={isSaving || isConfirmingDelete} className="grid gap-3 md:grid-cols-2">
                          <label className="space-y-2 md:col-span-2">
                            <span className="text-xs text-white/70">更改名称（留空不改）</span>
                            <input
                              type="text"
                              value={renameInputs[gift.name] ?? ''}
                              onChange={(event) =>
                                setRenameInputs((prev) => ({ ...prev, [gift.name]: event.target.value }))
                              }
                              placeholder={gift.name}
                              className="w-full rounded-xl border border-white/10 bg-white/5 px-4 py-2 text-sm text-white"
                            />
                          </label>
                          <label className="space-y-2">
                            <span className="text-xs text-white/70">价格</span>
                            <input
                              type="text"
                              value={current?.price ?? ''}
                              onChange={(event) =>
                                handleGiftFieldChange(gift.name, 'price', event.target.value)
                              }
                              className="w-full rounded-xl border border-white/10 bg-white/5 px-4 py-2 text-sm text-white"
                            />
                          </label>
                          <label className="space-y-2">
                            <span className="text-xs text-white/70">url_link</span>
                            <input
                              type="text"
                              value={current?.urlLink ?? ''}
                              onChange={(event) =>
                                handleGiftFieldChange(gift.name, 'urlLink', event.target.value)
                              }
                              className="w-full rounded-xl border border-white/10 bg-white/5 px-4 py-2 text-sm text-white"
                            />
                          </label>
                          <label className="space-y-2">
                            <span className="text-xs text-white/70">rate</span>
                            <input
                              type="text"
                              value={current?.rate ?? ''}
                              onChange={(event) =>
                                handleGiftFieldChange(gift.name, 'rate', event.target.value)
                              }
                              className="w-full rounded-xl border border-white/10 bg-white/5 px-4 py-2 text-sm text-white"
                            />
                          </label>
                          <label className="space-y-2">
                            <span className="text-xs text-white/70">分类</span>
                            <input
                              type="text"
                              value={current?.category ?? ''}
                              onChange={(event) =>
                                handleGiftFieldChange(gift.name, 'category', event.target.value)
                              }
                              className="w-full rounded-xl border border-white/10 bg-white/5 px-4 py-2 text-sm text-white"
                            />
                          </label>
                          {canBind && current && current.category.trim() === '老板' && <label className="space-y-2">
                            <span className="text-xs text-white/70">归属老板（DLM ID 或 Discord ID）</span>
                            <input type="text" spellCheck={false} autoComplete="off" placeholder="留空表示未绑定"
                              value={current.ownerId}
                              onChange={event => handleGiftFieldChange(gift.name, 'ownerId', event.target.value)}
                              className="w-full rounded-xl border border-white/10 bg-white/5 px-4 py-2 text-sm text-white" />
                            {current.ownerDisplayName && current.ownerId.trim() === savedSnapshots[gift.name]?.ownerId &&
                              <span className="block break-words text-sm text-amber-200">{current.ownerDisplayName}</span>}
                          </label>}
                          <label className="flex items-center gap-3 rounded-xl border border-white/10 bg-white/5 px-4 py-2 text-sm text-white/80">
                            <input
                              type="checkbox"
                              checked={current?.active ?? true}
                              onChange={(event) =>
                                handleGiftFieldChange(gift.name, 'active', event.target.checked)
                              }
                              className="h-4 w-4"
                            />
                            {current?.active ? '上架中' : '已下架'}
                          </label>
                          <label className="flex items-center gap-3 rounded-xl border border-white/10 bg-white/5 px-4 py-2 text-sm text-white/80">
                            <input
                              type="checkbox"
                              checked={current?.staffOnlyGift ?? false}
                              onChange={(event) =>
                                handleGiftFieldChange(gift.name, 'staffOnlyGift', event.target.checked)
                              }
                              className="h-4 w-4"
                            />
                            仅客服可打赏
                          </label>
                        </fieldset>

                        <div className="space-y-2">
                          <input
                            key={inputKey}
                            type="file"
                            accept="image/png,image/jpeg,image/gif"
                            className="w-full cursor-pointer rounded-xl border border-white/10 bg-white/5 px-4 py-2 text-xs text-white file:mr-4 file:rounded-md file:border-0 file:bg-[#5c43a3] file:px-3 file:py-1 file:text-white hover:border-white/20"
                            onChange={(event) => handleFileChange(gift.name, event.target.files?.[0] ?? null)}
                            disabled={isSaving || isConfirmingDelete}
                          />
                          <button
                            type="button"
                            onClick={() => handleUpdate(gift.name)}
                            disabled={isSaving || isConfirmingDelete}
                            className={`inline-flex w-full items-center justify-center rounded-full px-4 py-2 text-xs uppercase tracking-[0.3em] text-white disabled:opacity-60 ${
                              isDirty
                                ? 'bg-emerald-500 hover:bg-emerald-400'
                                : 'bg-white/15 hover:bg-white/25'
                            }`}
                          >
                            {isSaving ? '保存中…' : '保存修改'}
                          </button>
                          {status ? (
                            <p className={`text-xs ${status === '已更新' ? 'text-emerald-300' : 'text-rose-300'}`}>
                              {status}
                            </p>
                          ) : null}
                          <button
                            type="button"
                            disabled={isSaving || deleting !== null}
                            aria-expanded={isConfirmingDelete}
                            onClick={() => {
                              setDeleteTarget(isConfirmingDelete ? null : gift.name);
                              setDeleteError('');
                              setDeleteMessage('');
                            }}
                            className="inline-flex w-full items-center justify-center rounded-full border border-rose-400/30 px-4 py-2 text-xs text-rose-300 hover:bg-rose-500/10 disabled:opacity-60"
                          >
                            删除礼物
                          </button>
                          {isConfirmingDelete ? (
                            <div role="group" aria-label={`确认删除${gift.name}`} className="space-y-3 rounded-2xl border border-rose-400/30 bg-rose-500/10 p-4">
                              <p className="text-sm font-medium text-rose-200 break-all">确定删除「{gift.name}」？</p>
                              <p className="text-xs leading-6 text-white/70">
                                如需保留礼物墙记录，请改用下架。
                              </p>
                              <div className="flex flex-wrap gap-2">
                                <button type="button" disabled={isDeleting} onClick={() => { setDeleteTarget(null); setDeleteError(''); }}
                                  className="rounded-full border border-white/20 px-4 py-2 text-xs text-white hover:bg-white/10 disabled:opacity-60">
                                  取消
                                </button>
                                <button type="button" disabled={isDeleting} onClick={() => handleDelete(gift.name)}
                                  className="rounded-full bg-rose-600 px-4 py-2 text-xs text-white hover:bg-rose-500 disabled:opacity-60">
                                  {isDeleting ? '删除中…' : '确认删除'}
                                </button>
                              </div>
                              {deleteError ? <p role="alert" className="text-xs text-rose-300">{deleteError}</p> : null}
                            </div>
                          ) : null}
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            ))
          )}
        </div>
      )}
    </div>
  );
}

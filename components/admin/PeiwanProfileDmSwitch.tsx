'use client';

import { useState } from 'react';
import { ExclamationTriangleIcon } from '@heroicons/react/24/outline';

const endpoint = '/api/admin/master-controls';

async function readEnabled(response: Response): Promise<boolean> {
  if (!response.ok) throw new Error('master_controls_request_failed');
  const data = await response.json();
  if (typeof data?.peiwanProfileDmEnabled !== 'boolean') throw new Error('invalid_master_controls');
  return data.peiwanProfileDmEnabled;
}

export function PeiwanProfileDmSwitch({ initialEnabled }: { initialEnabled: boolean }) {
  const [enabled, setEnabled] = useState(initialEnabled);
  const [saving, setSaving] = useState(false);
  const [failed, setFailed] = useState(false);

  async function toggle() {
    if (saving) return;
    const next = !enabled;
    setSaving(true);
    setFailed(false);
    try {
      const response = await fetch(endpoint, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ peiwanProfileDmEnabled: next }),
        signal: AbortSignal.timeout(15_000),
      });
      setEnabled(await readEnabled(response));
    } catch {
      try {
        const response = await fetch(endpoint, { cache: 'no-store', signal: AbortSignal.timeout(15_000) });
        const actual = await readEnabled(response);
        setEnabled(actual);
        setFailed(actual !== next);
      } catch {
        window.location.reload();
        return;
      }
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="rounded-3xl border border-white/10 bg-white/5 p-5 sm:p-6">
      <button
        type="button"
        role="switch"
        aria-labelledby="peiwan-profile-dm-label"
        aria-checked={enabled}
        aria-disabled={saving}
        aria-busy={saving}
        aria-invalid={failed || undefined}
        onClick={toggle}
        className="flex min-h-11 w-full cursor-pointer items-center justify-between gap-4 rounded-lg px-1 text-left focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-cyan-200 aria-disabled:cursor-wait"
      >
        <span id="peiwan-profile-dm-label" className="text-base font-medium">陪玩资料更新私信</span>
        <span className="flex items-center gap-3">
          {failed && <ExclamationTriangleIcon aria-hidden="true" className="size-5 text-amber-300" />}
          {saving && <span aria-hidden="true" className="size-4 animate-spin rounded-full border-2 border-white/30 border-t-white motion-reduce:animate-none" />}
          <span aria-hidden="true" className={`flex h-6 w-11 shrink-0 items-center rounded-full border p-0.5 ${enabled ? 'border-cyan-200 bg-cyan-200' : 'border-white/50 bg-white/10'}`}>
            <span className={`size-[18px] rounded-full transition-transform motion-reduce:transition-none ${enabled ? 'translate-x-5 bg-slate-950' : 'bg-white'}`} />
          </span>
        </span>
      </button>
    </div>
  );
}

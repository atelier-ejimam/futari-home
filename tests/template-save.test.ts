import { describe, expect, it, vi } from 'vitest';
import { createHousehold } from '../src/shared/planner';
import type { Bootstrap, Household, Template } from '../src/shared/types';
import { ApiError } from '../src/client/api';
import { saveTemplate } from '../src/client/template-save';

function setup() {
  const base = createHousehold();
  const template = { id: 't1', title: '掃除', icon: '🧹', category: '家事', minutes: 20, difficulty: 1,
    recurrence: { kind: 'weekly', weekdays: [1], interval: 1, day: 1, anchor: '2026-10-22' }, active: true, fixed: null, preferred: null,
    skill: { a: 1, b: 1 }, unavailable: [], earliest: '06:00', latest: '23:00', flexDays: 0,
    reminder: 'due', note: '', priority: 'normal' } satisfies Template;
  base.templates.push(template);
  const latest = structuredClone(base);
  const bootstrap = (state: Household): Bootstrap => ({ state, me: 'a', local: true, pushKey: null, pushReady: false, serverTime: '' });
  return { base, template, bootstrap, latest };
}

describe('saveTemplate', () => {
  it('uses the latest version for an edit when an unrelated update occurred', async () => {
    const { base, latest, bootstrap } = setup();
    latest.version++;
    const send = vi.fn().mockResolvedValue('ok');
    await expect(saveTemplate({ id: 't1' }, base, async () => bootstrap(latest), send)).resolves.toBe('ok');
    expect(send).toHaveBeenCalledWith(latest.version, expect.any(String));
    expect(send).toHaveBeenCalledTimes(1);
  });

  it('refuses to save when the edited template changed', async () => {
    const { base, latest, bootstrap } = setup();
    latest.templates[0].title = '相手の変更';
    const send = vi.fn();
    await expect(saveTemplate({ id: 't1' }, base, async () => bootstrap(latest), send))
      .rejects.toMatchObject({ message: 'この家事の設定が更新されました。画面を閉じて開き直してください。', status: 409 });
    expect(send).not.toHaveBeenCalled();
  });

  it('refreshes and retries one CAS conflict with the same key when the template is unchanged', async () => {
    const { base, latest, bootstrap } = setup();
    const retried = structuredClone(latest); retried.version++;
    const refresh = vi.fn().mockResolvedValueOnce(bootstrap(latest)).mockResolvedValueOnce(bootstrap(retried));
    const send = vi.fn().mockRejectedValueOnce(new ApiError('conflict', 409)).mockResolvedValueOnce('ok');
    await expect(saveTemplate({ id: 't1' }, base, refresh, send)).resolves.toBe('ok');
    expect(send).toHaveBeenCalledTimes(2);
    expect(send.mock.calls[0][0]).toBe(latest.version);
    expect(send.mock.calls[1][0]).toBe(retried.version);
    expect(send.mock.calls[1][1]).toBe(send.mock.calls[0][1]);
  });

  it('refuses to retry if the template was deleted before the retry', async () => {
    const { base, latest, bootstrap } = setup();
    const retried = structuredClone(latest); retried.version++; retried.templates = [];
    const refresh = vi.fn().mockResolvedValueOnce(bootstrap(latest)).mockResolvedValueOnce(bootstrap(retried));
    const send = vi.fn().mockRejectedValueOnce(new ApiError('conflict', 409));
    await expect(saveTemplate({ id: 't1' }, base, refresh, send)).rejects.toMatchObject({ status: 409 });
    expect(send).toHaveBeenCalledTimes(1);
  });
});

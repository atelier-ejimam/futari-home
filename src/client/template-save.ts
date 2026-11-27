import { ApiError } from './api';
import type { Bootstrap, Household } from '../shared/types';

const conflictMessage = 'この家事の設定が更新されました。画面を閉じて開き直してください。';
const refreshError = '通信状態を確認してから、もう一度お試しください。';

function templateId(payload: unknown): string | null {
  if (!payload || typeof payload !== 'object' || !('id' in payload)) return null;
  const id = (payload as { id?: unknown }).id;
  return typeof id === 'string' && id.length > 0 ? id : null;
}

function unchanged(base: Household, latest: Household, id: string): boolean {
  const original = base.templates.find(template => template.id === id);
  const current = latest.templates.find(template => template.id === id);
  return !!original && !!current && JSON.stringify(original) === JSON.stringify(current);
}

export async function saveTemplate<T>(
  payload: unknown,
  base: Household,
  refresh: () => Promise<Bootstrap | undefined>,
  send: (version: number, key: string) => Promise<T>,
): Promise<T> {
  const id = templateId(payload);
  const key = crypto.randomUUID();
  const latest = await refresh();
  if (!latest) throw new ApiError(refreshError, 0);
  if (id && !unchanged(base, latest.state, id)) throw new ApiError(conflictMessage, 409);

  try {
    return await send(latest.state.version, key);
  } catch (error) {
    if (!(error instanceof ApiError) || error.status !== 409) throw error;
  }

  const retried = await refresh();
  if (!retried) throw new ApiError(refreshError, 0);
  if (id && !unchanged(base, retried.state, id)) throw new ApiError(conflictMessage, 409);
  return send(retried.state.version, key);
}

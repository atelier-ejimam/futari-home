import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { addDays, createHousehold, replan, todayJst } from '../src/shared/planner';
import { monthlyStats } from '../src/shared/stats';
import type { Chore, Household, ShoppingItem } from '../src/shared/types';
import { handle, type Env } from '../src/server/app';
import { executeAction } from '../src/server/actions';
import { loadState, saveState } from '../src/server/store';

type SqlValue = string | number | null | Uint8Array | bigint;
class Statement {
  private values: SqlValue[] = [];
  constructor(private readonly db: DatabaseSync, private readonly sql: string) {}
  bind(...values: SqlValue[]) { this.values = values; return this; }
  async all<T = Record<string, unknown>>() {
    const results = this.db.prepare(this.sql).all(...this.values) as T[];
    return { results, success: true, meta: { changes: 0 } };
  }
  async first<T = Record<string, unknown>>(column?: string) {
    const row = this.db.prepare(this.sql).get(...this.values) as Record<string, unknown> | undefined;
    return (column && row ? row[column] : row) as T | null;
  }
  async run() {
    const result = this.db.prepare(this.sql).run(...this.values);
    return { success: true, meta: { changes: Number(result.changes), last_row_id: Number(result.lastInsertRowid) } };
  }
  async runOrRead() {
    if (/^\s*(SELECT|PRAGMA)\b/i.test(this.sql)) {
      return { results: this.db.prepare(this.sql).all(...this.values), success: true, meta: { changes: 0 } };
    }
    const result = this.db.prepare(this.sql).run(...this.values);
    return { results: [], success: true, meta: { changes: Number(result.changes), last_row_id: Number(result.lastInsertRowid) } };
  }
}
class SQLiteD1 {
  preparedCount = 0;
  lastBatchSize = 0;
  constructor(readonly sqlite: DatabaseSync) {}
  prepare(sql: string) { this.preparedCount++; return new Statement(this.sqlite, sql); }
  async batch(statements: Statement[]) {
    this.lastBatchSize = statements.length;
    this.sqlite.exec('BEGIN');
    try {
      const output = [];
      for (const statement of statements) output.push(await statement.runOrRead());
      this.sqlite.exec('COMMIT');
      return output;
    } catch (error) {
      this.sqlite.exec('ROLLBACK');
      throw error;
    }
  }
}

let sqlite: DatabaseSync;
let db: SQLiteD1;
let env: Env;
const now = new Date();
const at = new Date(now.getTime() - 60_000).toISOString();

beforeEach(() => {
  sqlite = new DatabaseSync(':memory:');
  sqlite.exec(readFileSync(resolve('migrations/0001_core.sql'), 'utf8'));
  sqlite.exec(readFileSync(resolve('migrations/0002_push.sql'), 'utf8'));
  db = new SQLiteD1(sqlite);
  env = { DB: db as unknown as D1Database, ASSETS: { fetch: async () => new Response('asset') } as unknown as Fetcher } as Env;
});
afterEach(() => sqlite.close());

function context() {
  const pending: Promise<unknown>[] = [];
  return { pending, ctx: { waitUntil(promise: Promise<unknown>) { pending.push(promise); } } as ExecutionContext };
}
async function post(path: string, input: unknown, version: number, key = crypto.randomUUID()) {
  const request = new Request(`https://futari.test${path}`, {
    method: 'POST', headers: { Origin: 'https://futari.test', 'Content-Type': 'application/json' },
    body: JSON.stringify({ ...((input && typeof input === 'object') ? input : {}), version, key }),
  });
  const { ctx, pending } = context();
  const response = await handle(request, env, ctx, 'a', true);
  await Promise.all(pending);
  return { response, data: await response.json() as { data?: { state: Household }; error?: string; changes?: unknown[] } };
}
async function seed(state: Household) {
  const before = await loadState(db as unknown as D1Database);
  await saveState(db as unknown as D1Database, before, state, now);
  return state;
}
function sampleChore(id = 'c1'): Chore {
  return { id, templateId: null, key: id, title: '食器を洗う', icon: '🧼', minutes: 15, difficulty: 3, effort: 15,
    date: '2026-10-23', dueDate: '2026-10-23', earliest: '00:00', latest: '23:59', time: '20:00', assignee: 'a', lock: 'none',
    status: 'planned', planning: 'scheduled', reasons: [], completedBy: null, completedAt: null, actualMinutes: null,
    reminder: 'none', requestedTo: null, declinedBy: null, note: '' };
}
function sampleItem(id: string, productId: string | null = null): ShoppingItem {
  return { id, productId, checkId: null, title: '牛乳', quantity: '1', estimate: 250, actual: null, shopper: 'a', payer: 'b',
    locked: true, payerLocked: true, date: '2026-10-23', dueDate: '2026-10-23', time: null, scope: 'shared', status: 'needed',
    planning: 'scheduled', purchasedAt: null, purchasedBy: null, sessionId: null, note: '' };
}

describe('D1 persistence and API invariants', () => {
  it('allows an explicit assignment after declining while rejecting unconfirmed deadline changes', () => {
    const state = createHousehold();
    const chore = sampleChore(); chore.date = todayJst(now); chore.dueDate = chore.date; chore.declinedBy = 'a'; state.chores.push(chore);
    executeAction(state, 'chore', { id: chore.id, mode: 'assign', assignee: 'a', lock: 'assignee' }, 'a', now);
    expect(chore.declinedBy).toBeNull();
    expect(chore.assignee).toBe('a');
    expect(() => executeAction(state, 'chore', { id: chore.id, mode: 'assign', date: addDays(todayJst(now), 1) }, 'a', now)).toThrow('期限を過ぎる場合');
  });

  it('persists and reloads 90 generated chores in a small D1 batch', async () => {
    const before = await loadState(db as unknown as D1Database);
    const state = structuredClone(before);
    const anchor = todayJst(now);
    state.templates = Array.from({ length: 3 }, (_, index) => ({
      id: `daily-${index}`, title: `毎日の家事${index}`, icon: '🧹', category: '家事', minutes: 15, difficulty: 3,
      recurrence: { kind: 'daily' as const, interval: 1, weekdays: [], day: 1, anchor }, active: true, fixed: null, preferred: null,
      skill: { a: 3, b: 3 }, unavailable: [], earliest: '06:00', latest: '23:00', flexDays: 0,
      reminder: 'none' as const, note: '', priority: 'normal' as const,
    }));
    replan(state, now);
    expect(state.chores).toHaveLength(90);

    db.preparedCount = 0;
    await saveState(db as unknown as D1Database, before, state, now);
    expect(db.lastBatchSize).toBeLessThan(10);
    expect(db.preparedCount).toBeLessThan(10);
    const loaded = await loadState(db as unknown as D1Database);
    expect(loaded.chores).toHaveLength(90);
    expect(loaded.templates).toHaveLength(3);
  });

  it('loads the migrated household, saves records, and rejects stale writes atomically', async () => {
    const first = await loadState(db as unknown as D1Database);
    expect(first.members.map(member => member.id)).toEqual(['a', 'b']);
    const next = structuredClone(first); next.chores.push(sampleChore());
    await saveState(db as unknown as D1Database, first, next, now);
    expect((await loadState(db as unknown as D1Database)).chores).toHaveLength(1);
    await expect(saveState(db as unknown as D1Database, first, next, now)).rejects.toThrow('相手が先に更新しました');
    expect((await loadState(db as unknown as D1Database)).chores).toHaveLength(1);
  });

  it('records a completion once even when two clients submit it', async () => {
    const state = createHousehold(); state.chores.push(sampleChore()); await seed(state);
    const input = { action: 'complete', payload: { id: 'c1', by: 'a', at, minutes: 15, note: '' } };
    const first = await post('/api/v1/actions', input, state.version);
    expect(first.response.status).toBe(200);
    const second = await post('/api/v1/actions', input, first.data.data!.state.version);
    expect(second.response.status).toBe(200);
    const saved = await loadState(db as unknown as D1Database);
    expect(saved.chores[0].status).toBe('completed');
    expect(saved.chores.filter(chore => chore.status === 'completed')).toHaveLength(1);
    expect(saved.activity.filter(entry => entry.text.includes('記録しました'))).toHaveLength(1);
  });

  it('clears overdue planning warnings when a chore is completed', () => {
    const state = createHousehold();
    const chore = sampleChore();
    chore.planning = 'needs_attention'; chore.reasons = ['期限を過ぎています'];
    state.chores.push(chore);
    executeAction(state, 'complete', { id: chore.id, by: 'a', at, minutes: 15, note: '' }, 'a', now);
    expect(chore.status).toBe('completed');
    expect(chore.planning).toBe('scheduled');
    expect(chore.reasons).toEqual([]);
  });

  it('completes a matching generated occurrence when recording past work', () => {
    const state = createHousehold();
    const date = todayJst(now);
    state.templates.push({
      id: 'template-1', title: '食器を洗う', icon: '🧼', category: '家事', minutes: 15, difficulty: 3,
      recurrence: { kind: 'daily', interval: 1, weekdays: [], day: 1, anchor: date }, active: true, fixed: null,
      preferred: null, skill: { a: 3, b: 3 }, unavailable: [], earliest: '06:00', latest: '23:00', flexDays: 0,
      reminder: 'due', note: '', priority: 'normal',
    });
    const chore = sampleChore();
    chore.templateId = 'template-1'; chore.key = `template-1:${date}`; chore.date = date; chore.dueDate = date;
    state.chores.push(chore);
    executeAction(state, 'retrospective_chore', {
      title: '食器を洗う', icon: '🧼', templateId: 'template-1', by: 'a', at: now.toISOString(), minutes: 15,
    }, 'a', now);
    expect(state.chores.filter(item => item.key === `template-1:${date}`)).toHaveLength(1);
    expect(chore.status).toBe('completed');
    expect(chore.completedBy).toBe('a');
  });

  it('adds a one-off chore on a past date without changing its template recurrence', () => {
    const state = createHousehold();
    const date = addDays(todayJst(now), -3);
    const template = {
      id: 'once-template', title: '床を拭く', icon: '🧽', category: '家事', minutes: 25, difficulty: 4,
      recurrence: { kind: 'daily' as const, interval: 1, weekdays: [], day: 1, anchor: todayJst(now) }, active: true,
      fixed: null, preferred: null, skill: { a: 3, b: 3 }, unavailable: [], earliest: '06:00', latest: '23:00',
      flexDays: 2, reminder: 'due' as const, note: '', priority: 'normal' as const,
    };
    state.templates.push(template);
    const before = structuredClone(template.recurrence);
    executeAction(state, 'chore_once', { templateId: template.id, date }, 'a', now);
    const added = state.chores.find(chore => chore.date === date)!;
    expect(added).toMatchObject({ title: '床を拭く', icon: '🧽', minutes: 25, difficulty: 4, dueDate: date, templateId: template.id, key: `${template.id}:${date}` });
    expect(template.recurrence).toEqual(before);
    expect(() => executeAction(state, 'chore_once', { templateId: template.id, date }, 'a', now)).toThrow('すでに登録されています');

    const future = addDays(todayJst(now), 1);
    const futureState = createHousehold(); futureState.templates.push(structuredClone(template));
    executeAction(futureState, 'chore_once', { templateId: template.id, date: future }, 'a', now);
    expect(futureState.chores.filter(chore => chore.key === `${template.id}:${future}`)).toHaveLength(1);
  });

  it('keeps a past one-off based on an after-completion template during replanning', () => {
    const state = createHousehold();
    const today = todayJst(now); const date = addDays(today, -3);
    state.templates.push({
      id: 'completion-template', title: '換気扇掃除', icon: '🌀', category: '家事', minutes: 45, difficulty: 5,
      recurrence: { kind: 'after_completion_days', interval: 30, weekdays: [], day: 1, anchor: today }, active: true,
      fixed: null, preferred: null, skill: { a: 3, b: 3 }, unavailable: [], earliest: '06:00', latest: '23:00',
      flexDays: 0, reminder: 'due', note: '', priority: 'normal',
    });
    executeAction(state, 'chore_once', { templateId: 'completion-template', date }, 'a', now);
    const added = state.chores.find(chore => chore.date === date)!;
    expect(added).toMatchObject({ templateId: 'completion-template', status: 'planned' });
    expect(added.key).toMatch(/^manual:/);
  });

  it('matches a Sunday retrospective entry to its generated weekend occurrence', () => {
    const state = createHousehold();
    const today = todayJst(now);
    const day = new Date(`${today}T00:00:00Z`).getUTCDay();
    const sunday = addDays(today, -(day || 7));
    const saturday = addDays(sunday, -1);
    const template = {
      id: 'weekend-template', title: '浴室掃除', icon: '🛁', category: '家事', minutes: 30, difficulty: 4,
      recurrence: { kind: 'weekend' as const, interval: 1, weekdays: [], day: 1, anchor: saturday }, active: true,
      fixed: null, preferred: null, skill: { a: 3, b: 3 }, unavailable: [], earliest: '06:00', latest: '23:00',
      flexDays: 0, reminder: 'due' as const, note: '', priority: 'normal' as const,
    };
    state.templates.push(template);
    const chore = sampleChore(); chore.templateId = template.id; chore.key = `${template.id}:weekend:${saturday}`; chore.date = saturday;
    state.chores.push(chore);
    executeAction(state, 'retrospective_chore', {
      title: '別名', templateId: template.id, by: 'a', at: `${sunday}T12:00:00.000Z`, minutes: 30,
    }, 'a', now);
    expect(state.chores.filter(item => item.key === `${template.id}:weekend:${saturday}`)).toHaveLength(1);
    expect(chore.status).toBe('completed');
    expect(() => executeAction(state, 'retrospective_chore', {
      title: '別名', templateId: template.id, by: 'a', at: `${sunday}T12:00:00.000Z`, minutes: 30,
    }, 'a', now)).toThrow('すでに完了しています');
  });

  it('uses a saved template occurrence key for a new retrospective record', () => {
    const state = createHousehold();
    const date = todayJst(now);
    state.templates.push({
      id: 'retro-template', title: '窓拭き', icon: '🪟', category: '家事', minutes: 35, difficulty: 4,
      recurrence: { kind: 'daily', interval: 1, weekdays: [], day: 1, anchor: date }, active: true, fixed: null,
      preferred: null, skill: { a: 3, b: 3 }, unavailable: [], earliest: '06:00', latest: '23:00', flexDays: 0,
      reminder: 'due', note: '', priority: 'normal',
    });
    executeAction(state, 'retrospective_chore', {
      title: '別名', templateId: 'retro-template', by: 'a', at: now.toISOString(), minutes: 40,
    }, 'a', now);
    const record = state.chores.find(chore => chore.key === `retro-template:${date}`)!;
    expect(record).toMatchObject({ templateId: 'retro-template', title: '窓拭き', icon: '🪟', minutes: 35, actualMinutes: 40 });
    expect(state.chores.filter(chore => chore.key === `retro-template:${date}`)).toHaveLength(1);
  });

  it('does not purchase one item twice and assigns one session to a purchase batch', async () => {
    const state = createHousehold(); state.shopping.push(sampleItem('s1'), sampleItem('s2')); await seed(state);
    const action = { action: 'purchase', payload: { items: [{ id: 's1', actual: 250, payer: 'b' }, { id: 's2', actual: 250, payer: 'b' }], by: 'a', at } };
    const first = await post('/api/v1/actions', action, state.version);
    expect(first.response.status).toBe(200);
    const second = await post('/api/v1/actions', { action: 'purchase', payload: { items: [{ id: 's1', actual: 250, payer: 'b' }], by: 'a', at } }, first.data.data!.state.version);
    expect(second.response.status).toBe(200);
    const saved = await loadState(db as unknown as D1Database);
    expect(new Set(saved.shopping.map(item => item.sessionId)).size).toBe(1);
    expect(saved.shopping.filter(item => item.status === 'purchased')).toHaveLength(2);
    expect(saved.shopping.reduce((sum, item) => sum + (item.actual ?? 0), 0)).toBe(500);

    const retro = executeAction(saved, 'retrospective_shopping', {
      title: '記録漏れ（価格不明）', quantity: '1', actual: null, by: 'a', payer: 'b', at,
      scope: 'shared', productId: null, note: '',
    }, 'a', now);
    expect(retro.changed).toBe(true);
    const unknownItem = saved.shopping.find(item => item.title === '記録漏れ（価格不明）')!;
    executeAction(saved, 'retrospective_shopping', {
      title: '記録漏れ（0円）', quantity: '1', actual: null, by: 'a', payer: 'b', at,
      scope: 'shared', productId: null, note: '',
    }, 'a', now);
    const zeroItem = saved.shopping.find(item => item.title === '記録漏れ（0円）')!;
    executeAction(saved, 'correct_purchase', {
      items: [{ id: zeroItem.id, actual: 0, payer: 'b' }], by: 'a', at,
    }, 'a', now);

    const stats = monthlyStats(saved, at.slice(0, 7));
    expect(stats.unknown).toBe(1);
    expect(stats.spend).toEqual({ a: 0, b: 500 });
    expect(stats.actual.a).toBe(36); // まとめ買い14分 + 記録買い物2回で各11分
    expect(stats.trips).toBe(3);
    expect(unknownItem.actual).toBeNull();
    expect(zeroItem.actual).toBe(0);
  });

  it('creates a replenishment purchase once across repeated responses', async () => {
    const state = createHousehold();
    state.products.push({ id: 'soap', title: '洗剤', category: '日用品', price: 500, cycle: 30, lead: 0, nextCheck: '2026-10-22', lastRestocked: null, active: true });
    state.checks.push({ id: 'check-soap', productId: 'soap', date: '2026-10-22', response: null, respondedAt: null }); await seed(state);
    const input = { action: 'replenishment', payload: { id: 'check-soap', response: 'buy' } };
    const first = await post('/api/v1/actions', input, state.version);
    expect(first.response.status).toBe(200);
    const second = await post('/api/v1/actions', input, first.data.data!.state.version);
    expect(second.response.status).toBe(200);
    const saved = await loadState(db as unknown as D1Database);
    expect(saved.shopping.filter(item => item.checkId === 'check-soap' && item.status === 'needed')).toHaveLength(1);
  });

  it('restores a newly created product initial check after undoing its first purchase', () => {
    const state = createHousehold();
    const firstCheck = '2026-10-22';
    executeAction(state, 'shopping', {
      title: '新しい洗剤', quantity: '1', estimate: 400, shopper: 'a', payer: 'b',
      date: firstCheck, dueDate: '2026-10-25', scope: 'shared', note: '', productId: null,
      cycle: 30, firstCheck, lead: 0,
    }, 'a', now);
    const product = state.products[0];
    const item = state.shopping.find(entry => entry.productId === product.id)!;
    expect(product.initialCheck).toBe(firstCheck);

    executeAction(state, 'purchase', { items: [{ id: item.id, actual: 390, payer: 'b' }], by: 'a', at }, 'a', now);
    expect(product.nextCheck).not.toBe(firstCheck);
    executeAction(state, 'undo_purchase', { id: item.id }, 'a', now);
    expect(product.nextCheck).toBe(firstCheck);
    expect(product.lastRestocked).toBeNull();
  });

  it('rejects an event apply after the preview base version changed', async () => {
    const initial = await loadState(db as unknown as D1Database);
    const event = { member: 'a', type: 'overtime', date: '2026-10-23', start: '18:00', end: '22:00', title: '残業', private: false };
    const previewRequest = new Request('https://futari.test/api/v1/plan/preview', { method: 'POST', headers: { Origin: 'https://futari.test', 'Content-Type': 'application/json' }, body: JSON.stringify({ event }) });
    const { ctx } = context();
    const preview = await handle(previewRequest, env, ctx, 'a', true);
    expect(preview.status).toBe(200);
    const changed = createHousehold(); changed.settings.garden = true; await seed(changed);
    const apply = await post('/api/v1/plan/apply', { expiresAt: new Date(Date.now() + 60_000).toISOString(), event }, initial.version);
    expect(apply.response.status).toBe(409);
    expect((await loadState(db as unknown as D1Database)).events).toHaveLength(0);
  });
});

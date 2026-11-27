import { describe, expect, it } from 'vitest';
import { addDays, createHousehold, dayOfWeek, effort, replan, todayJst } from '../src/shared/planner';
import type { Chore, Recurrence, ShoppingItem, Template } from '../src/shared/types';

const now = new Date('2026-10-22T09:00:00.000Z'); // 18:00 JST
function template(id: string, recurrence: Recurrence, extra: Partial<Template> = {}): Template {
  return {
    id, title: id, icon: '🧺', category: '家事', minutes: 20, difficulty: 3, recurrence, active: true,
    fixed: null, preferred: null, skill: { a: 3, b: 3 }, unavailable: [], earliest: '00:00', latest: '23:59',
    flexDays: 0, reminder: 'none', note: '', priority: 'normal', ...extra,
  };
}
function chore(id: string, options: Partial<Chore> = {}): Chore {
  return {
    id, templateId: null, key: id, title: id, icon: '🧺', minutes: 20, difficulty: 3, effort: 20,
    date: '2026-10-23', dueDate: '2026-10-23', earliest: '00:00', latest: '23:59', time: null, assignee: null,
    lock: 'none', status: 'planned', planning: 'scheduled', reasons: [], completedBy: null, completedAt: null,
    actualMinutes: null, reminder: 'none', requestedTo: null, declinedBy: null, note: '', ...options,
  };
}
function shoppingItem(id: string, options: Partial<ShoppingItem> = {}): ShoppingItem {
  return { id, productId: null, checkId: null, title: id, quantity: '1', estimate: 300, actual: null, shopper: 'a', payer: 'b',
    locked: false, payerLocked: false, date: '2026-10-23', dueDate: '2026-10-23', time: null, scope: 'shared', status: 'needed',
    planning: 'scheduled', purchasedAt: null, purchasedBy: null, sessionId: null, note: '', ...options };
}

describe('planner date and effort helpers', () => {
  it('uses JST calendar dates around UTC midnight', () => {
    expect(todayJst(new Date('2026-10-22T15:30:00Z'))).toBe('2026-10-23');
  });
  it('adds calendar days over leap day and reports ISO weekdays', () => {
    expect(addDays('2024-02-28', 2)).toBe('2024-03-01');
    expect(dayOfWeek('2026-10-26')).toBe(1);
    expect(dayOfWeek('2026-10-25')).toBe(7);
  });
  it('applies difficulty multipliers independently of assignee', () => {
    expect(effort(30, 4)).toBe(36);
    expect(effort(30, 1)).toBe(24);
  });
  it('starts with two empty members and no demo chores or shopping', () => {
    const state = createHousehold();
    expect(state.members.map(m => m.name)).toEqual(['自分', 'パートナー']);
    expect(state.members[0].routines).toHaveLength(7);
    expect(state.chores).toEqual([]);
    expect(state.shopping).toEqual([]);
  });
});

describe('replan', () => {
  it('generates month-end occurrences on the last day of short months', () => {
    const state = createHousehold();
    state.templates = [
      template('month', { kind: 'monthly_day', interval: 1, weekdays: [], day: 31, anchor: '2026-01-31' }),
      template('flex', { kind: 'once', interval: 1, weekdays: [], day: 0, anchor: '2026-02-03' }, { flexDays: 2 }),
    ];
    replan(state, new Date('2026-02-01T00:00:00Z'));
    expect(state.chores.map(c => c.date)).toContain('2026-02-28');
    expect(state.chores.find(c => c.templateId === 'flex')?.dueDate).toBe('2026-02-05');
  });
  it('anchors biweekly recurrence to the specified week', () => {
    const state = createHousehold();
    state.templates = [template('fortnight', { kind: 'every_n_weeks', interval: 2, weekdays: [6], day: 0, anchor: '2026-10-17' })];
    replan(state, new Date('2026-10-22T00:00:00Z'));
    expect(state.chores.map(c => c.date)).toEqual(['2026-10-31', '2026-11-14']);
  });
  it('does not create a completion-based next cycle while the current one is open', () => {
    const state = createHousehold();
    state.templates = [template('cycle', { kind: 'after_completion_days', interval: 10, weekdays: [], day: 0, anchor: '2026-10-23' })];
    const pending = chore('open', { templateId: 'cycle', key: 'cycle:2026-10-23', date: '2026-10-23' });
    state.chores.push(pending);
    replan(state, now);
    expect(state.chores.filter(c => c.templateId === 'cycle')).toHaveLength(1);

    const corrected = createHousehold();
    corrected.templates = [template('cycle', { kind: 'after_completion_days', interval: 10, weekdays: [], day: 0, anchor: '2026-10-23' })];
    corrected.chores.push(
      chore('done-cycle', { templateId: 'cycle', status: 'completed', completedBy: 'a', completedAt: '2026-10-15T10:00:00Z' }),
      chore('stale-cycle', { templateId: 'cycle', key: 'cycle:2026-10-30', date: '2026-10-30' }),
    );
    replan(corrected, now);
    expect(corrected.chores.find(c => c.id === 'stale-cycle')?.status).toBe('canceled');
    expect(corrected.chores.some(c => c.templateId === 'cycle' && c.date === '2026-10-25' && c.status === 'planned')).toBe(true);
  });
  it('does not move an available task on a repeated identical planning pass', () => {
    const state = createHousehold();
    state.templates = [template('daily', { kind: 'daily', interval: 1, weekdays: [], day: 0, anchor: '2026-10-22' })];
    replan(state, now);
    const snapshot = state.chores.map(c => [c.id, c.assignee, c.date, c.time, c.planning]);
    expect(replan(state, now)).toEqual([]);
    expect(state.chores.map(c => [c.id, c.assignee, c.date, c.time, c.planning])).toEqual(snapshot);
  });
  it('moves work away from an overtime window when the other member can do it', () => {
    const state = createHousehold();
    state.templates = [template('laundry', { kind: 'once', interval: 1, weekdays: [], day: 0, anchor: '2026-10-23' }, { preferred: 'a', earliest: '19:00', latest: '21:00' })];
    state.events.push({ id: 'ot', member: 'a', type: 'overtime', date: '2026-10-23', start: '18:30', end: '22:00', title: '', private: false });
    const changes = replan(state, now);
    expect(state.chores[0].assignee).toBe('b');
    expect(state.chores[0].time).toBe('19:00');
    expect(changes).toHaveLength(1);
  });
  it('keeps a manually locked assignee and raises attention when they cannot do it', () => {
    const state = createHousehold();
    const fixed = chore('manual', { assignee: 'a', lock: 'assignee', time: '19:00', earliest: '18:30', latest: '21:00' });
    state.chores.push(fixed);
    state.events.push({ id: 'ot', member: 'a', type: 'overtime', date: fixed.date, start: '18:30', end: '22:00', title: '', private: false });
    replan(state, now);
    expect(fixed.assignee).toBe('a');
    expect(fixed.planning).toBe('needs_attention');
    state.events = [];
    replan(state, now);
    expect(fixed.planning).toBe('scheduled');
  });
  it('preserves completed history and does not schedule new work in the past', () => {
    const state = createHousehold();
    const done = chore('done', { date: '2026-10-20', status: 'completed', completedBy: 'b', completedAt: '2026-10-20T12:00:00Z', assignee: 'a', time: '20:00' });
    state.chores.push(done);
    state.templates = [template('past', { kind: 'once', interval: 1, weekdays: [], day: 0, anchor: '2026-10-20' })];
    replan(state, now);
    expect(done.assignee).toBe('a');
    expect(done.completedBy).toBe('b');
    expect(state.chores.some(c => c.templateId === 'past')).toBe(false);
  });
  it('creates at most one outstanding replenishment check per product', () => {
    const state = createHousehold();
    state.products.push(
      { id: 'soap', title: '洗剤', category: '日用品', price: null, cycle: 30, lead: 0, nextCheck: '2026-10-20', lastRestocked: null, active: true },
      { id: 'future', title: '未来品', category: '日用品', price: null, cycle: 30, lead: 0, nextCheck: '2026-10-25', lastRestocked: null, active: true },
    );
    replan(state, now);
    replan(state, now);
    expect(state.checks.filter(c => c.productId === 'soap' && c.response === null)).toHaveLength(1);
    expect(state.checks.some(c => c.productId === 'future')).toBe(false);
    expect(state.shopping).toHaveLength(0);
    state.checks[0].response = 'still_have';
    replan(state, now);
    expect(state.products[0].nextCheck).toBe('2026-11-21');
    expect(state.checks.filter(c => c.productId === 'soap' && c.response === null)).toHaveLength(0);
  });

  it('uses holiday hours, explicit at-home windows, and full-day rest blocks', () => {
    const holiday = createHousehold();
    holiday.members[0].routines[5].wake = '10:00';
    holiday.members[0].routines[5].bed = '20:00';
    holiday.templates = [template('holiday', { kind: 'once', interval: 1, weekdays: [], day: 0, anchor: '2026-10-23' }, { fixed: 'a', earliest: '09:00', latest: '11:00' })];
    holiday.events.push({ id: 'holiday-event', member: 'a', type: 'holiday', date: '2026-10-23', start: '00:00', end: '23:59', title: '', private: false });
    replan(holiday, now);
    expect(holiday.chores[0].time).toBe('10:00');

    const atHome = createHousehold();
    atHome.templates = [template('home', { kind: 'once', interval: 1, weekdays: [], day: 0, anchor: '2026-10-23' }, { fixed: 'a', earliest: '12:00', latest: '13:00' })];
    atHome.events.push({ id: 'home-event', member: 'a', type: 'home', date: '2026-10-23', start: '12:00', end: '13:00', title: '', private: false });
    replan(atHome, now);
    expect(atHome.chores[0].time).toBe('12:00');

    const resting = createHousehold();
    resting.templates = [template('rest', { kind: 'once', interval: 1, weekdays: [], day: 0, anchor: '2026-10-23' }, { fixed: 'a', earliest: '18:30', latest: '21:00' })];
    resting.events.push({ id: 'rest-event', member: 'a', type: 'rest', date: '2026-10-23', start: '22:00', end: '22:00', title: '', private: false });
    replan(resting, now);
    expect(resting.chores[0].planning).toBe('needs_attention');
  });

  it('schedules locked shopping at the overtime-adjusted return window and preserves it when impossible', () => {
    const state = createHousehold();
    const item = shoppingItem('locked-shop', { shopper: 'a', payer: 'b', locked: true, payerLocked: true });
    state.shopping.push(item);
    state.events.push({ id: 'ot', member: 'a', type: 'overtime', date: '2026-10-23', start: '18:00', end: '22:00', title: '', private: false });
    replan(state, now);
    expect(item.shopper).toBe('a');
    expect(item.time).toBe('21:30');
    state.events.push({ id: 'rest', member: 'a', type: 'rest', date: item.date, start: '12:00', end: '12:01', title: '', private: false });
    replan(state, now);
    expect(item.shopper).toBe('a');
    expect(item.payer).toBe('b');
    expect(item.planning).toBe('needs_attention');
  });

  it('enforces shopping effort against capacity and respects sleeping hours', () => {
    const capacity = createHousehold();
    capacity.members[0].routines[4].capacity = 10;
    const item = shoppingItem('capacity-shop', { shopper: 'a', locked: true });
    capacity.shopping.push(item);
    replan(capacity, now);
    expect(item.planning).toBe('needs_attention');

    const sleep = createHousehold();
    sleep.members[0].routines[4].home = '18:15';
    sleep.members[0].routines[4].bed = '17:50';
    const sleepingItem = shoppingItem('sleeping-shop', { shopper: 'a', locked: true });
    sleep.shopping.push(sleepingItem);
    replan(sleep, now);
    expect(sleepingItem.planning).toBe('needs_attention');
  });

  it('keeps shared spending independent of personal purchases and the current estimate', () => {
    const state = createHousehold(); state.settings.linkedPayer = false;
    const current = shoppingItem('current', { estimate: 100, shopper: 'a', payer: 'a' });
    state.shopping.push(current, shoppingItem('personal-history', { scope: 'personal', status: 'purchased', payer: 'b', actual: 100_000, purchasedAt: '2026-10-10T00:00:00Z' }));
    replan(state, now);
    expect(current.payer).toBe('a');
  });

  it('ignores canceled/completed time conflicts and counts in-progress work against capacity', () => {
    const state = createHousehold();
    state.members[0].routines[4].capacity = 25;
    state.chores.push(
      chore('canceled-overlap', { assignee: 'a', date: '2026-10-23', time: '06:30', status: 'canceled' }),
      chore('completed-overlap', { assignee: 'a', date: '2026-10-23', time: '06:30', status: 'completed', completedBy: 'a', completedAt: '2026-10-20T12:00:00Z' }),
      chore('working', { assignee: 'a', date: '2026-10-23', time: '18:30', status: 'in_progress', minutes: 10 }),
    );
    const task = chore('new-task', { date: '2026-10-23', dueDate: '2026-10-23', earliest: '06:30', latest: '07:00' });
    state.chores.push(task);
    replan(state, now);
    expect(task.assignee).toBe('b');
  });

  it('preserves an exact feasible time and lets an occurrence lock override template fixed', () => {
    const state = createHousehold();
    state.templates = [template('fixed-template', { kind: 'once', interval: 1, weekdays: [], day: 0, anchor: '2026-10-23' }, { fixed: 'a' })];
    const manual = chore('manual-override', { templateId: 'fixed-template', assignee: 'b', lock: 'assignee', time: '20:07' });
    state.chores.push(manual);
    expect(replan(state, now)).toEqual([]);
    expect(manual.assignee).toBe('b');
    expect(manual.time).toBe('20:07');

    const locked = createHousehold();
    const exact = chore('hard-lock', { assignee: 'a', lock: 'all', time: '20:07', earliest: '18:30', latest: '21:00' });
    locked.chores.push(exact);
    locked.events.push({ id: 'rest', member: 'a', type: 'rest', date: exact.date, start: '00:00', end: '23:59', title: '', private: false });
    replan(locked, now);
    expect(exact.assignee).toBe('a');
    expect(exact.time).toBe('20:07');
    expect(exact.planning).toBe('needs_attention');
  });

  it('honors recurrence anchors and keeps deferred completion cycles by occurrence key', () => {
    const state = createHousehold();
    state.templates = [
      template('anchored', { kind: 'daily', interval: 1, weekdays: [], day: 0, anchor: '2026-10-25' }),
      template('deferred', { kind: 'after_completion_days', interval: 10, weekdays: [], day: 0, anchor: '2026-10-01' }),
    ];
    const deferred = chore('deferred-instance', { templateId: 'deferred', key: 'deferred:2026-10-25', date: '2026-10-30', dueDate: '2026-11-01' });
    state.chores.push(chore('deferred-done', { templateId: 'deferred', status: 'completed', completedAt: '2026-10-15T12:00:00Z', completedBy: 'a' }), deferred);
    replan(state, now);
    expect(state.chores.filter(c => c.templateId === 'anchored').every(c => c.date >= '2026-10-25')).toBe(true);
    expect(deferred.status).toBe('planned');
    expect(state.chores.filter(c => c.templateId === 'deferred' && c.status === 'planned')).toHaveLength(1);
  });

  it('creates one occurrence per weekend and keeps its Saturday-based identity after replanning', () => {
    const state = createHousehold();
    state.templates = [template('weekend', { kind: 'weekend', interval: 1, weekdays: [], day: 0, anchor: '2026-10-23' }, { flexDays: 14 })];
    replan(state, now);
    expect(state.chores).toHaveLength(4);
    expect(state.chores.map(c => c.key)).toEqual([
      'weekend:weekend:2026-10-24', 'weekend:weekend:2026-10-31',
      'weekend:weekend:2026-11-07', 'weekend:weekend:2026-11-14',
    ]);
    expect(state.chores.every(c => c.dueDate === addDays(c.key.slice(-10), 1))).toBe(true);
    replan(state, now);
    expect(state.chores).toHaveLength(4);
  });

  it('can generate the current occurrence when planning starts on Sunday', () => {
    const state = createHousehold();
    const sunday = new Date('2026-10-25T00:00:00.000Z');
    state.templates = [template('weekend', { kind: 'weekend', interval: 1, weekdays: [], day: 0, anchor: '2026-10-24' })];
    replan(state, sunday);
    expect(state.chores).toHaveLength(5);
    const currentWeekend = state.chores.find(c => c.key === 'weekend:weekend:2026-10-24')!;
    expect(currentWeekend.date).toBe('2026-10-25');
    expect(currentWeekend.dueDate).toBe('2026-10-25');
  });

  it('moves a Saturday occurrence to Sunday without escaping its weekend or duplicating it', () => {
    const state = createHousehold();
    state.templates = [template('weekend', { kind: 'weekend', interval: 1, weekdays: [], day: 0, anchor: '2026-10-24' }, { fixed: 'a', flexDays: 14, earliest: '10:00', latest: '20:00' })];
    state.events.push({ id: 'rest-sat', member: 'a', type: 'rest', date: '2026-10-24', start: '00:00', end: '23:59', title: '', private: false });
    replan(state, now);
    const occurrence = state.chores[0];
    expect(occurrence.date).toBe('2026-10-25');
    expect(occurrence.dueDate).toBe('2026-10-25');
    expect(occurrence.key).toBe('weekend:weekend:2026-10-24');
    replan(state, now);
    expect(state.chores).toHaveLength(4);
    expect(state.chores.find(c => c.key === occurrence.key)?.id).toBe(occurrence.id);
  });

  it('raises attention when neither weekend day is available and preserves a manual lock', () => {
    const state = createHousehold();
    state.templates = [template('weekend', { kind: 'weekend', interval: 1, weekdays: [], day: 0, anchor: '2026-10-24' })];
    for (const member of ['a', 'b'] as const) for (const date of ['2026-10-24', '2026-10-25']) {
      state.events.push({ id: `rest-${member}-${date}`, member, type: 'rest', date, start: '00:00', end: '23:59', title: '', private: false });
    }
    replan(state, now);
    expect(state.chores[0].planning).toBe('needs_attention');
    expect(state.chores[0].dueDate).toBe('2026-10-25');

    const locked = createHousehold();
    locked.templates = [template('weekend', { kind: 'weekend', interval: 1, weekdays: [], day: 0, anchor: '2026-10-24' })];
    const manual = chore('manual-weekend', { templateId: 'weekend', key: 'weekend:weekend:2026-10-24', date: '2026-10-24', dueDate: '2026-10-25', assignee: 'a', lock: 'all', time: '10:00' });
    locked.chores.push(manual);
    for (const date of ['2026-10-24', '2026-10-25']) locked.events.push({ id: `rest-${date}`, member: 'a', type: 'rest', date, start: '00:00', end: '23:59', title: '', private: false });
    replan(locked, now);
    expect(manual.planning).toBe('needs_attention');
    expect(manual.assignee).toBe('a');
    expect(manual.time).toBe('10:00');
  });

  it('keeps past scheduled dates unchanged even while the flex deadline remains', () => {
    const state = createHousehold();
    const flexible = chore('flex-rescue', { date: '2026-10-20', dueDate: '2026-10-24', assignee: 'a', time: '19:00', earliest: '18:30', latest: '21:00' });
    const overdue = chore('overdue', { date: '2026-10-20', dueDate: '2026-10-21', assignee: 'b', time: '20:00' });
    state.chores.push(flexible, overdue);
    replan(state, now);
    expect(flexible.date).toBe('2026-10-20');
    expect(flexible.planning).toBe('needs_attention');
    expect(flexible.status).toBe('planned');
    expect(overdue.status).toBe('planned');
    expect(overdue.planning).toBe('needs_attention');
  });

  it('uses actual chore effort and each completed shopping session in the 28-day fairness history', () => {
    const actual = createHousehold();
    actual.chores.push(chore('long-actual', { date: '2026-10-20', status: 'completed', completedBy: 'a', completedAt: '2026-10-20T12:00:00Z', actualMinutes: 600, effort: 20 }));
    const first = chore('fairness-task'); actual.chores.push(first); replan(actual, now);
    expect(first.assignee).toBe('b');

    const shopping = createHousehold();
    for (let i = 0; i < 4; i++) shopping.shopping.push(shoppingItem(`trip-${i}`, { shopper: 'a', status: 'purchased', purchasedBy: 'a', purchasedAt: '2026-10-20T12:00:00Z', sessionId: 'trip-once' }));
    const second = chore('shopping-fairness-task'); shopping.chores.push(second); replan(shopping, now);
    expect(second.assignee).toBe('b');

    const actualShopper = createHousehold();
    for (let i = 0; i < 4; i++) actualShopper.shopping.push(shoppingItem(`actual-trip-${i}`, { shopper: 'a', purchasedBy: 'b', status: 'purchased', purchasedAt: '2026-10-20T12:00:00Z', sessionId: 'actual-trip' }));
    const third = chore('actual-shopper-fairness-task'); actualShopper.chores.push(third); replan(actualShopper, now);
    expect(third.assignee).toBe('a');
  });
});

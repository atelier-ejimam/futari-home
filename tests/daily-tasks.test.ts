import { describe, expect, it } from 'vitest';
import { createHousehold, replan, todayJst } from '../src/shared/planner';
import type { Chore, Recurrence, Template } from '../src/shared/types';
import { executeAction } from '../src/server/actions';

function dailyTemplate(id: string, extra: Partial<Template> = {}): Template {
  const recurrence: Recurrence = { kind: 'daily', interval: 1, weekdays: [], day: 0, anchor: '2026-10-22' };
  return {
    id, title: id, icon: '🧹', category: '家事', minutes: 20, difficulty: 3, recurrence, active: true,
    fixed: null, preferred: null, skill: { a: 3, b: 3 }, unavailable: [], earliest: '06:00', latest: '23:00',
    flexDays: 3, reminder: 'none', note: '', priority: 'normal', ...extra,
  };
}

function plannedChore(id: string, date: string, extra: Partial<Chore> = {}): Chore {
  return {
    id, templateId: 'daily', key: `daily:${date}`, title: '毎日の家事', icon: '🧹', minutes: 20, difficulty: 3, effort: 20,
    date, dueDate: date, earliest: '06:00', latest: '23:00', time: null, assignee: 'a', lock: 'none',
    status: 'planned', planning: 'scheduled', reasons: [], completedBy: null, completedAt: null, actualMinutes: null,
    reminder: 'none', requestedTo: null, declinedBy: null, note: '', ...extra,
  };
}

describe('daily chore occurrence dates', () => {
  it('keeps each daily occurrence on its original day across midnight and repeated replans', () => {
    const state = createHousehold();
    state.templates = [dailyTemplate('daily')];
    replan(state, new Date('2026-10-22T14:59:00.000Z')); // 23:59 JST
    const prior = state.chores.find(c => c.key === 'daily:2026-10-22')!;
    expect(prior.date).toBe('2026-10-22');

    replan(state, new Date('2026-10-22T15:01:00.000Z')); // 00:01 JST next day
    replan(state, new Date('2026-10-22T15:01:00.000Z'));
    expect(prior.date).toBe('2026-10-22');
    expect(state.chores.filter(c => c.key === 'daily:2026-10-22')).toHaveLength(1);
    expect(state.chores.filter(c => c.key === 'daily:2026-10-23')).toHaveLength(1);
  });

  it('does not move a daily occurrence to tomorrow when today has no capacity', () => {
    const state = createHousehold();
    state.templates = [dailyTemplate('daily', { earliest: '21:00', latest: '21:30' })];
    state.events.push(
      { id: 'away-a', member: 'a', type: 'away', date: '2026-10-22', start: '00:00', end: '23:59', title: '', private: false },
      { id: 'away-b', member: 'b', type: 'away', date: '2026-10-22', start: '00:00', end: '23:59', title: '', private: false },
    );
    replan(state, new Date('2026-10-22T12:00:00.000Z'));
    const today = state.chores.find(c => c.key === 'daily:2026-10-22')!;
    expect(today.date).toBe('2026-10-22');
    expect(today.planning).toBe('needs_attention');
    expect(state.chores.filter(c => c.templateId === 'daily' && c.date === '2026-10-23')).toHaveLength(1);
  });

  it('defaults a late completion to the occurrence date while honoring an explicit date', () => {
    const now = new Date('2026-10-23T02:00:00.000Z'); // 11:00 JST
    const state = createHousehold();
    state.templates = [dailyTemplate('daily')];
    const prior = plannedChore('prior', '2026-10-22');
    const current = plannedChore('current', '2026-10-23');
    state.chores.push(prior, current);

    executeAction(state, 'complete', { id: prior.id, by: 'a', minutes: 20, note: '' }, 'a', now);
    expect(todayJst(new Date(prior.completedAt!))).toBe('2026-10-22');
    executeAction(state, 'complete', { id: current.id, by: 'a', at: '2026-10-23T02:00:00.000Z', minutes: 20, note: '' }, 'a', now);
    expect(current.completedAt).toBe('2026-10-23T02:00:00.000Z');
  });

  it('skips only that occurrence and keeps exactly one following daily occurrence', () => {
    const state = createHousehold();
    state.templates = [dailyTemplate('daily')];
    const today = plannedChore('today', '2026-10-22');
    state.chores.push(today);
    executeAction(state, 'chore', { id: today.id, mode: 'skip' }, 'a', new Date('2026-10-22T09:00:00.000Z'));
    const tomorrow = state.chores.filter(c => c.key === 'daily:2026-10-23');
    expect(today.status).toBe('skipped');
    expect(today.date).toBe('2026-10-22');
    expect(tomorrow).toHaveLength(1);
    replan(state, new Date('2026-10-22T15:01:00.000Z'));
    expect(state.chores.filter(c => c.key === 'daily:2026-10-22')).toHaveLength(1);
    expect(state.chores.filter(c => c.key === 'daily:2026-10-23')).toHaveLength(1);
  });

  it('allows explicitly snoozing one occurrence to a chosen date', () => {
    const state = createHousehold();
    state.templates = [dailyTemplate('daily')];
    const today = plannedChore('today', '2026-10-22', { dueDate: '2026-10-25' });
    state.chores.push(today);
    executeAction(state, 'chore', { id: today.id, mode: 'snooze', date: '2026-10-24' }, 'a', new Date('2026-10-22T09:00:00.000Z'));
    expect(today.date).toBe('2026-10-24');
    expect(today.dueDate).toBe('2026-10-25');
    expect(state.chores.filter(c => c.key === 'daily:2026-10-23')).toHaveLength(1);
  });
});

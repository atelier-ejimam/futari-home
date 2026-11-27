import { describe, expect, it } from 'vitest';
import type { D1Database } from '@cloudflare/workers-types';
import { subscribePush, syncNotifications } from '../src/server/push';
import type { Chore, Household, Member, Routine } from '../src/shared/types';

type StoredNotification = { key: string; status: string; sendAt: string; expireAt: string };

class FakeD1 {
  notifications = new Map<string, StoredNotification>();
  householdVersion = 1;
  reservationWrites = 0;
  queryCount = 0;

  prepare(sql: string) {
    this.queryCount++;
    let values: unknown[] = [];
    return {
      bind: (...bound: unknown[]) => { values = bound; return this.prepareBound(sql, () => values); },
    };
  }

  private prepareBound(sql: string, getValues: () => unknown[]) {
    return {
      all: async <T>() => {
        if (sql.includes('SELECT dedupe_key FROM notifications')) {
          return { results: [...this.notifications.values()].filter((item) => ['queued', 'retry', 'sending'].includes(item.status)).map((item) => ({ dedupe_key: item.key })) as T[] };
        }
        return { results: [] as T[] };
      },
      run: async () => {
        const values = getValues();
        if (sql.includes('INSERT INTO notifications')) {
          this.reservationWrites++;
          if (values.at(-1) !== this.householdVersion) return { meta: { changes: 0 } };
          const rows = JSON.parse(String(values[3])) as Array<{ dedupeKey: string; sendAt: string; expireAt: string }>;
          let changes = 0;
          for (const row of rows) {
            const existing = this.notifications.get(row.dedupeKey);
            if (!existing) {
              this.notifications.set(row.dedupeKey, { key: row.dedupeKey, status: 'queued', sendAt: row.sendAt, expireAt: row.expireAt });
              changes++;
            } else if (['queued', 'retry'].includes(existing.status)) {
              existing.status = 'queued';
              existing.sendAt = row.sendAt;
              existing.expireAt = row.expireAt;
            }
          }
          return { meta: { changes } };
        }
        if (sql.includes("UPDATE notifications SET status = 'expired'")) {
          if (values.at(-1) !== this.householdVersion) return { meta: { changes: 0 } };
          const keys = JSON.parse(String(values[2])) as string[];
          let changes = 0;
          for (const key of keys) {
            const item = this.notifications.get(key);
            if (item && ['queued', 'retry', 'sending'].includes(item.status)) { item.status = 'expired'; changes++; }
          }
          return { meta: { changes } };
        }
        return { meta: { changes: 0 } };
      },
    };
  }

}

function routines(): Routine[] {
  return Array.from({ length: 7 }, (_, index) => ({
    wake: '06:00', leave: '08:00', home: '18:30', bed: '23:00', capacity: 90, shopping: true, weekend: index >= 5,
  }));
}

function household(choreList: Chore[] = []): Household {
  const members: Member[] = [
    { id: 'a', name: 'A', color: '#123456', avatar: 'A', routines: routines(), notifications: true, onboarded: true },
    { id: 'b', name: 'B', color: '#654321', avatar: 'B', routines: routines(), notifications: true, onboarded: true },
  ];
  return {
    schema: 1, version: 1, planVersion: 0, generatedDate: '2026-10-22', members,
    settings: { effortRatio: 0.5, spendRatio: 0.5, linkedPayer: true, garden: false },
    templates: [], chores: choreList, shopping: [], products: [], checks: [], events: [], notices: [], activity: [], appliedKeys: [],
  };
}

function chore(id: string, extra: Partial<Chore> = {}): Chore {
  return {
    id, templateId: null, key: id, title: '家事', icon: '🧹', minutes: 10, difficulty: 3, effort: 10,
    date: '2026-10-23', dueDate: '2026-10-23', earliest: '18:00', latest: '23:00', time: null,
    assignee: 'a', lock: 'none', status: 'planned', planning: 'scheduled', reasons: [], completedBy: null,
    completedAt: null, actualMinutes: null, reminder: 'before_home', requestedTo: null, declinedBy: null, note: '', ...extra,
  };
}

function db() {
  return new FakeD1() as unknown as D1Database & FakeD1;
}

describe('push reservation scheduling', () => {
  it('uses the ISO weekday routine and that date’s overtime-adjusted home time', async () => {
    const state = household([chore('weekday')]);
    state.members[0].routines[4].home = '20:00'; // Friday, ISO index 4
    state.events.push({ id: 'ot', member: 'a', type: 'overtime', date: '2026-10-23', start: '18:00', end: '22:00', title: '', private: false });
    const database = db();
    await syncNotifications({ DB: database }, state, new Date('2026-10-22T00:00:00Z'));
    const row = [...database.notifications.values()][0];
    expect(row.sendAt).toBe('2026-10-23T12:30:00.000Z'); // 21:30 JST
  });

  it('moves notifications into the next wake time for both overnight and same-day sleep windows', async () => {
    const overnight = household([chore('overnight', { reminder: 'after_home', dueDate: '2026-10-24' })]);
    overnight.members[0].routines[4].home = '23:00';
    overnight.members[0].routines[4].bed = '23:00';
    overnight.members[0].routines[4].wake = '06:00';
    const first = db();
    await syncNotifications({ DB: first }, overnight, new Date('2026-10-22T00:00:00Z'));
    expect([...first.notifications.values()][0].sendAt).toBe('2026-10-23T21:00:00.000Z'); // Saturday 06:00 JST

    const daytimeSleep = household([chore('daytime', { reminder: 'after_home', dueDate: '2026-10-24' })]);
    daytimeSleep.members[0].routines[4].home = '02:30';
    daytimeSleep.members[0].routines[4].bed = '02:00';
    daytimeSleep.members[0].routines[4].wake = '08:00';
    const second = db();
    await syncNotifications({ DB: second }, daytimeSleep, new Date('2026-10-22T00:00:00Z'));
    expect([...second.notifications.values()][0].sendAt).toBe('2026-10-22T23:00:00.000Z'); // Friday 08:00 JST
  });

  it('uses the previous day for night-before and carries a 02:00 bedtime into the next date', async () => {
    const state = household([chore('night', { reminder: 'night_before' })]);
    state.members[0].routines[3].bed = '02:00'; // Thursday's bedtime occurs Friday morning
    state.members[0].routines[3].wake = '08:00';
    state.members[0].routines[4].bed = '03:00'; // Friday routine is different; night-before must use Thursday
    state.members[0].routines[4].wake = '08:00';
    const database = db();
    await syncNotifications({ DB: database }, state, new Date('2026-10-22T00:00:00Z'));
    expect([...database.notifications.values()][0].sendAt).toBe('2026-10-22T16:30:00.000Z'); // Friday 01:30 JST
  });

  it('is idempotent and cancels a queued reminder when the task is completed or Push is disabled', async () => {
    const state = household([chore('once')]);
    const database = db();
    const now = new Date('2026-10-22T00:00:00Z');
    await syncNotifications({ DB: database }, state, now);
    await syncNotifications({ DB: database }, state, now);
    expect(database.notifications.size).toBe(1);
    state.chores[0].status = 'completed';
    await syncNotifications({ DB: database }, state, now);
    expect([...database.notifications.values()][0].status).toBe('expired');

    state.chores[0].status = 'planned';
    await syncNotifications({ DB: database }, state, now);
    expect(database.notifications.size).toBe(1); // the expired dedupe key cannot be revived
    const activeState = household([chore('off')]);
    const another = db();
    await syncNotifications({ DB: another }, activeState, now);
    activeState.members[0].notifications = false;
    await syncNotifications({ DB: another }, activeState, now);
    expect([...another.notifications.values()][0].status).toBe('expired');
  });

  it('caps reservations at the chore deadline and changes old assignee reservations safely', async () => {
    const state = household([chore('deadline')]);
    const database = db();
    const now = new Date('2026-10-22T00:00:00Z');
    await syncNotifications({ DB: database }, state, now);
    expect([...database.notifications.values()][0].expireAt).toBe('2026-10-23T14:59:00.000Z'); // 23:59 JST on due date
    state.chores[0].assignee = 'b';
    await syncNotifications({ DB: database }, state, now);
    const rows = [...database.notifications.values()];
    expect(rows.find((row) => row.key.endsWith(':a') )?.status).toBe('expired');
    expect(rows.find((row) => row.key.endsWith(':b') )?.status).toBe('queued');
  });

  it('writes many reservations in one SQL statement and ignores an older household snapshot', async () => {
    const many = household(Array.from({ length: 120 }, (_, index) => chore(`task-${index}`)));
    const database = db();
    await syncNotifications({ DB: database }, many, new Date('2026-10-22T00:00:00Z'));
    expect(database.notifications.size).toBe(120);
    expect(database.reservationWrites).toBe(1);
    expect(database.queryCount).toBe(2); // stale scan + single json_each upsert

    const stale = household([chore('stale-state')]);
    const raced = db();
    raced.householdVersion = 2;
    raced.notifications.set('plan:old', { key: 'plan:old', status: 'queued', sendAt: '2026-10-23T00:00:00Z', expireAt: '2026-10-24T00:00:00Z' });
    await syncNotifications({ DB: raced }, stale, new Date('2026-10-22T00:00:00Z'));
    expect(raced.notifications.get('plan:old')?.status).toBe('queued');
    expect(raced.notifications.has('plan:chore_due:stale-state:a')).toBe(false);
  });

  it('reserves only reminders inside the rolling 72-hour window', async () => {
    const state = household([
      chore('near', { date: '2026-10-24', dueDate: '2026-10-24' }),
      chore('far', { date: '2026-10-27', dueDate: '2026-10-27' }),
    ]);
    const database = db();
    await syncNotifications({ DB: database }, state, new Date('2026-10-22T00:00:00Z'));
    expect([...database.notifications.keys()]).toEqual(['plan:chore_due:near:a']);
  });

  it('rejects private and unknown Push endpoints before writing them', async () => {
    const database = db();
    const subscription = { endpoint: 'https://127.0.0.1/push', keys: { p256dh: 'A'.repeat(87), auth: 'A'.repeat(22) } };
    await expect(subscribePush({ DB: database }, 'a', subscription)).rejects.toThrow('invalid_subscription');
    await expect(subscribePush({ DB: database }, 'a', { ...subscription, endpoint: 'https://example.com/push' })).rejects.toThrow('invalid_subscription');
    expect(database.notifications.size).toBe(0);
  });
});

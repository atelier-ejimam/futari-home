import type {
  Chore, Household, MemberId, PlanChange, Product, Recurrence,
  ShoppingItem, Template,
} from './types';

const DAY = 86_400_000;
const JST_OFFSET = 9 * 60 * 60 * 1000;
const factors: Record<number, number> = { 1: 0.8, 2: 0.9, 3: 1, 4: 1.2, 5: 1.4 };
const members: MemberId[] = ['a', 'b'];
const jstClockFormatter = new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Tokyo', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });

function dateMs(value: string): number {
  const [y, m, d] = value.split('-').map(Number);
  return Date.UTC(y, m - 1, d);
}
function dateString(ms: number): string {
  const d = new Date(ms);
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}-${String(d.getUTCDate()).padStart(2, '0')}`;
}
function plusMonths(date: string, amount: number): string {
  const [y, m, d] = date.split('-').map(Number);
  const first = new Date(Date.UTC(y, m - 1 + amount, 1));
  const last = new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth() + 1, 0)).getUTCDate();
  return dateString(Date.UTC(first.getUTCFullYear(), first.getUTCMonth(), Math.min(d, last)));
}
function minutes(value: string): number | null {
  const match = /^(\d{1,2}):(\d{2})$/.exec(value);
  if (!match) return null;
  const h = Number(match[1]); const m = Number(match[2]);
  return h <= 23 && m <= 59 ? h * 60 + m : null;
}
function hhmm(value: number): string {
  const n = ((value % 1440) + 1440) % 1440;
  return `${String(Math.floor(n / 60)).padStart(2, '0')}:${String(n % 60).padStart(2, '0')}`;
}
function jstMinute(now: Date): number {
  const parts = jstClockFormatter.formatToParts(now);
  return Number(parts.find(p => p.type === 'hour')?.value ?? 0) * 60 + Number(parts.find(p => p.type === 'minute')?.value ?? 0);
}
function reasonList(...items: Array<string | null | undefined>): string[] {
  return [...new Set(items.filter((x): x is string => Boolean(x)))].slice(0, 2);
}

export function todayJst(now: Date = new Date()): string {
  return new Date(now.getTime() + JST_OFFSET).toISOString().slice(0, 10);
}

export function addDays(date: string, days: number): string {
  return dateString(dateMs(date) + Math.trunc(days) * DAY);
}

/** ISO weekday: Monday=1 ... Sunday=7. */
export function dayOfWeek(date: string): number {
  const day = new Date(dateMs(date)).getUTCDay();
  return day === 0 ? 7 : day;
}

export function effort(minutesEstimate: number, difficulty: number): number {
  const level = Math.max(1, Math.min(5, Math.round(difficulty)));
  return Math.round(minutesEstimate * (factors[level] ?? 1));
}

export function createHousehold(): Household {
  const routines = () => Array.from({ length: 7 }, (_, index) => {
    const weekend = index >= 5;
    return {
      wake: weekend ? '08:00' : '06:30', leave: weekend ? '00:00' : '08:30',
      home: weekend ? '00:00' : '18:30', bed: weekend ? '00:00' : '23:00',
      capacity: weekend ? 120 : 90, shopping: true, weekend,
    };
  });
  return {
    schema: 1, version: 1, planVersion: 0, generatedDate: '',
    members: [
      { id: 'a', name: '自分', color: '#6f9f83', avatar: '🌿', routines: routines(), notifications: false, onboarded: false },
      { id: 'b', name: 'パートナー', color: '#d58b79', avatar: '☀️', routines: routines(), notifications: false, onboarded: false },
    ],
    settings: { effortRatio: 0.5, spendRatio: 0.5, linkedPayer: true, garden: false },
    templates: [], chores: [], shopping: [], products: [], checks: [], events: [], notices: [], activity: [], appliedKeys: [],
  };
}

type Slot = { member: MemberId; date: string; time: string; capacity: number; score: number; reasons: string[] };

function recurrenceDates(template: Template, state: Household, start: string, end: string): string[] {
  const r = template.recurrence;
  if (r.kind === 'manual') return [];
  if (r.kind === 'after_completion_days' || r.kind === 'after_completion_months') {
    const completed = state.chores.filter(c => c.templateId === template.id && c.status === 'completed' && c.completedAt)
      .sort((a, b) => (b.completedAt ?? '').localeCompare(a.completedAt ?? ''))[0];
    const next = completed?.completedAt
      ? (r.kind === 'after_completion_days'
        ? addDays(todayJst(new Date(completed.completedAt)), Math.max(1, r.interval))
        : plusMonths(todayJst(new Date(completed.completedAt)), Math.max(1, r.interval)))
      : r.anchor;
    if (state.chores.some(c => c.templateId === template.id && c.status === 'planned' && c.key === `${template.id}:${next}`)) return [];
    return next >= start && next <= end ? [next] : [];
  }
  if (r.kind === 'once') return r.anchor >= start && r.anchor <= end ? [r.anchor] : [];
  if (r.kind === 'weekend') {
    const out: string[] = [];
    for (let ms = dateMs(start); ms <= dateMs(end); ms += DAY) {
      const date = dateString(ms); const dow = dayOfWeek(date);
      if (date >= r.anchor && (dow === 6 || (dow === 7 && (date === start || date === r.anchor)))) out.push(date);
    }
    return out;
  }
  const out: string[] = [];
  for (let ms = dateMs(start); ms <= dateMs(end); ms += DAY) {
    const date = dateString(ms); const dow = dayOfWeek(date);
    if (date < r.anchor) continue;
    if (r.kind === 'daily') out.push(date);
    else if (r.kind === 'weekly' && (r.weekdays.length === 0 || r.weekdays.includes(dow))) out.push(date);
    else if (r.kind === 'every_n_weeks' && (r.weekdays.length === 0 || r.weekdays.includes(dow))) {
      const weeks = Math.floor((ms - dateMs(r.anchor)) / (7 * DAY));
      if (weeks >= 0 && weeks % Math.max(1, r.interval) === 0) out.push(date);
    } else if (r.kind === 'monthly_day') {
      const [y, m] = date.split('-').map(Number);
      const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
      if (Number(date.slice(-2)) === Math.min(Math.max(1, r.day), last)) out.push(date);
    }
  }
  return out;
}

function timeOverlap(a: number, b: number, c: number, d: number): boolean { return a < d && c < b; }

type Availability = { routine: Household['members'][number]['routines'][number]; windows: Array<[number, number]>; blocked: boolean };
function eventsFor(state: Household, member: MemberId, date: string) {
  return state.events.filter(e => e.date === date && (!e.member || e.member === member));
}
function availability(state: Household, member: MemberId, date: string): Availability | null {
  const info = state.members.find(m => m.id === member);
  if (!info) return null;
  const events = eventsFor(state, member, date);
  const holiday = events.some(e => e.type === 'holiday');
  const index = dayOfWeek(date) - 1;
  const routine = (holiday ? info.routines.find(r => r.weekend) : null) ?? info.routines[index] ?? info.routines[holiday ? 5 : 0];
  if (!routine) return null;
  if (events.some(e => e.type === 'rest')) return { routine: { ...routine, capacity: 0 }, windows: [], blocked: true };
  const wake = minutes(routine.wake) ?? 0;
  let leave = minutes(routine.leave) ?? 0;
  let home = minutes(routine.home) ?? 0;
  let bed = minutes(routine.bed) ?? 1440;
  if (routine.leave === '00:00' && routine.home === '00:00') { leave = 1440; home = 0; }
  if (bed <= wake) bed += 1440;
  if (home < leave && !(routine.leave === '00:00' && routine.home === '00:00')) home += 1440;
  const fullAwake: [number, number] = [wake, bed];
  let windows: Array<[number, number]> = routine.weekend && routine.leave === '00:00' && routine.home === '00:00'
    ? [fullAwake] : [[wake, leave], [home, bed]];
  const overtime = events.filter(e => e.type === 'overtime' && e.member === member)
    .sort((a, b) => a.start.localeCompare(b.start)).at(-1);
  if (overtime) {
    let returnAt = minutes(overtime.end);
    const startAt = minutes(overtime.start);
    if (returnAt !== null && startAt !== null && returnAt <= startAt) returnAt += 1440;
    if (returnAt !== null) windows = windows.map(([a, b]): [number, number] => a >= home ? [Math.max(a, returnAt), b] : [a, b]).filter(([a, b]) => b > a);
  }
  for (const event of events) {
    if (event.type !== 'home') continue;
    const start = minutes(event.start); let end = minutes(event.end);
    if (start === null || end === null) continue;
    if (end <= start) end += 1440;
    windows.push([Math.max(start, fullAwake[0]), Math.min(end, fullAwake[1])]);
  }
  for (const event of events) {
    if (!['away', 'shared'].includes(event.type)) continue;
    const start = minutes(event.start) ?? 0; let end = minutes(event.end) ?? 1440;
    if (end <= start) end += 1440;
    windows = windows.flatMap(([a, b]): Array<[number, number]> => timeOverlap(a, b, start, end) ? [[a, Math.min(b, start)], [Math.max(a, end), b]] : [[a, b]]).filter(([a, b]) => b > a);
  }
  windows = windows.filter(([a, b]) => b > a).sort((a, b) => a[0] - b[0]);
  return { routine, windows, blocked: false };
}

function eligibleSlots(state: Household, chore: Chore, template: Template | undefined,
  used: Map<string, number>, reserved: Chore[], availabilityCache: Map<string, Availability | null>,
  today: string, horizon: string, nowFloor: number): Slot[] {
  // A missed day remains its own occurrence. Only an explicit date edit moves it.
  if (chore.date < today) return [];
  const earliestDate = chore.date;
  // The weekend rule explicitly offers two dates when initially planning.
  const lastDate = [template?.recurrence.kind === 'weekend' ? chore.dueDate : chore.date, chore.dueDate, horizon].sort()[0];
  if (lastDate < earliestDate) return [];
  const slots: Slot[] = [];
  const baseBurden = burdenTotals(state, today, chore.id);
  // Existing executable reservations are stable by design. Validate their hard
  // constraints once, then skip the much larger score search for alternatives.
  if (chore.assignee && chore.time && chore.date >= earliestDate && chore.date <= lastDate &&
    !template?.unavailable.includes(chore.assignee) && chore.declinedBy !== chore.assignee &&
    (!(template?.fixed && chore.lock === 'none') || template?.fixed === chore.assignee)) {
    const available = cachedAvailability(state, chore.assignee, chore.date, availabilityCache);
    const at = minutes(chore.time);
    if (available && !available.blocked && available.routine.capacity > 0 && at !== null) {
      const { routine, windows } = available;
      const lo = minutes(chore.earliest) ?? 0; let hi = minutes(chore.latest) ?? 1439;
      if (hi < lo) hi += 1440;
      const overlaps = reserved.some(other => other.id !== chore.id && ['planned', 'in_progress'].includes(other.status) && other.assignee === chore.assignee && other.date === chore.date && other.time &&
        timeOverlap(at, at + chore.minutes, minutes(other.time) ?? 0, (minutes(other.time) ?? 0) + other.minutes));
      if ((used.get(`${chore.assignee}:${chore.date}`) ?? 0) + chore.minutes <= routine.capacity &&
        windows.some(([ws, we]) => at >= ws && at + chore.minutes <= we) && at >= lo && at + chore.minutes <= hi + 1 && at + chore.minutes <= 1440 &&
        !(chore.date === today && at < nowFloor) && !overlaps) {
        const info = state.members.find(m => m.id === chore.assignee)!;
        const skill = template?.skill[chore.assignee] ?? 3;
        return [{ member: chore.assignee, date: chore.date, time: chore.time, capacity: routine.capacity, score: 0,
          reasons: skill >= 4 ? [`${info.name}さんは得意`] : [] }];
      }
    }
  }
  for (let date = earliestDate; date <= lastDate; date = addDays(date, 1)) {
    for (const member of members) {
      if (template?.unavailable.includes(member)) continue;
      if (chore.declinedBy === member) continue;
      if (template?.fixed && chore.lock === 'none' && template.fixed !== member) continue;
      if ((chore.lock !== 'none' || chore.requestedTo) && chore.assignee && chore.assignee !== member) continue;
      const info = state.members.find(m => m.id === member)!;
      const available = cachedAvailability(state, member, date, availabilityCache);
      if (!available || available.blocked || available.routine.capacity <= 0) continue;
      const { routine, windows } = available;
      const cap = routine.capacity;
      const dayKey = `${member}:${date}`; const consumed = used.get(dayKey) ?? 0;
      if (consumed + chore.minutes > cap) continue;
      let best: Slot | null = null;
      let found = false;
      for (const [ws, we] of windows) {
        for (let at = Math.ceil(ws / 15) * 15; at + chore.minutes <= we; at += 15) {
          if (date === today && at < nowFloor) continue;
          const lo = minutes(chore.earliest) ?? 0; let hi = minutes(chore.latest) ?? 1439;
          if (hi < lo) hi += 1440;
          if (at < lo || at + chore.minutes > hi + 1 || at + chore.minutes > 1440) continue;
          if (reserved.some(other => other.id !== chore.id && ['planned', 'in_progress'].includes(other.status) && other.assignee === member && other.date === date && other.time &&
            timeOverlap(at, at + chore.minutes, minutes(other.time) ?? 0, (minutes(other.time) ?? 0) + other.minutes))) continue;
          const skill = template?.skill[member] ?? 3;
          const reasons = [skill >= 4 ? `${info.name}さんは得意` : null].filter((x): x is string => x !== null);
          const utilization = (consumed + chore.minutes) / Math.max(1, cap);
          const preferred = template?.preferred === member ? -3 : 0;
          const same = chore.assignee === member;
          const sameDay = chore.date === date;
          let score = 4 * utilization + 2 * (5 - skill) + preferred + (same ? 0 : 7) + (sameDay ? 0 : 5) + Math.max(0, dateMs(date) - dateMs(chore.date)) / DAY * 1.5;
          // Recent burden balancing over actuals and the near-term plan.
          const burden = { ...baseBurden };
          const total = burden.a + burden.b + chore.effort;
          burden[member] += chore.effort;
          const share = total ? burden.a / total : 0.5;
          score += 100 * Math.abs(share - state.settings.effortRatio);
          if (date === today && at < nowFloor) score += 1e6;
          const slot = { member, date, time: hhmm(at), capacity: cap, score, reasons };
          best = slot;
          found = true;
          // Score is constant across times for this member and date. The first
          // valid time preserves the existing earliest-slot tie break.
          break;
        }
        if (found) break;
      }
      if (best) slots.push(best);
    }
  }
  return slots.sort((a, b) => a.score - b.score || a.member.localeCompare(b.member) || a.date.localeCompare(b.date) || a.time.localeCompare(b.time));
}

function cachedAvailability(state: Household, member: MemberId, date: string,
  cache: Map<string, Availability | null>): Availability | null {
  const key = `${member}:${date}`;
  if (!cache.has(key)) cache.set(key, availability(state, member, date));
  return cache.get(key) ?? null;
}

function burdenTotals(state: Household, through: string, excludedId: string): Record<MemberId, number> {
  const from = addDays(through, -28); const future = addDays(through, 14);
  const totals: Record<MemberId, number> = { a: 0, b: 0 };
  for (const c of state.chores) {
    if (c.id === excludedId) continue;
    if (c.status === 'completed' && c.completedAt) {
      const completedDate = todayJst(new Date(c.completedAt));
      if (completedDate >= from && completedDate <= through && c.completedBy) totals[c.completedBy] += c.actualMinutes === null ? c.effort : effort(c.actualMinutes, c.difficulty);
    } else if (c.assignee && c.status === 'planned' && c.date >= through && c.date <= future) totals[c.assignee] += c.effort;
    else if (c.assignee && c.status === 'in_progress' && c.date >= through && c.date <= future) totals[c.assignee] += effort(c.actualMinutes ?? c.minutes, c.difficulty);
  }
  const actualSessions = new Map<string, { member: MemberId; date: string; count: number }>();
  for (const item of state.shopping) {
    if (item.status !== 'purchased' || !item.purchasedAt) continue;
    const date = todayJst(new Date(item.purchasedAt));
    const member = item.purchasedBy ?? item.shopper;
    if (!member || date < from || date > through) continue;
    const key = `${member}:${item.sessionId ?? item.id}`;
    const entry = actualSessions.get(key) ?? { member, date, count: 0 };
    entry.count += 1; actualSessions.set(key, entry);
  }
  for (const session of actualSessions.values()) totals[session.member] += 8 + 3 * session.count;
  return totals;
}

function addOccurrence(template: Template, date: string): Chore {
  const weekend = template.recurrence.kind === 'weekend';
  const saturday = weekend && dayOfWeek(date) === 7 ? addDays(date, -1) : date;
  const id = weekend ? `ch_${template.id}_weekend_${saturday}` : `ch_${template.id}_${date}`;
  const key = weekend ? `${template.id}:weekend:${saturday}` : `${template.id}:${date}`;
  const dueDate = weekend ? (date === saturday ? addDays(date, 1) : date) : addDays(date, Math.max(0, template.flexDays));
  return {
    id, templateId: template.id, key, title: template.title, icon: template.icon,
    minutes: template.minutes, difficulty: template.difficulty, effort: effort(template.minutes, template.difficulty),
    date, dueDate, earliest: template.earliest || '00:00', latest: template.latest || '23:59', time: null,
    assignee: template.fixed ?? template.preferred, lock: 'none',
    status: 'planned', planning: 'scheduled', reasons: [], completedBy: null, completedAt: null, actualMinutes: null,
    reminder: template.reminder, requestedTo: null, declinedBy: null, note: template.note,
  };
}

function changeFor(before: Chore, after: Chore, reason: string): PlanChange {
  const label = (c: Chore) => c.planning === 'needs_attention' ? '調整が必要' : `${c.date} ${c.time ?? '時間未定'}・${c.assignee ?? '担当未定'}`;
  return { id: before.id, title: before.title, before: label(before), after: label(after), reason };
}

function scheduleShopping(state: Household, today: string, horizon: string, now: Date, changes: PlanChange[]) {
  for (const product of state.products) {
    const response = state.checks.filter(c => c.productId === product.id && (c.response === 'still_have' || c.response === 'skip'))
      .sort((a, b) => b.date.localeCompare(a.date))[0];
    if (response && response.date >= product.nextCheck) product.nextCheck = addDays(response.date, Math.max(1, product.cycle));
  }
  // Convert explicit "buy" responses into one idempotent item per check.
  for (const check of state.checks.filter(c => c.response === 'buy')) {
    if (state.shopping.some(s => s.checkId === check.id)) continue;
    const product = state.products.find(p => p.id === check.productId);
    if (!product) continue;
    state.shopping.push({
      id: `shop_${check.id}`, productId: product.id, checkId: check.id, title: product.title, quantity: '1',
      estimate: product.price, actual: null, shopper: null, payer: null, locked: false, payerLocked: false,
      date: check.date, dueDate: check.date, time: null, scope: 'shared', status: 'needed', planning: 'scheduled',
      purchasedAt: null, purchasedBy: null, sessionId: null, note: '',
    });
  }
  for (const product of state.products.filter(p => p.active && p.nextCheck <= today)) {
    const open = state.checks.some(c => c.productId === product.id && c.response === null);
    const waitingForPurchase = state.shopping.some(s => s.productId === product.id && s.status === 'needed');
    if (open || waitingForPurchase || product.nextCheck > today) continue;
    const date = product.nextCheck < today ? today : product.nextCheck;
    const id = `check_${product.id}_${date}`;
    if (!state.checks.some(c => c.id === id)) state.checks.push({ id, productId: product.id, date, response: null, respondedAt: null });
  }
  const pending = state.shopping.filter(s => s.status === 'needed');
  for (const item of pending) {
    const old = { ...item };
    const candidates = shoppingCandidates(state, item, today, horizon, now);
    const exact = item.shopper && item.time
      ? candidates.find(c => c.member === item.shopper && c.date === item.date && c.time === item.time)
      : undefined;
    const chosen = exact ?? candidates[0];
    if (chosen) {
      item.shopper = chosen.member; item.date = chosen.date; item.time = chosen.time; item.planning = 'scheduled';
    } else {
      if (!item.locked) item.shopper = null;
      item.planning = 'needs_attention';
    }
    if (item.scope === 'shared') {
      if (item.payerLocked && item.payer) { /* manual choice wins */ }
      else if (state.settings.linkedPayer && item.shopper) item.payer = item.shopper;
      else item.payer = choosePayer(state, item, today);
    }
    if (old.shopper !== item.shopper || old.date !== item.date || old.planning !== item.planning || old.payer !== item.payer) {
      changes.push({ id: item.id, title: item.title, before: `${old.date}・${old.shopper ?? '担当未定'}`, after: `${item.date}・${item.shopper ?? '調整が必要'}`, reason: item.planning === 'needs_attention' ? '買い物できる時間が見つかりません' : '買い物機会と支払いの偏りを考慮' });
    }
  }
}

function shoppingCandidates(state: Household, item: ShoppingItem, today: string, horizon: string, now: Date): Array<{member: MemberId; date:string; time:string;score:number}> {
  const candidates: Array<{member: MemberId; date:string; time:string;score:number}> = [];
  const lo = item.date < today ? today : item.date; const hi = [item.dueDate, horizon].sort()[0];
  for (let date = lo; date <= hi; date = addDays(date, 1)) {
    for (const member of members) {
      if (item.locked && item.shopper && item.shopper !== member) continue;
      const available = availability(state, member, date);
      if (!available || available.blocked || !available.routine.shopping || available.routine.capacity <= 0) continue;
      const { routine } = available;
      let returnAt = minutes(routine.home);
      const overtime = eventsFor(state, member, date).filter(e => e.type === 'overtime').sort((a, b) => a.start.localeCompare(b.start)).at(-1);
      if (overtime) {
        const end = minutes(overtime.end); const start = minutes(overtime.start);
        if (end !== null) returnAt = start !== null && end <= start ? end + 1440 : end;
      }
      const options: number[] = [];
      if (returnAt !== null && returnAt > 0) options.push(returnAt - 30, returnAt - 15);
      else options.push((minutes(routine.wake) ?? 8 * 60) + 60);
      for (const event of eventsFor(state, member, date).filter(e => e.type === 'home')) {
        const start = minutes(event.start); if (start !== null) options.push(start);
      }
      const wake = minutes(routine.wake) ?? 0;
      let bed = minutes(routine.bed) ?? 1440; if (bed <= wake) bed += 1440;
      const otherItems = state.shopping.filter(s => s.id !== item.id && s.status === 'needed' && s.shopper === member && s.date === date);
      const otherMinutes = otherItems.length ? 8 + 3 * otherItems.length : 0;
      const incremental = otherItems.length ? 3 : 11;
      let choreMinutes = 0;
      for (const chore of state.chores) {
        if (chore.date !== date) continue;
        if (chore.status === 'planned' && chore.assignee === member) choreMinutes += chore.minutes;
        else if (chore.status === 'in_progress' && chore.assignee === member) choreMinutes += chore.actualMinutes ?? chore.minutes;
        else if (chore.status === 'completed' && chore.completedBy && chore.completedAt && chore.completedBy === member && todayJst(new Date(chore.completedAt)) === date) choreMinutes += chore.actualMinutes ?? chore.minutes;
      }
      if (choreMinutes + otherMinutes + incremental > routine.capacity) continue;
      for (const rawStart of options.sort((a, b) => a - b)) {
        let at = rawStart;
        while (at < wake) at += 1440;
        const duration = incremental;
        if (at < wake || at + duration > bed || at + duration > 1440) continue;
        if (date === today && at < jstMinute(now)) continue;
        const blocked = eventsFor(state, member, date).some(e => {
          if (!['away', 'shared'].includes(e.type)) return false;
          const start = minutes(e.start) ?? 0; let end = minutes(e.end) ?? 1440; if (end <= start) end += 1440;
          return timeOverlap(at, at + duration, start, end);
        });
        if (blocked) continue;
        const workload = otherItems.length;
        candidates.push({ member, date, time: hhmm(at), score: workload * 2 + (item.shopper === member ? 0 : 4) + (date === item.date ? 0 : 5) });
        break;
      }
    }
  }
  return candidates.sort((a,b)=>a.score-b.score || a.date.localeCompare(b.date) || a.member.localeCompare(b.member));
}

function choosePayer(state: Household, item: ShoppingItem, today: string): MemberId | null {
  if (item.scope !== 'shared') return item.payer;
  if (item.estimate === null) {
    const count = (member: MemberId) => state.shopping.filter(s => s.id !== item.id && s.scope === 'shared' && s.payer === member && s.status === 'purchased' && s.purchasedAt && s.purchasedAt >= addDays(today, -60)).length;
    return count('a') === count('b') ? (item.payer ?? 'a') : count('a') < count('b') ? 'a' : 'b';
  }
  const sums: Record<MemberId, number> = { a: 0, b: 0 };
  for (const s of state.shopping) {
    if (s.id === item.id || s.scope !== 'shared') continue;
    if (s.status === 'purchased' && s.purchasedAt && s.purchasedAt >= addDays(today, -60) && s.payer && s.actual !== null) sums[s.payer] += s.actual;
    else if (s.status === 'needed' && s.payer && s.estimate !== null) sums[s.payer] += s.estimate;
  }
  const total = sums.a + sums.b + item.estimate;
  const score = (id: MemberId) => {
    const next = { ...sums, [id]: sums[id] + item.estimate! };
    return Math.abs((total ? next.a / total : 0.5) - state.settings.spendRatio);
  };
  return score('a') === score('b') ? (item.payer ?? 'a') : score('a') < score('b') ? 'a' : 'b';
}

export function replan(state: Household, now: Date): PlanChange[] {
  const today = todayJst(now); const horizon = addDays(today, 29);
  const nowFloor = Math.ceil(jstMinute(now) / 15) * 15; const changes: PlanChange[] = [];
  const original = new Map(state.chores.map(c => [c.id, { ...c, reasons: [...c.reasons] }]));
  const templates = new Map(state.templates.filter(t => t.active).map(t => [t.id, t]));
  // Completion edits/undo can shift the next cycle. Cancel only stale, untouched
  // generated instances; completed history remains immutable.
  for (const template of templates.values()) {
    const r = template.recurrence;
    if (r.kind !== 'after_completion_days' && r.kind !== 'after_completion_months') continue;
    const latest = state.chores.filter(c => c.templateId === template.id && c.status === 'completed' && c.completedAt)
      .sort((a, b) => (b.completedAt ?? '').localeCompare(a.completedAt ?? ''))[0];
    const expected = latest?.completedAt
      ? (r.kind === 'after_completion_days'
        ? addDays(todayJst(new Date(latest.completedAt)), Math.max(1, r.interval))
        : plusMonths(todayJst(new Date(latest.completedAt)), Math.max(1, r.interval)))
      : r.anchor;
    for (const old of state.chores) {
      if (old.templateId !== template.id || old.status !== 'planned' || !old.key.startsWith(`${template.id}:`)) continue;
      const occurrenceDate = old.key.slice(`${template.id}:`.length);
      if (occurrenceDate === expected) continue;
      old.status = 'canceled'; old.planning = 'needs_attention'; old.reasons = ['完了日の訂正に伴い次回予定を更新'];
      const before = original.get(old.id);
      if (before) changes.push(changeFor(before, old, '完了日の訂正に伴い次回予定を更新'));
    }
  }
  for (const template of templates.values()) {
    for (const date of recurrenceDates(template, state, today, horizon)) {
      const weekend = template.recurrence.kind === 'weekend';
      const saturday = weekend && dayOfWeek(date) === 7 ? addDays(date, -1) : date;
      const key = weekend ? `${template.id}:weekend:${saturday}` : `${template.id}:${date}`;
      if (state.chores.some(c => c.key === key || (c.templateId === template.id &&
        (weekend ? (dayOfWeek(c.date) === 7 ? addDays(c.date, -1) : c.date) === saturday : c.date === date)))) continue;
      state.chores.push(addOccurrence(template, date));
    }
  }
  const used = new Map<string, number>();
  const availabilityCache = new Map<string, Availability | null>();
  // Keep all protected, future assigned work in the occupancy ledger first.
  const movable: Chore[] = [];
  for (const chore of state.chores) {
    if (chore.status === 'planned' && chore.date < today && chore.planning !== 'needs_attention') {
      const before = { ...chore, reasons: [...chore.reasons] };
      chore.planning = 'needs_attention'; chore.reasons = ['この日の完了が未記録です'];
      changes.push(changeFor(before, chore, 'この日の完了が未記録です'));
    }
    if (chore.date < today || chore.status !== 'planned') {
      if (chore.status === 'in_progress' && chore.assignee) {
        const key = `${chore.assignee}:${chore.date}`;
        used.set(key, (used.get(key) ?? 0) + (chore.actualMinutes ?? chore.minutes));
      } else if (chore.status === 'completed' && chore.completedBy && chore.completedAt && todayJst(new Date(chore.completedAt)) === today) {
        const key = `${chore.completedBy}:${today}`;
        used.set(key, (used.get(key) ?? 0) + (chore.actualMinutes ?? chore.minutes));
      } else if (chore.status === 'planned' && chore.assignee && chore.date >= today) {
        const key = `${chore.assignee}:${chore.date}`;
        used.set(key, (used.get(key) ?? 0) + chore.minutes);
      }
      continue;
    }
    const template = chore.templateId ? templates.get(chore.templateId) : undefined;
    movable.push(chore);
  }
  const urgency = (c: Chore) => c.templateId ? ({ urgent: 2, normal: 1, low: 0 }[templates.get(c.templateId)?.priority ?? 'normal']) : 1;
  const width = (c: Chore) => (minutes(c.latest) ?? 1439) - (minutes(c.earliest) ?? 0);
  movable.sort((a, b) => Number(b.lock === 'all') - Number(a.lock === 'all') ||
    Number(b.lock === 'assignee') - Number(a.lock === 'assignee') || a.dueDate.localeCompare(b.dueDate) ||
    urgency(b) - urgency(a) || width(a) - width(b) || a.id.localeCompare(b.id));
  for (const chore of movable) {
    const before = original.get(chore.id) ?? { ...chore, assignee: null, time: null, planning: 'needs_attention' as const };
    const template = chore.templateId ? templates.get(chore.templateId) : undefined;
    const candidates = eligibleSlots(state, chore, template, used, state.chores, availabilityCache, today, horizon, nowFloor);
    // Keep a currently executable reservation stable; score alternatives only
    // when its exact member/date/time no longer satisfies the hard constraints.
    const exact = chore.assignee && chore.time
      ? candidates.find(c => c.member === chore.assignee && c.date === chore.date && c.time === chore.time)
      : undefined;
    const selected = chore.lock === 'all' ? exact : exact ?? candidates[0];
    if (!selected) {
      if (chore.lock === 'none') chore.assignee = null;
      if (chore.lock !== 'all') chore.time = null;
      chore.planning = 'needs_attention';
      chore.reasons = [chore.dueDate < today ? '期限を過ぎています' : '期限内に実行できる時間がありません'];
    } else {
      chore.assignee = selected.member; chore.date = selected.date; chore.time = selected.time; chore.planning = 'scheduled';
      chore.reasons = reasonList(selected.reasons[0], selected.member !== before.assignee ? '最近の負担を考慮' : null);
      const key = `${selected.member}:${selected.date}`;
      used.set(key, (used.get(key) ?? 0) + chore.minutes);
    }
    const changed = before.assignee !== chore.assignee || before.date !== chore.date || before.time !== chore.time || before.planning !== chore.planning;
    if (changed) changes.push(changeFor(before, chore, chore.planning === 'needs_attention' ? chore.reasons[0] : '生活時間・期限・負担の偏りを考慮'));
  }
  // A new occurrence without a prior record is a useful plan change too.
  for (const chore of state.chores) if (!original.has(chore.id) && chore.templateId && templates.has(chore.templateId) && !changes.some(c => c.id === chore.id)) {
    changes.push(changeFor({ ...chore, assignee: null, time: null, planning: 'needs_attention' }, chore, chore.planning === 'needs_attention' ? chore.reasons[0] : '定期予定を作成'));
  }
  scheduleShopping(state, today, horizon, now, changes);
  state.generatedDate = today;
  return changes;
}

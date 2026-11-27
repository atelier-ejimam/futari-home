import webpush from 'web-push';
import type { Chore, Household, Member, MemberId, Reminder, ShoppingItem } from '../shared/types';

const HOUSEHOLD = 'futari';
const LOCK_MINUTES = 5;
const MAX_ATTEMPTS = 3;
const DAY_MS = 24 * 60 * 60 * 1000;
const RESERVATION_HORIZON_MS = 72 * 60 * 60 * 1000;
const MAX_DELIVERIES_PER_CRON = 4;
const MAX_SUBSCRIPTIONS_PER_MEMBER = 5;

export interface PushEnv {
  DB: D1Database;
  VAPID_PUBLIC_KEY?: string;
  VAPID_PRIVATE_KEY?: string;
  VAPID_SUBJECT?: string;
}

interface PushPayload {
  title: string;
  body: string;
  url: string;
  tag: string;
}

interface Reservation {
  member: MemberId;
  kind: string;
  entityType: string | null;
  entityId: string | null;
  sendAt: Date;
  expireAt: Date;
  dedupeKey: string;
  payload: PushPayload;
}

interface NotificationRow {
  id: string;
  member_id: MemberId;
  kind: string;
  entity_id: string | null;
  send_at_utc: string;
  expire_at_utc: string;
  dedupe_key: string;
  status: 'queued' | 'sending' | 'sent' | 'retry' | 'invalid' | 'expired';
  attempts: number;
  lock_until_utc: string | null;
  next_attempt_at_utc: string | null;
  payload_json: string;
}

interface SubscriptionRow {
  id: string;
  endpoint: string;
  p256dh: string;
  auth: string;
}

function householdNow(now: Date): string {
  return now.toISOString();
}

function dateTimeJst(date: string, time: string): Date | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !/^\d{2}:\d{2}$/.test(time)) return null;
  const [year, month, day] = date.split('-').map(Number);
  const [hour, minute] = time.split(':').map(Number);
  if (hour > 23 || minute > 59) return null;
  return new Date(Date.UTC(year, month - 1, day, hour - 9, minute));
}

function localDate(date: Date): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Tokyo', year: 'numeric', month: '2-digit', day: '2-digit' }).format(date);
}

function addDays(date: string, amount: number): string {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + amount);
  return d.toISOString().slice(0, 10);
}

function minuteOfDay(value: string): number {
  return Number(value.slice(0, 2)) * 60 + Number(value.slice(3, 5));
}

function homeTime(state: Household, member: Member, date: string, fallback: string): Date {
  const overtime = state.events.filter((event) => event.type === 'overtime' && event.date === date && event.member === member.id)
    .sort((a, b) => a.start.localeCompare(b.start)).at(-1);
  const value = overtime?.end ?? fallback;
  const result = dateTimeJst(date, value);
  if (result && overtime && minuteOfDay(overtime.end) < minuteOfDay(overtime.start)) return new Date(result.getTime() + DAY_MS);
  return result ?? dateTimeJst(date, fallback) ?? new Date(`${date}T00:00:00.000Z`);
}

function routineFor(member: Member, date: string) {
  const weekday = new Date(`${date}T12:00:00Z`).getUTCDay();
  const isoIndex = (weekday + 6) % 7;
  if (member.routines[isoIndex]) return member.routines[isoIndex];
  const weekend = weekday === 0 || weekday === 6;
  return member.routines.find((routine) => routine.weekend === weekend) ?? member.routines[0];
}

function isQuietAt(date: Date, member: Member): Date | null {
  const today = localDate(date);
  const clock = new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Tokyo', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(date);
  const minuteNow = Number(clock.slice(0, 2)) * 60 + Number(clock.slice(3));
  const routine = routineFor(member, today);
  if (!routine?.wake || !routine?.bed) return null;
  const wake = Number(routine.wake.slice(0, 2)) * 60 + Number(routine.wake.slice(3));
  const bed = Number(routine.bed.slice(0, 2)) * 60 + Number(routine.bed.slice(3));
  const crossesMidnight = bed > wake;
  const quiet = crossesMidnight ? minuteNow >= bed || minuteNow < wake : minuteNow >= bed && minuteNow < wake;
  if (!quiet) return null;
  const wakeDate = crossesMidnight && minuteNow >= bed ? addDays(today, 1) : today;
  return dateTimeJst(wakeDate, routine.wake);
}

function respectQuietTime(date: Date, member: Member): Date {
  const quietEnd = isQuietAt(date, member);
  return quietEnd && quietEnd.getTime() > date.getTime() ? quietEnd : date;
}

function reminderTime(state: Household, chore: Chore, reminder: Reminder, member: Member): Date | null {
  const targetDate = chore.date;
  const routine = routineFor(member, targetDate);
  const estimated = chore.time ?? chore.latest ?? routine?.home ?? '20:00';
  const onDay = dateTimeJst(targetDate, estimated);
  if (!onDay) return null;
  switch (reminder) {
    case 'none': return null;
    case 'due': return new Date(onDay.getTime() - 15 * 60_000);
    case 'night_before': {
      const priorDay = addDays(targetDate, -1);
      const priorRoutine = routineFor(member, priorDay);
      const bedTime = priorRoutine?.bed ?? '21:00';
      let bedAt = dateTimeJst(priorDay, bedTime);
      if (bedAt && priorRoutine?.wake && minuteOfDay(bedTime) < minuteOfDay(priorRoutine.wake)) bedAt = new Date(bedAt.getTime() + DAY_MS);
      return bedAt ? new Date(bedAt.getTime() - 30 * 60_000) : null;
    }
    case 'before_home': return routine?.home ? new Date(homeTime(state, member, targetDate, routine.home).getTime() - 30 * 60_000) : null;
    case 'after_home': return routine?.home ? new Date(homeTime(state, member, targetDate, routine.home).getTime() + 30 * 60_000) : null;
    case 'before_bed': {
      if (!routine?.bed) return null;
      const bedAt = dateTimeJst(targetDate, routine.bed);
      if (!bedAt) return null;
      return new Date((minuteOfDay(routine.bed) < minuteOfDay(routine.wake) ? bedAt.getTime() + DAY_MS : bedAt.getTime()) - 30 * 60_000);
    }
    case 'after_wake': return routine?.wake ? new Date((dateTimeJst(targetDate, routine.wake)?.getTime() ?? onDay.getTime()) + 30 * 60_000) : null;
  }
}

function minimalPayload(kind: string, url: string, tag: string): PushPayload {
  const copy: Record<string, [string, string]> = {
    chore_due: ['家事の予定', '予定を確認しましょう。'],
    night_before: ['明日の準備', '明日の予定を確認しましょう。'],
    shopping_before_return: ['帰りに買い物', '買い物リストを確認しましょう。'],
    replenishment_check: ['補充の確認', '在庫の確認があります。'],
    assignment_change: ['予定の変更', '予定に変更があります。'],
    unresolved: ['予定の調整', '確認が必要な予定があります。'],
    handover_request: ['お願いがあります', '新しい依頼があります。'],
    test: ['通知のテスト', 'futariからの通知を確認できました。'],
  };
  const [title, body] = copy[kind] ?? ['futari', 'アプリを開いて確認してください。'];
  return { title, body, url, tag };
}

function queue(reservations: Reservation[], member: Member, kind: string, entityType: string | null, entityId: string | null, when: Date | null, key: string, url: string, deadline?: Date) {
  if (!when || !member.notifications) return;
  const scheduled = respectQuietTime(when, member);
  const expiry = new Date(Math.min(scheduled.getTime() + 18 * 60 * 60_000, deadline?.getTime() ?? Number.POSITIVE_INFINITY));
  if (expiry.getTime() <= scheduled.getTime()) return;
  reservations.push({
    member: member.id,
    kind,
    entityType,
    entityId,
    sendAt: scheduled,
    expireAt: expiry,
    dedupeKey: `plan:${key}`,
    payload: minimalPayload(kind, url, key),
  });
}

function localEnd(date: string): Date {
  return dateTimeJst(date, '23:59') ?? new Date(`${date}T14:59:00.000Z`);
}

function reservationsFor(state: Household, now: Date): Reservation[] {
  const reservations: Reservation[] = [];
  const today = localDate(now);
  const latest = addDays(today, 30);
  const byId = new Map(state.members.map((member) => [member.id, member]));

  for (const chore of state.chores) {
    if (chore.status === 'completed' || chore.status === 'skipped' || chore.status === 'canceled') continue;
    if (chore.date < today || chore.date > latest) continue;
    const recipients: MemberId[] = chore.assignee ? [chore.assignee] : chore.planning === 'needs_attention' ? ['a', 'b'] : [];
    const kind = chore.planning === 'needs_attention' ? 'unresolved' : chore.reminder === 'night_before' ? 'night_before' : 'chore_due';
    for (const memberId of recipients) {
      const member = byId.get(memberId);
      if (!member) continue;
      const when = kind === 'unresolved'
        ? dateTimeJst(chore.dueDate, chore.latest || '09:00')
        : reminderTime(state, chore, chore.reminder, member);
      const key = `${kind}:${chore.id}:${memberId}`;
      queue(reservations, member, kind, 'chore', chore.id, when, key, `/today?focus=${encodeURIComponent(chore.id)}`, localEnd(chore.dueDate));
    }
  }

  const shoppingGroups = new Map<string, ShoppingItem[]>();
  for (const item of state.shopping) {
    if (item.status !== 'needed' || !item.shopper || item.date < today || item.date > latest) continue;
    const key = `${item.date}:${item.shopper}`;
    shoppingGroups.set(key, [...(shoppingGroups.get(key) ?? []), item]);
  }
  for (const [groupKey, items] of shoppingGroups) {
    const [date, memberId] = groupKey.split(':') as [string, MemberId];
    const member = byId.get(memberId);
    const routine = member && routineFor(member, date);
    const home = routine?.home && member ? homeTime(state, member, date, routine.home) : null;
    if (member && routine?.shopping && home) {
      const key = `shopping_before_return:${date}:${memberId}`;
      const deadline = items.map((item) => item.dueDate).sort()[0];
      queue(reservations, member, 'shopping_before_return', 'shopping', null, new Date(home.getTime() - 30 * 60_000), key, '/shopping', deadline ? localEnd(deadline) : undefined);
    }
  }

  for (const product of state.products) {
    if (!product.active || product.nextCheck < today || product.nextCheck > latest) continue;
    const check = state.checks.find((item) => item.productId === product.id && item.date === product.nextCheck);
    if (check?.response) continue;
    const dayNumber = Math.floor(new Date(`${product.nextCheck}T00:00:00Z`).getTime() / DAY_MS);
    const productSalt = [...product.id].reduce((sum, character) => sum + character.charCodeAt(0), 0);
    const assigned = state.members[(dayNumber + productSalt) % Math.max(state.members.length, 1)]?.id ?? 'a';
    const recipient = byId.get(assigned);
    if (!recipient) continue;
    const routine = routineFor(recipient, product.nextCheck);
    const when = dateTimeJst(product.nextCheck, routine?.wake ?? '08:00');
    const key = `replenishment_check:${product.id}:${product.nextCheck}:${assigned}`;
    queue(reservations, recipient, 'replenishment_check', 'product', product.id, when, key, `/shopping?focus=${encodeURIComponent(product.id)}`, localEnd(product.nextCheck));
  }

  for (const notice of state.notices) {
    if (notice.read) continue;
    const member = byId.get(notice.member);
    const createdAt = new Date(notice.createdAt);
    if (!member || !Number.isFinite(createdAt.getTime())) continue;
    if (createdAt.getTime() < now.getTime() - 18 * 60 * 60_000 || createdAt.getTime() > now.getTime() + 5 * 60_000) continue;
    queue(reservations, member, 'assignment_change', 'notice', notice.id, new Date(createdAt.getTime() + 2 * 60_000), `assignment_change:${notice.id}:${notice.member}`, notice.url || '/today');
  }

  const horizon = now.getTime() + RESERVATION_HORIZON_MS;
  return reservations.filter((item) => item.sendAt.getTime() <= horizon && item.expireAt.getTime() > now.getTime());
}

function randomId(): string {
  return crypto.randomUUID();
}

export async function syncNotifications(env: PushEnv, state: Household, now: Date): Promise<void> {
  const reservations = reservationsFor(state, now);
  const plannedKeys = new Set(reservations.map((item) => item.dedupeKey));
  const queued = await env.DB.prepare(`SELECT dedupe_key FROM notifications
    WHERE household_id = ? AND status IN ('queued', 'retry', 'sending') AND dedupe_key LIKE 'plan:%'`).bind(HOUSEHOLD).all<{ dedupe_key: string }>();
  const staleKeys = (queued.results ?? []).map((row) => row.dedupe_key).filter((key) => !plannedKeys.has(key));
  if (staleKeys.length) {
    await env.DB.prepare(`UPDATE notifications SET status = 'expired', lock_until_utc = NULL,
        next_attempt_at_utc = NULL, updated_at_utc = ?
      WHERE household_id = ? AND status IN ('queued', 'retry', 'sending')
        AND dedupe_key IN (SELECT value FROM json_each(?))
        AND EXISTS (SELECT 1 FROM households WHERE id = ? AND version = ?)`)
      .bind(householdNow(now), HOUSEHOLD, JSON.stringify(staleKeys), HOUSEHOLD, state.version).run();
  }

  if (!reservations.length) return;
  const rows = reservations.map((item) => ({
    id: randomId(), memberId: item.member, kind: item.kind, entityType: item.entityType, entityId: item.entityId,
    sendAt: item.sendAt.toISOString(), expireAt: item.expireAt.toISOString(), dedupeKey: item.dedupeKey,
    payloadJson: JSON.stringify(item.payload),
  }));
  await env.DB.prepare(`INSERT INTO notifications
      (id, household_id, member_id, kind, entity_type, entity_id, send_at_utc, expire_at_utc,
       dedupe_key, status, attempts, payload_json, created_at_utc, updated_at_utc)
      SELECT json_extract(item_row.value, '$.id'), ?, json_extract(item_row.value, '$.memberId'),
        json_extract(item_row.value, '$.kind'), json_extract(item_row.value, '$.entityType'), json_extract(item_row.value, '$.entityId'),
        json_extract(item_row.value, '$.sendAt'), json_extract(item_row.value, '$.expireAt'), json_extract(item_row.value, '$.dedupeKey'),
        'queued', 0, json_extract(item_row.value, '$.payloadJson'), ?, ?
      FROM json_each(?) AS item_row
      WHERE EXISTS (SELECT 1 FROM households WHERE id = ? AND version = ?)
      ON CONFLICT(household_id, dedupe_key) DO UPDATE SET
        member_id = excluded.member_id,
        kind = excluded.kind,
        entity_type = excluded.entity_type,
        entity_id = excluded.entity_id,
        send_at_utc = excluded.send_at_utc,
        expire_at_utc = excluded.expire_at_utc,
        payload_json = excluded.payload_json,
        status = 'queued',
        attempts = 0,
        lock_until_utc = NULL,
        next_attempt_at_utc = NULL,
        last_error_code = NULL,
        updated_at_utc = excluded.updated_at_utc
      WHERE notifications.status IN ('queued', 'retry') AND (
        notifications.member_id != excluded.member_id OR notifications.kind != excluded.kind OR
        notifications.entity_type IS NOT excluded.entity_type OR notifications.entity_id IS NOT excluded.entity_id OR
        notifications.send_at_utc != excluded.send_at_utc OR notifications.expire_at_utc != excluded.expire_at_utc OR
        notifications.payload_json != excluded.payload_json)`)
      .bind(HOUSEHOLD, householdNow(now), householdNow(now), JSON.stringify(rows), HOUSEHOLD, state.version).run();
}

function retryDelay(attempt: number): number {
  return Math.min(5, 2 ** Math.max(0, attempt - 1)) * 60_000;
}

function statusCode(error: unknown): number | null {
  if (typeof error !== 'object' || error === null) return null;
  const maybeStatus = 'statusCode' in error ? error.statusCode : 'status' in error ? error.status : null;
  return typeof maybeStatus === 'number' ? maybeStatus : null;
}

async function claimNotification(env: PushEnv, row: NotificationRow, now: Date): Promise<boolean> {
  const until = new Date(now.getTime() + LOCK_MINUTES * 60_000).toISOString();
  const result = await env.DB.prepare(`UPDATE notifications SET status = 'sending', lock_until_utc = ?,
      attempts = attempts + 1, updated_at_utc = ?
    WHERE id = ? AND household_id = ? AND attempts < ?
      AND ((status IN ('queued', 'retry') AND send_at_utc <= ? AND (next_attempt_at_utc IS NULL OR next_attempt_at_utc <= ?))
        OR (status = 'sending' AND lock_until_utc <= ?))`)
    .bind(until, now.toISOString(), row.id, HOUSEHOLD, MAX_ATTEMPTS, now.toISOString(), now.toISOString(), now.toISOString()).run();
  return (result.meta?.changes ?? 0) === 1;
}

async function sendOne(env: PushEnv, row: NotificationRow, now: Date): Promise<void> {
  const current = await env.DB.prepare(`SELECT status FROM notifications WHERE id = ? AND household_id = ?`).bind(row.id, HOUSEHOLD).first<{ status: string }>();
  if (current?.status !== 'sending') return;
  const subscriptions = await env.DB.prepare(`SELECT id, endpoint, p256dh, auth FROM push_subscriptions
    WHERE household_id = ? AND member_id = ? AND enabled = 1 LIMIT ?`).bind(HOUSEHOLD, row.member_id, MAX_SUBSCRIPTIONS_PER_MEMBER).all<SubscriptionRow>();
  const targets = subscriptions.results ?? [];
  if (!targets.length) {
    await env.DB.prepare(`UPDATE notifications SET status = 'expired', lock_until_utc = NULL, updated_at_utc = ? WHERE id = ? AND status = 'sending'`)
      .bind(now.toISOString(), row.id).run();
    return;
  }
  if (!env.VAPID_PUBLIC_KEY || !env.VAPID_PRIVATE_KEY || !env.VAPID_SUBJECT) {
    await env.DB.prepare(`UPDATE notifications SET status = 'retry', next_attempt_at_utc = ?, lock_until_utc = NULL, last_error_code = 'vapid_unconfigured', updated_at_utc = ? WHERE id = ? AND status = 'sending'`)
      .bind(new Date(now.getTime() + retryDelay(row.attempts + 1)).toISOString(), now.toISOString(), row.id).run();
    return;
  }
  const stillSending = await env.DB.prepare(`SELECT status FROM notifications WHERE id = ? AND household_id = ?`).bind(row.id, HOUSEHOLD).first<{ status: string }>();
  if (stillSending?.status !== 'sending') return;
  webpush.setVapidDetails(env.VAPID_SUBJECT, env.VAPID_PUBLIC_KEY, env.VAPID_PRIVATE_KEY);
  let sent = false;
  let transientFailure = false;
  for (const target of targets) {
    try {
      await webpush.sendNotification({ endpoint: target.endpoint, keys: { p256dh: target.p256dh, auth: target.auth } }, row.payload_json, { TTL: 3600 });
      sent = true;
    } catch (error) {
      const code = statusCode(error);
      if (code === 404 || code === 410) {
        await env.DB.prepare(`UPDATE push_subscriptions SET enabled = 0, updated_at_utc = ? WHERE id = ? AND household_id = ?`)
          .bind(now.toISOString(), target.id, HOUSEHOLD).run();
      } else {
        transientFailure = true;
      }
    }
  }
  if (sent) {
    await env.DB.prepare(`UPDATE notifications SET status = 'sent', lock_until_utc = NULL, next_attempt_at_utc = NULL,
      last_error_code = NULL, updated_at_utc = ? WHERE id = ? AND status = 'sending'`).bind(now.toISOString(), row.id).run();
  } else if (transientFailure && row.attempts + 1 < MAX_ATTEMPTS && new Date(row.expire_at_utc).getTime() > now.getTime()) {
    const next = new Date(now.getTime() + retryDelay(row.attempts + 1));
    await env.DB.prepare(`UPDATE notifications SET status = 'retry', next_attempt_at_utc = ?, lock_until_utc = NULL,
      last_error_code = 'delivery_failed', updated_at_utc = ? WHERE id = ? AND status = 'sending'`)
      .bind(next.toISOString(), now.toISOString(), row.id).run();
  } else {
    await env.DB.prepare(`UPDATE notifications SET status = 'invalid', lock_until_utc = NULL, next_attempt_at_utc = NULL,
      last_error_code = 'delivery_unavailable', updated_at_utc = ? WHERE id = ? AND status = 'sending'`)
      .bind(now.toISOString(), row.id).run();
  }
}

export async function deliverNotifications(env: PushEnv, now: Date): Promise<void> {
  const nowIso = now.toISOString();
  await env.DB.prepare(`UPDATE notifications SET status = 'expired', lock_until_utc = NULL, updated_at_utc = ?
    WHERE household_id = ? AND status IN ('queued', 'retry', 'sending')
      AND (expire_at_utc <= ? OR attempts >= ? AND (status != 'sending' OR lock_until_utc <= ?))`)
    .bind(nowIso, HOUSEHOLD, nowIso, MAX_ATTEMPTS, nowIso).run();
  const pending = await env.DB.prepare(`SELECT id, member_id, kind, entity_id, send_at_utc, expire_at_utc, dedupe_key,
      status, attempts, lock_until_utc, next_attempt_at_utc, payload_json
    FROM notifications WHERE household_id = ? AND expire_at_utc > ? AND attempts < ?
      AND ((status IN ('queued', 'retry') AND send_at_utc <= ? AND (next_attempt_at_utc IS NULL OR next_attempt_at_utc <= ?))
        OR (status = 'sending' AND lock_until_utc <= ?))
    ORDER BY send_at_utc LIMIT ?`).bind(HOUSEHOLD, nowIso, MAX_ATTEMPTS, nowIso, nowIso, nowIso, MAX_DELIVERIES_PER_CRON).all<NotificationRow>();
  for (const row of pending.results ?? []) {
    if (!await claimNotification(env, row, now)) continue;
    await sendOne(env, row, now);
  }
}

function decodeBase64Url(value: string): Uint8Array | null {
  if (!/^[A-Za-z0-9_-]+$/.test(value)) return null;
  try {
    const normalized = value.replace(/-/g, '+').replace(/_/g, '/');
    const binary = atob(normalized + '='.repeat((4 - normalized.length % 4) % 4));
    return Uint8Array.from(binary, (character) => character.charCodeAt(0));
  } catch {
    return null;
  }
}

function allowedEndpoint(value: unknown): { endpoint: string } | null {
  if (typeof value !== 'string' || value.length > 2048) return null;
  try {
    const parsed = new URL(value);
    const host = parsed.hostname.toLowerCase();
    const allowed = host === 'fcm.googleapis.com' || host === 'web.push.apple.com' || host.endsWith('.push.apple.com') ||
      host === 'updates.push.services.mozilla.com' || host.endsWith('.notify.windows.com');
    if (parsed.protocol !== 'https:' || parsed.username || parsed.password || parsed.port || parsed.hash || !allowed) return null;
    return { endpoint: parsed.href };
  } catch {
    return null;
  }
}

async function endpointId(endpoint: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(endpoint));
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('');
}

export async function subscribePush(env: PushEnv, member: MemberId, subscription: unknown): Promise<void> {
  if (member !== 'a' && member !== 'b') throw new Error('invalid_member');
  if (!subscription || typeof subscription !== 'object') throw new Error('invalid_subscription');
  const input = subscription as { endpoint?: unknown; keys?: { p256dh?: unknown; auth?: unknown } };
  const endpoint = allowedEndpoint(input.endpoint);
  const p256dh = typeof input.keys?.p256dh === 'string' ? input.keys.p256dh : '';
  const auth = typeof input.keys?.auth === 'string' ? input.keys.auth : '';
  const publicKey = decodeBase64Url(p256dh);
  const authSecret = decodeBase64Url(auth);
  if (!endpoint || publicKey?.length !== 65 || publicKey[0] !== 4 || authSecret?.length !== 16) throw new Error('invalid_subscription');
  const now = new Date().toISOString();
  const id = await endpointId(endpoint.endpoint);
  await env.DB.prepare(`INSERT INTO push_subscriptions (id, household_id, member_id, endpoint, p256dh, auth, enabled, created_at_utc, updated_at_utc)
      VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?)
      ON CONFLICT(household_id, endpoint) DO UPDATE SET member_id = excluded.member_id, p256dh = excluded.p256dh,
        auth = excluded.auth, enabled = 1, updated_at_utc = excluded.updated_at_utc`)
    .bind(id, HOUSEHOLD, member, endpoint.endpoint, p256dh, auth, now, now).run();
}

export async function removePush(env: PushEnv, member: MemberId, endpoint: string): Promise<void> {
  const parsed = allowedEndpoint(endpoint);
  if (!parsed) throw new Error('invalid_endpoint');
  await env.DB.prepare(`UPDATE push_subscriptions SET enabled = 0, updated_at_utc = ?
    WHERE household_id = ? AND member_id = ? AND endpoint = ?`).bind(new Date().toISOString(), HOUSEHOLD, member, parsed.endpoint).run();
}

export async function queueTestPush(env: PushEnv, member: MemberId, now: Date): Promise<void> {
  if (member !== 'a' && member !== 'b') throw new Error('invalid_member');
  const minute = now.toISOString().slice(0, 16);
  const key = `test:${member}:${minute}`;
  const payload = minimalPayload('test', '/settings', key);
  await env.DB.prepare(`INSERT INTO notifications
      (id, household_id, member_id, kind, send_at_utc, expire_at_utc, dedupe_key, status, attempts, payload_json, created_at_utc, updated_at_utc)
    VALUES (?, ?, ?, 'test', ?, ?, ?, 'queued', 0, ?, ?, ?)
    ON CONFLICT(household_id, dedupe_key) DO NOTHING`)
    .bind(randomId(), HOUSEHOLD, member, now.toISOString(), new Date(now.getTime() + 15 * 60_000).toISOString(), key,
      JSON.stringify(payload), now.toISOString(), now.toISOString()).run();
}

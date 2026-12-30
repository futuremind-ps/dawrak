import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import type { Server } from 'node:http';
import { openDb } from '../src/db.js';
import { createApp } from '../src/app.js';
import { seedDemo } from '../src/seed.js';
import { addDays, nowInZone, weekdayOf } from '../src/domain.js';

let server: Server;
let base: string;
let token: string;
let slug: string;
let serviceId: number;
let providerId: number;
let bookingDate: string;

async function call(method: string, path: string, body?: unknown, auth?: string) {
  const res = await fetch(`${base}${path}`, {
    method,
    headers: {
      'Content-Type': 'application/json',
      ...(auth ? { Authorization: `Bearer ${auth}` } : {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  let json: Record<string, unknown> = {};
  try { json = JSON.parse(text) as Record<string, unknown>; } catch { /* csv etc */ }
  return { status: res.status, json, text, headers: res.headers };
}

/** Next open weekday (not Saturday) at least tomorrow. */
function futureOpenDate(): string {
  const today = nowInZone('Asia/Hebron').date;
  for (let i = 1; i < 10; i++) {
    const d = addDays(today, i);
    if (weekdayOf(d) !== 6) return d;
  }
  return addDays(today, 2);
}

before(async () => {
  const db = openDb(':memory:');
  seedDemo(db);
  server = createApp(db).listen(0);
  const addr = server.address();
  base = `http://127.0.0.1:${typeof addr === 'object' && addr ? addr.port : 0}`;
  bookingDate = futureOpenDate();
});

after(() => server.close());

test('health endpoint', async () => {
  const r = await call('GET', '/api/health');
  assert.equal(r.status, 200);
  assert.equal(r.json.ok, true);
});

test('demo login works, wrong password rejected', async () => {
  const ok = await call('POST', '/api/auth/login', { email: 'demo@dawrak.app', password: 'demo1234' });
  assert.equal(ok.status, 200);
  assert.ok(ok.json.token);
  const bad = await call('POST', '/api/auth/login', { email: 'demo@dawrak.app', password: 'wrong-pass' });
  assert.equal(bad.status, 401);
});

test('register creates business with starter service/provider; duplicates rejected', async () => {
  slug = `clinic-${Date.now()}`;
  const r = await call('POST', '/api/auth/register', {
    name: 'سارة', email: `${slug}@example.com`, password: 'secret123',
    businessName: 'عيادة الاختبار', slug,
  });
  assert.equal(r.status, 201);
  token = String(r.json.token);
  const services = await call('GET', '/api/services', undefined, token);
  const providers = await call('GET', '/api/providers', undefined, token);
  serviceId = Number((services.json as unknown as { id: number }[])[0]?.id);
  providerId = Number((providers.json as unknown as { id: number }[])[0]?.id);
  assert.ok(serviceId && providerId);
  const dup = await call('POST', '/api/auth/register', {
    name: 'سارة', email: `${slug}@example.com`, password: 'secret123', businessName: 'أخرى', slug: `${slug}-2`,
  });
  assert.equal(dup.status, 409);
});

test('protected routes require auth', async () => {
  assert.equal((await call('GET', '/api/queue/today')).status, 401);
  assert.equal((await call('GET', '/api/queue/today', undefined, 'bad.token.here')).status, 401);
});

test('public page data and slots', async () => {
  const pub = await call('GET', `/api/public/${slug}`);
  assert.equal(pub.status, 200);
  assert.equal((pub.json.business as { slug: string }).slug, slug);
  const slots = await call('GET', `/api/public/${slug}/slots?serviceId=${serviceId}&date=${bookingDate}`);
  assert.equal(slots.status, 200);
  assert.ok((slots.json.slots as string[]).includes('10:00'));
  assert.equal((await call('GET', '/api/public/nope-nope')).status, 404);
});

let trackingCode: string;
let ticketId: number;

test('public booking happy path returns ticket code', async () => {
  const r = await call('POST', `/api/public/${slug}/book`, {
    serviceId, date: bookingDate, time: '10:00', customerName: 'أحمد', phone: '0599111222',
  });
  assert.equal(r.status, 201);
  assert.match(String(r.json.code), /^A-\d{3}$/);
  trackingCode = String(r.json.trackingCode);
  ticketId = Number(r.json.id);
  assert.equal(r.json.providerId, providerId);
});

test('double-booking same slot/provider is rejected', async () => {
  const r = await call('POST', `/api/public/${slug}/book`, {
    serviceId, providerId, date: bookingDate, time: '10:00', customerName: 'محمد', phone: '0599333444',
  });
  assert.equal(r.status, 409);
  const overlap = await call('POST', `/api/public/${slug}/book`, {
    serviceId, providerId, date: bookingDate, time: '10:15', customerName: 'محمد', phone: '0599333444',
  });
  assert.equal(overlap.status, 409);
});

test('tracking page data by code', async () => {
  const r = await call('GET', `/api/public/ticket/${trackingCode}`);
  assert.equal(r.status, 200);
  assert.equal(r.json.status, 'waiting');
  assert.equal(r.json.businessSlug, slug);
  assert.equal((await call('GET', '/api/public/ticket/ZZZZZZZZ')).status, 404);
});

test('cancel own booking frees the slot', async () => {
  const cancel = await call('POST', `/api/public/ticket/${trackingCode}/cancel`);
  assert.equal(cancel.status, 200);
  assert.equal(cancel.json.status, 'cancelled');
  const rebook = await call('POST', `/api/public/${slug}/book`, {
    serviceId, providerId, date: bookingDate, time: '10:00', customerName: 'محمد', phone: '0599333444',
  });
  assert.equal(rebook.status, 201);
});

test('walk-in ticket gets position and wait estimate', async () => {
  const r = await call('POST', '/api/queue/walkin', {
    serviceId, customerName: 'زائر اليوم', phone: '0599555666',
  }, token);
  assert.equal(r.status, 201);
  assert.equal(r.json.kind, 'walkin');
  assert.equal(r.json.position, 1);
  assert.equal(typeof r.json.estimatedWaitMinutes, 'number');
  ticketId = Number(r.json.id);
});

test('call-next flow: call → start → complete with timestamps', async () => {
  const called = await call('POST', '/api/queue/call-next', { providerId }, token);
  assert.equal(called.status, 200);
  assert.equal(called.json.id, ticketId);
  assert.equal(called.json.status, 'called');
  assert.ok(called.json.calledAt);
  const started = await call('POST', `/api/tickets/${ticketId}/action`, { action: 'start' }, token);
  assert.equal(started.json.status, 'in_service');
  assert.ok(started.json.startedAt);
  const done = await call('POST', `/api/tickets/${ticketId}/action`, { action: 'complete' }, token);
  assert.equal(done.json.status, 'done');
  assert.ok(done.json.finishedAt);
  const illegal = await call('POST', `/api/tickets/${ticketId}/action`, { action: 'call' }, token);
  assert.equal(illegal.status, 409);
});

test('no-show transition and empty call-next', async () => {
  const walkin = await call('POST', '/api/queue/walkin', { serviceId, customerName: 'غائب', phone: '0599777888' }, token);
  const id = Number(walkin.json.id);
  const r = await call('POST', `/api/tickets/${id}/action`, { action: 'no_show' }, token);
  assert.equal(r.json.status, 'no_show');
  const empty = await call('POST', '/api/queue/call-next', {}, token);
  assert.equal(empty.status, 404);
});

test('display board data for demo clinic', async () => {
  const r = await call('GET', '/api/public/shifa/display');
  assert.equal(r.status, 200);
  assert.equal((r.json.business as { name: string }).name, 'عيادة الشفاء');
  assert.ok(Array.isArray(r.json.nowServing));
  assert.ok((r.json.nextUp as unknown[]).length >= 3);
  const first = (r.json.nextUp as { priority: boolean }[])[0];
  assert.equal(first?.priority, true); // priority walk-in leads the queue
});

test('business isolation: other business cannot act on tickets', async () => {
  const other = await call('POST', '/api/auth/register', {
    name: 'آخر', email: `other-${Date.now()}@example.com`, password: 'secret123',
    businessName: 'منشأة أخرى', slug: `other-${Date.now()}`,
  });
  const otherToken = String(other.json.token);
  const queue = await call('GET', '/api/queue/today', undefined, otherToken);
  assert.equal((queue.json.waiting as unknown[]).length, 0);
  const action = await call('POST', `/api/tickets/${ticketId}/action`, { action: 'cancel' }, otherToken);
  assert.equal(action.status, 404);
  const customers = await call('GET', '/api/customers', undefined, otherToken);
  assert.equal((customers.json as unknown as unknown[]).length, 0);
});

test('customers derived from bookings with search', async () => {
  const r = await call('GET', '/api/customers?search=0599333444', undefined, token);
  const list = r.json as unknown as { phone: string; visits: number }[];
  assert.equal(list.length, 1);
  assert.equal(list[0]?.phone, '0599333444');
});

test('reports summary and CSV export with BOM', async () => {
  const demo = await call('POST', '/api/auth/login', { email: 'demo@dawrak.app', password: 'demo1234' });
  const demoToken = String(demo.json.token);
  const summary = await call('GET', '/api/reports/summary', undefined, demoToken);
  assert.equal(summary.status, 200);
  const kpis = summary.json.kpis as Record<string, number>;
  assert.ok((kpis.served ?? 0) >= 4);
  assert.ok((kpis.walkIns ?? 0) >= 3);
  assert.equal((summary.json.last14 as unknown[]).length, 14);
  const csv = await call('GET', '/api/reports/export.csv', undefined, demoToken);
  assert.equal(csv.status, 200);
  const raw = await fetch(`${base}/api/reports/export.csv`, { headers: { Authorization: `Bearer ${demoToken}` } });
  const bytes = new Uint8Array(await raw.arrayBuffer());
  assert.deepEqual([...bytes.slice(0, 3)], [0xef, 0xbb, 0xbf]); // UTF-8 BOM
  assert.ok(csv.text.includes('عيادة') || csv.text.includes('كشف عام'));
});

test('notifications logged and reminders endpoint', async () => {
  const list = await call('GET', '/api/notifications', undefined, token);
  const types = (list.json as unknown as { type: string }[]).map((n) => n.type);
  assert.ok(types.includes('booking_confirmed'));
  assert.ok(types.includes('called'));
  const due = await call('GET', '/api/notifications/reminders-due', undefined, token);
  assert.equal(due.status, 200);
  const run = await call('POST', '/api/notifications/reminders/run', {}, token);
  assert.equal(run.status, 200);
  assert.equal(typeof run.json.sent, 'number');
});

test('audit log records queue actions', async () => {
  const r = await call('GET', '/api/audit', undefined, token);
  const actions = (r.json as unknown as { action: string }[]).map((a) => a.action);
  assert.ok(actions.includes('walkin_ticket'));
  assert.ok(actions.includes('ticket_complete'));
});

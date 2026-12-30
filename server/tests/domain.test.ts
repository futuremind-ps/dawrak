import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_HOURS, computeSlots, generateTrackingCode, isValidSlug, orderQueue,
  predictWaits, rollingAverage, slugify, ticketDisplayCode, type QueueTicket,
} from '../src/domain.js';

// 2026-01-05 is a Monday.
const MONDAY = '2026-01-05';
const SATURDAY = '2026-01-10';

function slotReq(overrides: Record<string, unknown> = {}) {
  return {
    date: MONDAY, today: MONDAY, nowMinutes: 8 * 60, maxAdvanceDays: 30,
    workingHours: DEFAULT_HOURS, slotMinutes: 15, durationMinutes: 30,
    providerIds: [1], busy: [], ...overrides,
  } as Parameters<typeof computeSlots>[0];
}

test('slots: full day offered within working hours, last start fits duration', () => {
  const slots = computeSlots(slotReq());
  assert.equal(slots[0]?.time, '09:00');
  assert.equal(slots[slots.length - 1]?.time, '16:30'); // 17:00 close - 30m
});

test('slots: closed day yields none', () => {
  assert.equal(computeSlots(slotReq({ date: SATURDAY, today: MONDAY })).length, 0);
});

test('slots: past date and beyond advance window yield none', () => {
  assert.equal(computeSlots(slotReq({ date: '2026-01-04' })).length, 0);
  assert.equal(computeSlots(slotReq({ date: '2026-03-01' })).length, 0);
});

test('slots: today excludes past times', () => {
  const slots = computeSlots(slotReq({ nowMinutes: 10 * 60 + 7 }));
  assert.equal(slots[0]?.time, '10:15');
});

test('slots: busy interval blocks overlapping starts only', () => {
  const slots = computeSlots(slotReq({ busy: [{ providerId: 1, start: 600, end: 630 }] }));
  const times = slots.map((s) => s.time);
  assert.ok(!times.includes('09:45')); // 09:45-10:15 overlaps
  assert.ok(!times.includes('10:00'));
  assert.ok(!times.includes('10:15'));
  assert.ok(times.includes('09:30')); // ends exactly 10:00
  assert.ok(times.includes('10:30'));
});

test('slots: any-provider keeps slot while one provider is free', () => {
  const slots = computeSlots(slotReq({
    providerIds: [1, 2],
    busy: [{ providerId: 1, start: 600, end: 630 }],
  }));
  const ten = slots.find((s) => s.time === '10:00');
  assert.deepEqual(ten?.providerIds, [2]);
});

test('slots: exhausted daily capacity removes provider', () => {
  const slots = computeSlots(slotReq({ remainingCapacity: { 1: 0 } }));
  assert.equal(slots.length, 0);
});

test('slots: longer service reduces last start', () => {
  const slots = computeSlots(slotReq({ durationMinutes: 45 }));
  assert.equal(slots[slots.length - 1]?.time, '16:15');
});

const qt = (over: Partial<QueueTicket>): QueueTicket => ({
  id: 1, kind: 'walkin', status: 'waiting', priority: 0, seq: 1,
  scheduledMinutes: null, createdMinutes: 600, serviceId: 1, providerId: 1, ...over,
});

test('queue: priority tickets first', () => {
  const ordered = orderQueue([
    qt({ id: 1, seq: 1, createdMinutes: 540 }),
    qt({ id: 2, seq: 2, createdMinutes: 700, priority: 1 }),
  ]);
  assert.equal(ordered[0]?.id, 2);
});

test('queue: walk-in before a later appointment, appointment before later walk-in', () => {
  const ordered = orderQueue([
    qt({ id: 1, seq: 3, kind: 'appointment', scheduledMinutes: 630, createdMinutes: 400 }),
    qt({ id: 2, seq: 2, kind: 'walkin', createdMinutes: 605 }),
    qt({ id: 3, seq: 1, kind: 'appointment', scheduledMinutes: 600, createdMinutes: 300 }),
    qt({ id: 4, seq: 4, kind: 'walkin', createdMinutes: 640 }),
  ]);
  assert.deepEqual(ordered.map((t) => t.id), [3, 2, 1, 4]);
});

test('queue: ties break by sequence', () => {
  const ordered = orderQueue([qt({ id: 2, seq: 2 }), qt({ id: 1, seq: 1 })]);
  assert.deepEqual(ordered.map((t) => t.id), [1, 2]);
});

test('wait: first ticket waits only for in-service remainder', () => {
  const waits = predictWaits({
    waiting: [qt({ id: 1 }), qt({ id: 2, seq: 2 })],
    inService: [{ serviceId: 1, providerId: 1, elapsedMinutes: 10 }],
    expectedMinutes: () => 30, counters: 1,
  });
  assert.equal(waits.get(1), 20);
  assert.equal(waits.get(2), 50);
});

test('wait: parallel counters shorten estimates', () => {
  const waiting = [qt({ id: 1 }), qt({ id: 2, seq: 2 }), qt({ id: 3, seq: 3 })];
  const one = predictWaits({ waiting, inService: [], expectedMinutes: () => 30, counters: 1 });
  const two = predictWaits({ waiting, inService: [], expectedMinutes: () => 30, counters: 2 });
  assert.equal(one.get(3), 60);
  assert.equal(two.get(3), 30);
  assert.equal(two.get(1), 0);
});

test('wait: estimates are monotonic down the queue', () => {
  const waiting = Array.from({ length: 6 }, (_, i) => qt({ id: i + 1, seq: i + 1, serviceId: (i % 2) + 1 }));
  const waits = predictWaits({
    waiting, inService: [{ serviceId: 1, providerId: 1, elapsedMinutes: 5 }],
    expectedMinutes: (s) => (s === 1 ? 30 : 15), counters: 2,
  });
  const values = waiting.map((t) => waits.get(t.id) ?? 0);
  for (let i = 1; i < values.length; i++) assert.ok((values[i] ?? 0) >= (values[i - 1] ?? 0));
});

test('rolling average: fallback, window and outliers', () => {
  assert.equal(rollingAverage([], 30), 30);
  assert.equal(rollingAverage([20, 40], 30), 30);
  assert.equal(rollingAverage([10, 10, 9999], 30), 10);
});

test('codes: display code padding and tracking code alphabet/length', () => {
  assert.equal(ticketDisplayCode('A', 7), 'A-007');
  assert.equal(ticketDisplayCode('B', 123), 'B-123');
  const code = generateTrackingCode();
  assert.equal(code.length, 8);
  assert.match(code, /^[ABCDEFGHJKMNPQRSTUVWXYZ23456789]+$/);
  assert.notEqual(generateTrackingCode(), generateTrackingCode());
});

test('slug validation and slugify', () => {
  assert.ok(isValidSlug('shifa-clinic'));
  assert.ok(!isValidSlug('Shifa'));
  assert.ok(!isValidSlug('-bad'));
  assert.equal(slugify('My Clinic!'), 'my-clinic');
});

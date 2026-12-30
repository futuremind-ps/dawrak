import { randomBytes } from 'node:crypto';

/** Pure domain logic for Dawrak: slots, queue fairness, wait prediction, codes.
 *  Kept dependency-free so every rule is unit-testable. */

export interface DayHours { open: string; close: string; closed: boolean }
export type WorkingHours = Record<string, DayHours>; // keys "0".."6" (Sun..Sat)

export const DEFAULT_HOURS: WorkingHours = {
  '0': { open: '09:00', close: '17:00', closed: false },
  '1': { open: '09:00', close: '17:00', closed: false },
  '2': { open: '09:00', close: '17:00', closed: false },
  '3': { open: '09:00', close: '17:00', closed: false },
  '4': { open: '09:00', close: '17:00', closed: false },
  '5': { open: '09:00', close: '13:00', closed: false },
  '6': { open: '09:00', close: '17:00', closed: true },
};

export function toMinutes(hhmm: string): number {
  const [h, m] = hhmm.split(':').map(Number);
  return (h || 0) * 60 + (m || 0);
}
export function toHHMM(minutes: number): string {
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
}

/** Today's date (YYYY-MM-DD) and minutes-of-day in an IANA timezone. */
export function nowInZone(timezone: string, at = new Date()): { date: string; minutes: number; weekday: number } {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: timezone, year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', hourCycle: 'h23', weekday: 'short',
  }).formatToParts(at);
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? '';
  const weekdays: Record<string, number> = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };
  return {
    date: `${get('year')}-${get('month')}-${get('day')}`,
    minutes: Number(get('hour')) * 60 + Number(get('minute')),
    weekday: weekdays[get('weekday')] ?? 0,
  };
}

export function weekdayOf(date: string): number {
  return new Date(`${date}T12:00:00Z`).getUTCDay();
}

export function addDays(date: string, days: number): string {
  const d = new Date(`${date}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

export interface BusyInterval { providerId: number; start: number; end: number }

export interface SlotRequest {
  date: string;
  today: string;
  nowMinutes: number;
  maxAdvanceDays: number;
  workingHours: WorkingHours;
  slotMinutes: number;
  durationMinutes: number;
  /** Providers able to take this booking (already filtered by service/active). */
  providerIds: number[];
  /** Existing appointment intervals on that date for those providers. */
  busy: BusyInterval[];
  /** Remaining daily capacity per provider (Infinity when uncapped). */
  remainingCapacity?: Record<number, number>;
}

export interface Slot { time: string; providerIds: number[] }

/**
 * Compute bookable start times. A slot is offered when at least one eligible
 * provider is free for the whole [start, start+duration) interval and still
 * has daily capacity. Past dates, dates beyond the advance window, closed
 * days and (for today) past times yield no slots.
 */
export function computeSlots(req: SlotRequest): Slot[] {
  if (req.date < req.today) return [];
  if (req.date > addDays(req.today, req.maxAdvanceDays)) return [];
  const hours = req.workingHours[String(weekdayOf(req.date))];
  if (!hours || hours.closed) return [];
  const open = toMinutes(hours.open);
  const close = toMinutes(hours.close);
  const slots: Slot[] = [];
  for (let start = open; start + req.durationMinutes <= close; start += req.slotMinutes) {
    if (req.date === req.today && start <= req.nowMinutes) continue;
    const end = start + req.durationMinutes;
    const free = req.providerIds.filter((pid) => {
      const cap = req.remainingCapacity?.[pid];
      if (cap !== undefined && cap <= 0) return false;
      return !req.busy.some((b) => b.providerId === pid && start < b.end && b.start < end);
    });
    if (free.length > 0) slots.push({ time: toHHMM(start), providerIds: free });
  }
  return slots;
}

export type TicketStatus = 'waiting' | 'called' | 'in_service' | 'done' | 'no_show' | 'cancelled';
export type TicketKind = 'appointment' | 'walkin';

export interface QueueTicket {
  id: number;
  kind: TicketKind;
  status: TicketStatus;
  priority: number; // 1 = urgent / elderly
  seq: number;
  scheduledMinutes: number | null;
  createdMinutes: number;
  serviceId: number;
  providerId: number | null;
}

/**
 * Fair queue ordering. Priority tickets go first. Everyone else is ordered by
 * their "effective time": an appointment's scheduled time, or a walk-in's
 * arrival time. That interleaves the two streams honestly — a walk-in who
 * arrived at 10:05 is served before a 10:30 appointment, and a 10:00
 * appointment is never pushed behind walk-ins who arrived after 10:00.
 * Ties break by ticket sequence (arrival order).
 */
export function effectiveMinutes(t: QueueTicket): number {
  return t.kind === 'appointment' && t.scheduledMinutes !== null ? t.scheduledMinutes : t.createdMinutes;
}

export function orderQueue<T extends QueueTicket>(tickets: T[]): T[] {
  return [...tickets].sort((a, b) => {
    if (a.priority !== b.priority) return b.priority - a.priority;
    const diff = effectiveMinutes(a) - effectiveMinutes(b);
    if (diff !== 0) return diff;
    return a.seq - b.seq;
  });
}

/** Rolling average of actual service durations, with nominal fallback. */
export function rollingAverage(actualMinutes: number[], nominalMinutes: number, window = 20): number {
  const recent = actualMinutes.slice(-window).filter((m) => m > 0 && m < 480);
  if (recent.length === 0) return nominalMinutes;
  return recent.reduce((a, b) => a + b, 0) / recent.length;
}

export interface WaitInput {
  /** Waiting tickets in fair order. */
  waiting: QueueTicket[];
  /** Tickets currently being served, with elapsed minutes. */
  inService: { serviceId: number; providerId: number | null; elapsedMinutes: number }[];
  /** Expected duration lookup (rolling average or nominal). */
  expectedMinutes: (serviceId: number, providerId: number | null) => number;
  /** Number of parallel counters/providers serving this queue (>=1). */
  counters: number;
}

/**
 * Estimate wait minutes for every waiting ticket: the remaining time of
 * in-service tickets plus the expected durations of everyone ahead, spread
 * across parallel counters. Estimates are monotonic down the queue and the
 * first ticket waits only for a counter to free up.
 */
export function predictWaits(input: WaitInput): Map<number, number> {
  const counters = Math.max(1, input.counters);
  const remaining = input.inService.map((s) =>
    Math.max(2, input.expectedMinutes(s.serviceId, s.providerId) - s.elapsedMinutes),
  );
  // Simulate counters freeing up: each waiting ticket takes the earliest counter.
  const counterFreeAt: number[] = [];
  for (let i = 0; i < counters; i++) counterFreeAt.push(remaining[i] ?? 0);
  const waits = new Map<number, number>();
  for (const t of input.waiting) {
    counterFreeAt.sort((a, b) => a - b);
    const startAt = counterFreeAt[0] ?? 0;
    waits.set(t.id, Math.round(startAt));
    counterFreeAt[0] = startAt + input.expectedMinutes(t.serviceId, t.providerId);
  }
  return waits;
}

/** Display code printed on the ticket, e.g. prefix "A" + seq 7 -> "A-007". */
export function ticketDisplayCode(prefix: string, seq: number): string {
  return `${prefix}-${String(seq).padStart(3, '0')}`;
}

const CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789'; // no look-alikes

/** Unguessable tracking code for the public /ticket/:code page. */
export function generateTrackingCode(length = 8): string {
  const bytes = randomBytes(length);
  let out = '';
  for (let i = 0; i < length; i++) out += CODE_ALPHABET[(bytes[i] ?? 0) % CODE_ALPHABET.length];
  return out;
}

export function isValidSlug(slug: string): boolean {
  return /^[a-z0-9][a-z0-9-]{1,40}$/.test(slug);
}

export function slugify(input: string): string {
  const s = input.toLowerCase().trim().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
  return s.length >= 2 ? s.slice(0, 41) : `biz-${generateTrackingCode(5).toLowerCase()}`;
}

/** Allowed status transitions for the queue state machine. */
export const TRANSITIONS: Record<string, TicketStatus[]> = {
  call: ['waiting'],
  recall: ['called'],
  start: ['called', 'waiting'],
  complete: ['in_service', 'called'],
  no_show: ['waiting', 'called'],
  cancel: ['waiting', 'called'],
};

export const ACTION_RESULT: Record<string, TicketStatus> = {
  call: 'called',
  recall: 'called',
  start: 'in_service',
  complete: 'done',
  no_show: 'no_show',
  cancel: 'cancelled',
};

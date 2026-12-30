import express, { type NextFunction, type Request, type Response } from 'express';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import type { DB } from './db.js';
import { tx } from './db.js';
import { hashPassword, signToken, verifyPassword, verifyToken, type TokenPayload } from './auth.js';
import {
  ACTION_RESULT, DEFAULT_HOURS, TRANSITIONS, addDays, computeSlots, generateTrackingCode,
  isValidSlug, nowInZone, orderQueue, predictWaits, rollingAverage, slugify,
  ticketDisplayCode, toMinutes, type QueueTicket, type WorkingHours,
} from './domain.js';
import { notify } from './notifications.js';

type Row = Record<string, unknown>;
const rows = (v: unknown): Row[] => v as Row[];
const one = (v: unknown): Row | undefined => v as Row | undefined;
const num = (v: unknown): number => Number(v ?? 0);
const str = (v: unknown): string => String(v ?? '');

interface AuthedRequest extends Request { auth?: TokenPayload }

class HttpError extends Error {
  constructor(public status: number, message: string) { super(message); }
}

export function createApp(db: DB): express.Express {
  const app = express();
  app.use(express.json({ limit: '256kb' }));

  const audit = (businessId: number, userId: number | null, action: string, entity = '', entityId: number | null = null, detail = '') => {
    db.prepare('INSERT INTO audit_log (business_id,user_id,action,entity,entity_id,detail) VALUES (?,?,?,?,?,?)')
      .run(businessId, userId, action, entity, entityId, detail);
  };

  const getBusiness = (id: number): Row => {
    const b = one(db.prepare('SELECT * FROM businesses WHERE id=?').get(id));
    if (!b) throw new HttpError(404, 'المنشأة غير موجودة');
    return b;
  };
  const businessBySlug = (slug: string): Row => {
    const b = one(db.prepare('SELECT * FROM businesses WHERE slug=?').get(slug));
    if (!b) throw new HttpError(404, 'المنشأة غير موجودة');
    return b;
  };
  const publicBusiness = (b: Row) => ({
    id: num(b.id), name: str(b.name), slug: str(b.slug), timezone: str(b.timezone),
    slotMinutes: num(b.slot_minutes), maxAdvanceDays: num(b.max_advance_days),
    queuePrefix: str(b.queue_prefix),
    workingHours: JSON.parse(str(b.working_hours)) as WorkingHours,
  });
  const serviceOut = (s: Row) => ({
    id: num(s.id), nameAr: str(s.name_ar), nameEn: str(s.name_en),
    durationMinutes: num(s.duration_minutes), color: str(s.color), active: num(s.active) === 1,
  });
  const providerOut = (p: Row) => ({
    id: num(p.id), name: str(p.name), title: str(p.title),
    dailyCapacity: p.daily_capacity === null ? null : num(p.daily_capacity),
    active: num(p.active) === 1,
    serviceIds: rows(db.prepare('SELECT service_id FROM provider_services WHERE provider_id=?').all(num(p.id)))
      .map((r) => num(r.service_id)),
  });

  function ticketOut(t: Row, extra: Record<string, unknown> = {}): Row {
    const service = one(db.prepare('SELECT name_ar,color,duration_minutes FROM services WHERE id=?').get(num(t.service_id)));
    const provider = t.provider_id
      ? one(db.prepare('SELECT name,title FROM providers WHERE id=?').get(num(t.provider_id)))
      : undefined;
    return {
      id: num(t.id), code: str(t.code), trackingCode: str(t.tracking_code), kind: str(t.kind),
      serviceId: num(t.service_id), serviceName: str(service?.name_ar), serviceColor: str(service?.color),
      providerId: t.provider_id === null ? null : num(t.provider_id),
      providerName: provider ? str(provider.name) : null,
      customerName: str(t.customer_name), phone: str(t.phone), date: str(t.date),
      scheduledTime: t.scheduled_time === null ? null : str(t.scheduled_time),
      seq: num(t.seq), status: str(t.status), priority: num(t.priority) === 1,
      notes: str(t.notes), calledCount: num(t.called_count),
      createdAt: str(t.created_at), calledAt: t.called_at ?? null,
      startedAt: t.started_at ?? null, finishedAt: t.finished_at ?? null,
      ...extra,
    };
  }

  const toQueueTicket = (t: Row, timezone: string): QueueTicket => ({
    id: num(t.id),
    kind: str(t.kind) as QueueTicket['kind'],
    status: str(t.status) as QueueTicket['status'],
    priority: num(t.priority),
    seq: num(t.seq),
    scheduledMinutes: t.scheduled_time ? toMinutes(str(t.scheduled_time)) : null,
    createdMinutes: nowInZone(timezone, new Date(`${str(t.created_at).replace(' ', 'T')}Z`)).minutes,
    serviceId: num(t.service_id),
    providerId: t.provider_id === null ? null : num(t.provider_id),
  });

  /** Expected duration per service/provider from actual completed tickets. */
  function expectedDuration(businessId: number): (serviceId: number, providerId: number | null) => number {
    const done = rows(db.prepare(
      `SELECT service_id, provider_id, (julianday(finished_at)-julianday(started_at))*1440 AS mins
       FROM tickets WHERE business_id=? AND status='done' AND started_at IS NOT NULL AND finished_at IS NOT NULL
       ORDER BY finished_at DESC LIMIT 200`,
    ).all(businessId));
    const services = new Map(rows(db.prepare('SELECT id,duration_minutes FROM services WHERE business_id=?').all(businessId))
      .map((s) => [num(s.id), num(s.duration_minutes)]));
    return (serviceId, providerId) => {
      const nominal = services.get(serviceId) ?? 30;
      const byProvider = done.filter((d) => num(d.service_id) === serviceId && providerId !== null && num(d.provider_id) === providerId)
        .map((d) => num(d.mins)).reverse();
      if (byProvider.length >= 3) return rollingAverage(byProvider, nominal);
      const byService = done.filter((d) => num(d.service_id) === serviceId).map((d) => num(d.mins)).reverse();
      return rollingAverage(byService, nominal);
    };
  }

  /** Ordered waiting queue + wait estimates for a business on a date. */
  function queueState(business: Row, date: string) {
    const businessId = num(business.id);
    const timezone = str(business.timezone);
    const now = nowInZone(timezone);
    const all = rows(db.prepare(
      'SELECT * FROM tickets WHERE business_id=? AND date=? ORDER BY seq',).all(businessId, date));
    const waitingRows = all.filter((t) => str(t.status) === 'waiting');
    const ordered = orderQueue(waitingRows.map((t) => toQueueTicket(t, timezone)));
    const byId = new Map(all.map((t) => [num(t.id), t]));
    const expected = expectedDuration(businessId);
    const activeProviders = num(one(db.prepare(
      'SELECT COUNT(*) AS c FROM providers WHERE business_id=? AND active=1').get(businessId))?.c) || 1;
    const inService = all.filter((t) => str(t.status) === 'in_service').map((t) => ({
      serviceId: num(t.service_id),
      providerId: t.provider_id === null ? null : num(t.provider_id),
      elapsedMinutes: t.started_at
        ? Math.max(0, (Date.now() - new Date(`${str(t.started_at).replace(' ', 'T')}Z`).getTime()) / 60000)
        : 0,
    }));
    const waits = predictWaits({ waiting: ordered, inService, expectedMinutes: expected, counters: activeProviders });
    const position = new Map(ordered.map((t, i) => [t.id, i + 1]));
    return { all, byId, ordered, waits, position, now };
  }

  function requireAuth(req: AuthedRequest, _res: Response, next: NextFunction): void {
    const header = req.headers.authorization ?? '';
    const payload = header.startsWith('Bearer ') ? verifyToken(header.slice(7)) : null;
    if (!payload) { next(new HttpError(401, 'يجب تسجيل الدخول')); return; }
    req.auth = payload;
    next();
  }

  const wrap = (fn: (req: AuthedRequest, res: Response) => void) =>
    (req: AuthedRequest, res: Response, next: NextFunction) => {
      try { fn(req, res); } catch (err) { next(err); }
    };

  // ---------- health & auth ----------
  app.get('/api/health', (_req, res) => res.json({ ok: true, service: 'dawrak', version: '0.1.0' }));

  app.post('/api/auth/register', wrap((req, res) => {
    const { name, email, password, businessName, slug } = req.body as Record<string, string>;
    if (!name || !email || !password || password.length < 6 || !businessName) {
      throw new HttpError(400, 'أكمل جميع الحقول وكلمة سر من 6 أحرف على الأقل');
    }
    const finalSlug = slug ? slug.toLowerCase() : slugify(businessName);
    if (!isValidSlug(finalSlug)) throw new HttpError(400, 'الرابط يجب أن يكون أحرفًا إنجليزية صغيرة وأرقامًا وشرطات');
    if (one(db.prepare('SELECT id FROM users WHERE email=?').get(email.toLowerCase()))) {
      throw new HttpError(409, 'البريد مسجل مسبقًا');
    }
    if (one(db.prepare('SELECT id FROM businesses WHERE slug=?').get(finalSlug))) {
      throw new HttpError(409, 'هذا الرابط مستخدم، اختر غيره');
    }
    const result = tx(db, () => {
      const biz = db.prepare(
        'INSERT INTO businesses (name,slug,working_hours) VALUES (?,?,?)',
      ).run(businessName, finalSlug, JSON.stringify(DEFAULT_HOURS));
      const businessId = Number(biz.lastInsertRowid);
      const user = db.prepare(
        'INSERT INTO users (business_id,name,email,password_hash) VALUES (?,?,?,?)',
      ).run(businessId, name, email.toLowerCase(), hashPassword(password));
      // Starter service + provider so the queue works immediately.
      const svc = db.prepare(
        'INSERT INTO services (business_id,name_ar,name_en,duration_minutes) VALUES (?,?,?,?)',
      ).run(businessId, 'خدمة عامة', 'General service', 30);
      const prov = db.prepare(
        'INSERT INTO providers (business_id,name,title) VALUES (?,?,?)',
      ).run(businessId, name, 'مقدّم خدمة');
      db.prepare('INSERT INTO provider_services (provider_id,service_id) VALUES (?,?)')
        .run(Number(prov.lastInsertRowid), Number(svc.lastInsertRowid));
      return { businessId, userId: Number(user.lastInsertRowid) };
    });
    audit(result.businessId, result.userId, 'register', 'business', result.businessId);
    res.status(201).json({
      token: signToken({ sub: result.userId, businessId: result.businessId, email: email.toLowerCase() }),
      user: { id: result.userId, name, email: email.toLowerCase() },
      business: publicBusiness(getBusiness(result.businessId)),
    });
  }));

  app.post('/api/auth/login', wrap((req, res) => {
    const { email, password } = req.body as Record<string, string>;
    const user = one(db.prepare('SELECT * FROM users WHERE email=?').get(String(email ?? '').toLowerCase()));
    if (!user || !verifyPassword(String(password ?? ''), str(user.password_hash))) {
      throw new HttpError(401, 'البريد أو كلمة السر غير صحيحة');
    }
    res.json({
      token: signToken({ sub: num(user.id), businessId: num(user.business_id), email: str(user.email) }),
      user: { id: num(user.id), name: str(user.name), email: str(user.email) },
      business: publicBusiness(getBusiness(num(user.business_id))),
    });
  }));

  app.get('/api/auth/me', requireAuth, wrap((req, res) => {
    const user = one(db.prepare('SELECT id,name,email,business_id FROM users WHERE id=?').get(req.auth!.sub));
    if (!user) throw new HttpError(401, 'الجلسة غير صالحة');
    res.json({
      user: { id: num(user.id), name: str(user.name), email: str(user.email) },
      business: publicBusiness(getBusiness(num(user.business_id))),
    });
  }));

  app.post('/api/auth/logout', requireAuth, (_req, res) => res.json({ ok: true }));

  // ---------- business settings ----------
  app.get('/api/business', requireAuth, wrap((req, res) => {
    res.json(publicBusiness(getBusiness(req.auth!.businessId)));
  }));

  app.put('/api/business', requireAuth, wrap((req, res) => {
    const b = req.body as Record<string, unknown>;
    const current = getBusiness(req.auth!.businessId);
    const slug = b.slug !== undefined ? String(b.slug).toLowerCase() : str(current.slug);
    if (!isValidSlug(slug)) throw new HttpError(400, 'رابط غير صالح');
    const clash = one(db.prepare('SELECT id FROM businesses WHERE slug=? AND id<>?').get(slug, req.auth!.businessId));
    if (clash) throw new HttpError(409, 'هذا الرابط مستخدم');
    db.prepare(
      `UPDATE businesses SET name=?, slug=?, timezone=?, slot_minutes=?, max_advance_days=?, queue_prefix=?, working_hours=? WHERE id=?`,
    ).run(
      String(b.name ?? current.name), slug,
      String(b.timezone ?? current.timezone),
      Math.min(120, Math.max(5, Number(b.slotMinutes ?? current.slot_minutes))),
      Math.min(365, Math.max(1, Number(b.maxAdvanceDays ?? current.max_advance_days))),
      String(b.queuePrefix ?? current.queue_prefix).slice(0, 3) || 'A',
      JSON.stringify(b.workingHours ?? JSON.parse(str(current.working_hours))),
      req.auth!.businessId,
    );
    audit(req.auth!.businessId, req.auth!.sub, 'update_business', 'business', req.auth!.businessId);
    res.json(publicBusiness(getBusiness(req.auth!.businessId)));
  }));

  // ---------- services & providers ----------
  app.get('/api/services', requireAuth, wrap((req, res) => {
    res.json(rows(db.prepare('SELECT * FROM services WHERE business_id=? ORDER BY id').all(req.auth!.businessId)).map(serviceOut));
  }));

  app.post('/api/services', requireAuth, wrap((req, res) => {
    const b = req.body as Record<string, unknown>;
    if (!b.nameAr) throw new HttpError(400, 'اسم الخدمة مطلوب');
    const r = db.prepare(
      'INSERT INTO services (business_id,name_ar,name_en,duration_minutes,color,active) VALUES (?,?,?,?,?,?)',
    ).run(req.auth!.businessId, String(b.nameAr), String(b.nameEn ?? ''),
      Math.min(480, Math.max(5, Number(b.durationMinutes ?? 30))),
      String(b.color ?? '#0d9488'), b.active === false ? 0 : 1);
    audit(req.auth!.businessId, req.auth!.sub, 'create_service', 'service', Number(r.lastInsertRowid));
    res.status(201).json(serviceOut(one(db.prepare('SELECT * FROM services WHERE id=?').get(Number(r.lastInsertRowid)))!));
  }));

  app.put('/api/services/:id', requireAuth, wrap((req, res) => {
    const b = req.body as Record<string, unknown>;
    const existing = one(db.prepare('SELECT * FROM services WHERE id=? AND business_id=?')
      .get(Number(req.params.id), req.auth!.businessId));
    if (!existing) throw new HttpError(404, 'الخدمة غير موجودة');
    db.prepare('UPDATE services SET name_ar=?,name_en=?,duration_minutes=?,color=?,active=? WHERE id=?').run(
      String(b.nameAr ?? existing.name_ar), String(b.nameEn ?? existing.name_en),
      Math.min(480, Math.max(5, Number(b.durationMinutes ?? existing.duration_minutes))),
      String(b.color ?? existing.color),
      b.active === undefined ? num(existing.active) : (b.active ? 1 : 0),
      Number(req.params.id),
    );
    res.json(serviceOut(one(db.prepare('SELECT * FROM services WHERE id=?').get(Number(req.params.id)))!));
  }));

  app.delete('/api/services/:id', requireAuth, wrap((req, res) => {
    const used = one(db.prepare('SELECT COUNT(*) AS c FROM tickets WHERE service_id=?').get(Number(req.params.id)));
    if (num(used?.c) > 0) {
      db.prepare('UPDATE services SET active=0 WHERE id=? AND business_id=?').run(Number(req.params.id), req.auth!.businessId);
    } else {
      db.prepare('DELETE FROM services WHERE id=? AND business_id=?').run(Number(req.params.id), req.auth!.businessId);
    }
    res.json({ ok: true });
  }));

  app.get('/api/providers', requireAuth, wrap((req, res) => {
    res.json(rows(db.prepare('SELECT * FROM providers WHERE business_id=? ORDER BY id').all(req.auth!.businessId)).map(providerOut));
  }));

  const setProviderServices = (providerId: number, serviceIds: unknown, businessId: number) => {
    db.prepare('DELETE FROM provider_services WHERE provider_id=?').run(providerId);
    if (Array.isArray(serviceIds)) {
      for (const sid of serviceIds) {
        const svc = one(db.prepare('SELECT id FROM services WHERE id=? AND business_id=?').get(Number(sid), businessId));
        if (svc) db.prepare('INSERT OR IGNORE INTO provider_services (provider_id,service_id) VALUES (?,?)').run(providerId, Number(sid));
      }
    }
  };

  app.post('/api/providers', requireAuth, wrap((req, res) => {
    const b = req.body as Record<string, unknown>;
    if (!b.name) throw new HttpError(400, 'اسم مقدّم الخدمة مطلوب');
    const id = tx(db, () => {
      const r = db.prepare('INSERT INTO providers (business_id,name,title,daily_capacity,active) VALUES (?,?,?,?,?)')
        .run(req.auth!.businessId, String(b.name), String(b.title ?? ''),
          b.dailyCapacity ? Number(b.dailyCapacity) : null, b.active === false ? 0 : 1);
      const pid = Number(r.lastInsertRowid);
      setProviderServices(pid, b.serviceIds, req.auth!.businessId);
      return pid;
    });
    audit(req.auth!.businessId, req.auth!.sub, 'create_provider', 'provider', id);
    res.status(201).json(providerOut(one(db.prepare('SELECT * FROM providers WHERE id=?').get(id))!));
  }));

  app.put('/api/providers/:id', requireAuth, wrap((req, res) => {
    const b = req.body as Record<string, unknown>;
    const existing = one(db.prepare('SELECT * FROM providers WHERE id=? AND business_id=?')
      .get(Number(req.params.id), req.auth!.businessId));
    if (!existing) throw new HttpError(404, 'مقدّم الخدمة غير موجود');
    tx(db, () => {
      db.prepare('UPDATE providers SET name=?,title=?,daily_capacity=?,active=? WHERE id=?').run(
        String(b.name ?? existing.name), String(b.title ?? existing.title),
        b.dailyCapacity === undefined ? (existing.daily_capacity as number | null) : (b.dailyCapacity ? Number(b.dailyCapacity) : null),
        b.active === undefined ? num(existing.active) : (b.active ? 1 : 0),
        Number(req.params.id),
      );
      if (b.serviceIds !== undefined) setProviderServices(Number(req.params.id), b.serviceIds, req.auth!.businessId);
    });
    res.json(providerOut(one(db.prepare('SELECT * FROM providers WHERE id=?').get(Number(req.params.id)))!));
  }));

  app.delete('/api/providers/:id', requireAuth, wrap((req, res) => {
    const used = one(db.prepare('SELECT COUNT(*) AS c FROM tickets WHERE provider_id=?').get(Number(req.params.id)));
    if (num(used?.c) > 0) {
      db.prepare('UPDATE providers SET active=0 WHERE id=? AND business_id=?').run(Number(req.params.id), req.auth!.businessId);
    } else {
      db.prepare('DELETE FROM providers WHERE id=? AND business_id=?').run(Number(req.params.id), req.auth!.businessId);
    }
    res.json({ ok: true });
  }));

  // ---------- booking core ----------
  function eligibleProviders(businessId: number, serviceId: number, providerId: number | null): Row[] {
    const all = rows(db.prepare(
      `SELECT p.* FROM providers p JOIN provider_services ps ON ps.provider_id=p.id
       WHERE p.business_id=? AND p.active=1 AND ps.service_id=? ORDER BY p.id`,
    ).all(businessId, serviceId));
    return providerId === null ? all : all.filter((p) => num(p.id) === providerId);
  }

  function slotsFor(business: Row, serviceId: number, providerId: number | null, date: string) {
    const service = one(db.prepare('SELECT * FROM services WHERE id=? AND business_id=? AND active=1')
      .get(serviceId, num(business.id)));
    if (!service) throw new HttpError(404, 'الخدمة غير موجودة');
    const providers = eligibleProviders(num(business.id), serviceId, providerId);
    const busyRows = rows(db.prepare(
      `SELECT t.provider_id, t.scheduled_time, s.duration_minutes FROM tickets t
       JOIN services s ON s.id=t.service_id
       WHERE t.business_id=? AND t.date=? AND t.kind='appointment'
         AND t.status IN ('waiting','called','in_service','done') AND t.provider_id IS NOT NULL`,
    ).all(num(business.id), date));
    const busy = busyRows.map((r) => ({
      providerId: num(r.provider_id),
      start: toMinutes(str(r.scheduled_time)),
      end: toMinutes(str(r.scheduled_time)) + num(r.duration_minutes),
    }));
    const remainingCapacity: Record<number, number> = {};
    for (const p of providers) {
      if (p.daily_capacity !== null) {
        const booked = num(one(db.prepare(
          `SELECT COUNT(*) AS c FROM tickets WHERE provider_id=? AND date=? AND status NOT IN ('cancelled','no_show')`,
        ).get(num(p.id), date))?.c);
        remainingCapacity[num(p.id)] = num(p.daily_capacity) - booked;
      }
    }
    const now = nowInZone(str(business.timezone));
    return {
      service,
      slots: computeSlots({
        date, today: now.date, nowMinutes: now.minutes,
        maxAdvanceDays: num(business.max_advance_days),
        workingHours: JSON.parse(str(business.working_hours)) as WorkingHours,
        slotMinutes: num(business.slot_minutes),
        durationMinutes: num(service.duration_minutes),
        providerIds: providers.map((p) => num(p.id)),
        busy, remainingCapacity,
      }),
    };
  }

  function nextSeq(businessId: number, date: string): number {
    const row = one(db.prepare('SELECT COALESCE(MAX(seq),0) AS m FROM tickets WHERE business_id=? AND date=?')
      .get(businessId, date));
    return num(row?.m) + 1;
  }

  function createTicket(input: {
    business: Row; kind: 'appointment' | 'walkin'; serviceId: number; providerId: number | null;
    customerName: string; phone: string; date: string; scheduledTime: string | null;
    priority: boolean; notes: string;
  }): Row {
    const seq = nextSeq(num(input.business.id), input.date);
    const r = db.prepare(
      `INSERT INTO tickets (business_id,code,tracking_code,kind,service_id,provider_id,customer_name,phone,date,scheduled_time,seq,priority,notes)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    ).run(num(input.business.id), ticketDisplayCode(str(input.business.queue_prefix), seq),
      generateTrackingCode(), input.kind, input.serviceId, input.providerId,
      input.customerName, input.phone, input.date, input.scheduledTime, seq,
      input.priority ? 1 : 0, input.notes);
    return one(db.prepare('SELECT * FROM tickets WHERE id=?').get(Number(r.lastInsertRowid)))!;
  }

  function bookAppointment(business: Row, body: Record<string, unknown>): Row {
    const serviceId = Number(body.serviceId);
    const providerId = body.providerId ? Number(body.providerId) : null;
    const date = String(body.date ?? '');
    const time = String(body.time ?? '');
    const customerName = String(body.customerName ?? '').trim();
    const phone = String(body.phone ?? '').trim();
    if (!serviceId || !/^\d{4}-\d{2}-\d{2}$/.test(date) || !/^\d{2}:\d{2}$/.test(time) || !customerName || !phone) {
      throw new HttpError(400, 'أكمل الخدمة والتاريخ والوقت والاسم ورقم الهاتف');
    }
    // Re-check availability inside the transaction: no double-booking.
    return tx(db, () => {
      const { slots } = slotsFor(business, serviceId, providerId, date);
      const slot = slots.find((s) => s.time === time);
      if (!slot) throw new HttpError(409, 'هذا الموعد لم يعد متاحًا، اختر وقتًا آخر');
      const assigned = providerId ?? slot.providerIds[0] ?? null;
      const ticket = createTicket({
        business, kind: 'appointment', serviceId, providerId: assigned,
        customerName, phone, date, scheduledTime: time,
        priority: body.priority === true, notes: String(body.notes ?? ''),
      });
      notify(db, {
        businessId: num(business.id), ticketId: num(ticket.id), type: 'booking_confirmed',
        recipient: phone,
        message: `تم تأكيد حجزك في ${str(business.name)} بتاريخ ${date} الساعة ${time}. رقم تذكرتك ${str(ticket.code)}`,
      });
      return ticket;
    });
  }

  // ---------- public endpoints ----------
  app.get('/api/public/:slug', wrap((req, res) => {
    const business = businessBySlug(String(req.params.slug));
    res.json({
      business: publicBusiness(business),
      services: rows(db.prepare('SELECT * FROM services WHERE business_id=? AND active=1 ORDER BY id')
        .all(num(business.id))).map(serviceOut),
      providers: rows(db.prepare('SELECT * FROM providers WHERE business_id=? AND active=1 ORDER BY id')
        .all(num(business.id))).map(providerOut),
    });
  }));

  app.get('/api/public/:slug/slots', wrap((req, res) => {
    const business = businessBySlug(String(req.params.slug));
    const { slots } = slotsFor(
      business, Number(req.query.serviceId),
      req.query.providerId ? Number(req.query.providerId) : null,
      String(req.query.date ?? ''),
    );
    res.json({ slots: slots.map((s) => s.time) });
  }));

  app.post('/api/public/:slug/book', wrap((req, res) => {
    const business = businessBySlug(String(req.params.slug));
    const ticket = bookAppointment(business, req.body as Record<string, unknown>);
    audit(num(business.id), null, 'public_booking', 'ticket', num(ticket.id), str(ticket.code));
    res.status(201).json(ticketOut(ticket));
  }));

  app.get('/api/public/:slug/display', wrap((req, res) => {
    const business = businessBySlug(String(req.params.slug));
    const now = nowInZone(str(business.timezone));
    const state = queueState(business, now.date);
    const serving = state.all
      .filter((t) => ['called', 'in_service'].includes(str(t.status)))
      .map((t) => ticketOut(t));
    const nextUp = state.ordered.slice(0, 8).map((t) => {
      const row = state.byId.get(t.id)!;
      return ticketOut(row, { position: state.position.get(t.id), estimatedWaitMinutes: state.waits.get(t.id) ?? 0 });
    });
    res.json({
      business: { name: str(business.name), slug: str(business.slug) },
      nowServing: serving, nextUp,
      waitingCount: state.ordered.length,
      serverTime: new Date().toISOString(),
    });
  }));

  app.get('/api/public/ticket/:code', wrap((req, res) => {
    const ticket = one(db.prepare('SELECT * FROM tickets WHERE tracking_code=?').get(String(req.params.code).toUpperCase()));
    if (!ticket) throw new HttpError(404, 'التذكرة غير موجودة');
    const business = getBusiness(num(ticket.business_id));
    const state = queueState(business, str(ticket.date));
    res.json(ticketOut(ticket, {
      businessName: str(business.name), businessSlug: str(business.slug),
      position: state.position.get(num(ticket.id)) ?? null,
      estimatedWaitMinutes: state.waits.get(num(ticket.id)) ?? null,
      waitingAhead: Math.max(0, (state.position.get(num(ticket.id)) ?? 1) - 1),
    }));
  }));

  app.post('/api/public/ticket/:code/cancel', wrap((req, res) => {
    const ticket = one(db.prepare('SELECT * FROM tickets WHERE tracking_code=?').get(String(req.params.code).toUpperCase()));
    if (!ticket) throw new HttpError(404, 'التذكرة غير موجودة');
    if (!['waiting', 'called'].includes(str(ticket.status))) {
      throw new HttpError(409, 'لا يمكن إلغاء هذه التذكرة الآن');
    }
    db.prepare("UPDATE tickets SET status='cancelled', finished_at=datetime('now') WHERE id=?").run(num(ticket.id));
    notify(db, {
      businessId: num(ticket.business_id), ticketId: num(ticket.id), type: 'cancelled',
      recipient: str(ticket.phone), message: `تم إلغاء تذكرتك ${str(ticket.code)}`,
    });
    audit(num(ticket.business_id), null, 'customer_cancel', 'ticket', num(ticket.id));
    res.json(ticketOut(one(db.prepare('SELECT * FROM tickets WHERE id=?').get(num(ticket.id)))!));
  }));

  // ---------- staff queue ----------
  app.get('/api/queue/today', requireAuth, wrap((req, res) => {
    const business = getBusiness(req.auth!.businessId);
    const now = nowInZone(str(business.timezone));
    const date = String(req.query.date ?? now.date);
    const state = queueState(business, date);
    const enrich = (t: Row) => ticketOut(t, {
      position: state.position.get(num(t.id)) ?? null,
      estimatedWaitMinutes: state.waits.get(num(t.id)) ?? null,
    });
    res.json({
      date,
      waiting: state.ordered.map((t) => enrich(state.byId.get(t.id)!)),
      called: state.all.filter((t) => str(t.status) === 'called').map(enrich),
      inService: state.all.filter((t) => str(t.status) === 'in_service').map(enrich),
      finished: state.all.filter((t) => ['done', 'no_show', 'cancelled'].includes(str(t.status))).map(enrich),
    });
  }));

  app.post('/api/queue/walkin', requireAuth, wrap((req, res) => {
    const business = getBusiness(req.auth!.businessId);
    const b = req.body as Record<string, unknown>;
    const serviceId = Number(b.serviceId);
    const service = one(db.prepare('SELECT * FROM services WHERE id=? AND business_id=? AND active=1')
      .get(serviceId, req.auth!.businessId));
    if (!service) throw new HttpError(404, 'الخدمة غير موجودة');
    const providerId = b.providerId ? Number(b.providerId) : null;
    if (providerId !== null && eligibleProviders(req.auth!.businessId, serviceId, providerId).length === 0) {
      throw new HttpError(400, 'مقدّم الخدمة لا يقدّم هذه الخدمة');
    }
    const now = nowInZone(str(business.timezone));
    const ticket = tx(db, () => createTicket({
      business, kind: 'walkin', serviceId, providerId,
      customerName: String(b.customerName ?? 'زائر').trim() || 'زائر',
      phone: String(b.phone ?? ''), date: now.date, scheduledTime: null,
      priority: b.priority === true, notes: String(b.notes ?? ''),
    }));
    audit(req.auth!.businessId, req.auth!.sub, 'walkin_ticket', 'ticket', num(ticket.id), str(ticket.code));
    const state = queueState(business, now.date);
    res.status(201).json(ticketOut(ticket, {
      position: state.position.get(num(ticket.id)) ?? null,
      estimatedWaitMinutes: state.waits.get(num(ticket.id)) ?? null,
    }));
  }));

  app.post('/api/appointments', requireAuth, wrap((req, res) => {
    const business = getBusiness(req.auth!.businessId);
    const ticket = bookAppointment(business, req.body as Record<string, unknown>);
    audit(req.auth!.businessId, req.auth!.sub, 'staff_booking', 'ticket', num(ticket.id));
    res.status(201).json(ticketOut(ticket));
  }));

  app.get('/api/appointments', requireAuth, wrap((req, res) => {
    const business = getBusiness(req.auth!.businessId);
    const now = nowInZone(str(business.timezone));
    const date = String(req.query.date ?? now.date);
    const list = rows(db.prepare(
      "SELECT * FROM tickets WHERE business_id=? AND date=? AND kind='appointment' ORDER BY scheduled_time, seq",
    ).all(req.auth!.businessId, date));
    res.json({ date, appointments: list.map((t) => ticketOut(t)) });
  }));

  function transition(ticket: Row, action: string, userId: number | null): Row {
    const allowed = TRANSITIONS[action];
    if (!allowed) throw new HttpError(400, 'إجراء غير معروف');
    if (!allowed.includes(str(ticket.status) as never)) {
      throw new HttpError(409, `لا يمكن تنفيذ «${action}» على تذكرة بحالة ${str(ticket.status)}`);
    }
    const result = ACTION_RESULT[action]!;
    const stamps: Record<string, string> = {
      called: "called_at=datetime('now'), called_count=called_count+1",
      in_service: "started_at=COALESCE(started_at, datetime('now'))",
      done: "finished_at=datetime('now')",
      no_show: "finished_at=datetime('now')",
      cancelled: "finished_at=datetime('now')",
    };
    db.prepare(`UPDATE tickets SET status=?, ${stamps[result]} WHERE id=?`).run(result, num(ticket.id));
    const updated = one(db.prepare('SELECT * FROM tickets WHERE id=?').get(num(ticket.id)))!;
    audit(num(ticket.business_id), userId, `ticket_${action}`, 'ticket', num(ticket.id), str(ticket.code));
    if (action === 'call' || action === 'recall') {
      notify(db, {
        businessId: num(ticket.business_id), ticketId: num(ticket.id), type: 'called',
        recipient: str(ticket.phone),
        message: `دورك الآن! التذكرة ${str(ticket.code)} — تفضّل إلى نقطة الخدمة`,
      });
    }
    if (action === 'complete') {
      notify(db, {
        businessId: num(ticket.business_id), ticketId: num(ticket.id), type: 'completed',
        recipient: str(ticket.phone), message: `تمت خدمتك، شكرًا لزيارتك. التذكرة ${str(ticket.code)}`,
      });
    }
    return updated;
  }

  app.post('/api/queue/call-next', requireAuth, wrap((req, res) => {
    const business = getBusiness(req.auth!.businessId);
    const providerId = (req.body as Record<string, unknown>)?.providerId
      ? Number((req.body as Record<string, unknown>).providerId) : null;
    const now = nowInZone(str(business.timezone));
    const state = queueState(business, now.date);
    const candidate = state.ordered.find((t) => providerId === null || t.providerId === null || t.providerId === providerId);
    if (!candidate) throw new HttpError(404, 'لا يوجد أحد بالانتظار');
    const ticket = tx(db, () => {
      if (providerId !== null && candidate.providerId === null) {
        db.prepare('UPDATE tickets SET provider_id=? WHERE id=?').run(providerId, candidate.id);
      }
      return transition(state.byId.get(candidate.id)!, 'call', req.auth!.sub);
    });
    res.json(ticketOut(ticket));
  }));

  app.post('/api/tickets/:id/action', requireAuth, wrap((req, res) => {
    const ticket = one(db.prepare('SELECT * FROM tickets WHERE id=? AND business_id=?')
      .get(Number(req.params.id), req.auth!.businessId));
    if (!ticket) throw new HttpError(404, 'التذكرة غير موجودة');
    const action = String((req.body as Record<string, unknown>).action ?? '');
    if (action === 'priority') {
      const value = (req.body as Record<string, unknown>).priority === true ? 1 : 0;
      db.prepare('UPDATE tickets SET priority=? WHERE id=?').run(value, num(ticket.id));
      audit(req.auth!.businessId, req.auth!.sub, 'ticket_priority', 'ticket', num(ticket.id), String(value));
      res.json(ticketOut(one(db.prepare('SELECT * FROM tickets WHERE id=?').get(num(ticket.id)))!));
      return;
    }
    const updated = tx(db, () => transition(ticket, action, req.auth!.sub));
    res.json(ticketOut(updated));
  }));

  // ---------- customers, notifications, reports, audit ----------
  app.get('/api/customers', requireAuth, wrap((req, res) => {
    const search = String(req.query.search ?? '').trim();
    const list = rows(db.prepare(
      `SELECT phone, MAX(customer_name) AS name, COUNT(*) AS visits,
              SUM(CASE WHEN status='done' THEN 1 ELSE 0 END) AS served,
              SUM(CASE WHEN status='no_show' THEN 1 ELSE 0 END) AS no_shows,
              MAX(date) AS last_visit
       FROM tickets WHERE business_id=? AND phone<>''
         AND (?='' OR customer_name LIKE '%'||?||'%' OR phone LIKE '%'||?||'%')
       GROUP BY phone ORDER BY last_visit DESC LIMIT 200`,
    ).all(req.auth!.businessId, search, search, search));
    res.json(list.map((c) => ({
      phone: str(c.phone), name: str(c.name), visits: num(c.visits),
      served: num(c.served), noShows: num(c.no_shows), lastVisit: str(c.last_visit),
    })));
  }));

  app.get('/api/customers/:phone', requireAuth, wrap((req, res) => {
    const history = rows(db.prepare(
      'SELECT * FROM tickets WHERE business_id=? AND phone=? ORDER BY date DESC, seq DESC LIMIT 100',
    ).all(req.auth!.businessId, String(req.params.phone)));
    res.json({ phone: String(req.params.phone), history: history.map((t) => ticketOut(t)) });
  }));

  app.get('/api/notifications', requireAuth, wrap((req, res) => {
    const list = rows(db.prepare(
      'SELECT * FROM notifications WHERE business_id=? ORDER BY id DESC LIMIT 100',
    ).all(req.auth!.businessId));
    res.json(list.map((n) => ({
      id: num(n.id), ticketId: n.ticket_id === null ? null : num(n.ticket_id),
      channel: str(n.channel), type: str(n.type), recipient: str(n.recipient),
      message: str(n.message), createdAt: str(n.created_at),
    })));
  }));

  function remindersDue(business: Row): Row[] {
    const now = nowInZone(str(business.timezone));
    const horizon = now.minutes + 60;
    return rows(db.prepare(
      `SELECT t.* FROM tickets t WHERE t.business_id=? AND t.date=? AND t.kind='appointment'
         AND t.status='waiting' AND t.scheduled_time IS NOT NULL
         AND NOT EXISTS (SELECT 1 FROM notifications n WHERE n.ticket_id=t.id AND n.type='reminder')
       ORDER BY t.scheduled_time`,
    ).all(num(business.id), now.date))
      .filter((t) => {
        const m = toMinutes(str(t.scheduled_time));
        return m >= now.minutes && m <= horizon;
      });
  }

  app.get('/api/notifications/reminders-due', requireAuth, wrap((req, res) => {
    const business = getBusiness(req.auth!.businessId);
    res.json({ due: remindersDue(business).map((t) => ticketOut(t)) });
  }));

  app.post('/api/notifications/reminders/run', requireAuth, wrap((req, res) => {
    const business = getBusiness(req.auth!.businessId);
    const due = remindersDue(business);
    tx(db, () => {
      for (const t of due) {
        notify(db, {
          businessId: num(business.id), ticketId: num(t.id), type: 'reminder',
          recipient: str(t.phone),
          message: `تذكير: موعدك اليوم الساعة ${str(t.scheduled_time)} في ${str(business.name)}. تذكرتك ${str(t.code)}`,
        });
      }
    });
    audit(req.auth!.businessId, req.auth!.sub, 'reminders_sent', 'notification', null, String(due.length));
    res.json({ sent: due.length });
  }));

  app.get('/api/reports/summary', requireAuth, wrap((req, res) => {
    const business = getBusiness(req.auth!.businessId);
    const now = nowInZone(str(business.timezone));
    const today = rows(db.prepare('SELECT * FROM tickets WHERE business_id=? AND date=?')
      .all(req.auth!.businessId, now.date));
    const count = (fn: (t: Row) => boolean) => today.filter(fn).length;
    const served = today.filter((t) => str(t.status) === 'done');
    const waits = served.filter((t) => t.started_at).map((t) => {
      const created = new Date(`${str(t.created_at).replace(' ', 'T')}Z`).getTime();
      const started = new Date(`${str(t.started_at).replace(' ', 'T')}Z`).getTime();
      const scheduled = t.scheduled_time
        ? new Date(`${str(t.date)}T${str(t.scheduled_time)}:00Z`).getTime() : created;
      return Math.max(0, (started - Math.max(created, Math.min(scheduled, started))) / 60000);
    });
    const durations = served.filter((t) => t.started_at && t.finished_at).map((t) =>
      (new Date(`${str(t.finished_at).replace(' ', 'T')}Z`).getTime()
        - new Date(`${str(t.started_at).replace(' ', 'T')}Z`).getTime()) / 60000);
    const avg = (xs: number[]) => (xs.length ? Math.round((xs.reduce((a, b) => a + b, 0) / xs.length) * 10) / 10 : 0);
    const peakHours = Array.from({ length: 24 }, (_, hour) => ({
      hour,
      count: today.filter((t) => {
        const m = t.scheduled_time
          ? toMinutes(str(t.scheduled_time))
          : nowInZone(str(business.timezone), new Date(`${str(t.created_at).replace(' ', 'T')}Z`)).minutes;
        return Math.floor(m / 60) === hour;
      }).length,
    })).filter((h) => h.count > 0);
    const perProvider = rows(db.prepare(
      `SELECT p.id, p.name,
              SUM(CASE WHEN t.status='done' THEN 1 ELSE 0 END) AS served,
              SUM(CASE WHEN t.status='no_show' THEN 1 ELSE 0 END) AS no_shows,
              COUNT(t.id) AS total
       FROM providers p LEFT JOIN tickets t ON t.provider_id=p.id AND t.date=?
       WHERE p.business_id=? GROUP BY p.id ORDER BY served DESC`,
    ).all(now.date, req.auth!.businessId)).map((p) => ({
      id: num(p.id), name: str(p.name), served: num(p.served), noShows: num(p.no_shows), total: num(p.total),
    }));
    const last14 = Array.from({ length: 14 }, (_, i) => {
      const date = addDays(now.date, i - 13);
      const row = one(db.prepare(
        `SELECT COUNT(*) AS total, SUM(CASE WHEN status='done' THEN 1 ELSE 0 END) AS served
         FROM tickets WHERE business_id=? AND date=? AND status<>'cancelled'`,
      ).get(req.auth!.businessId, date));
      return { date, total: num(row?.total), served: num(row?.served) };
    });
    const finishedCount = count((t) => ['done', 'no_show'].includes(str(t.status)));
    res.json({
      date: now.date,
      kpis: {
        booked: count((t) => str(t.kind) === 'appointment' && str(t.status) !== 'cancelled'),
        walkIns: count((t) => str(t.kind) === 'walkin' && str(t.status) !== 'cancelled'),
        served: served.length,
        waiting: count((t) => str(t.status) === 'waiting'),
        noShowRate: finishedCount ? Math.round((count((t) => str(t.status) === 'no_show') / finishedCount) * 1000) / 10 : 0,
        avgWaitMinutes: avg(waits),
        avgServiceMinutes: avg(durations),
      },
      peakHours, perProvider, last14,
    });
  }));

  app.get('/api/reports/export.csv', requireAuth, wrap((req, res) => {
    const list = rows(db.prepare(
      `SELECT t.*, s.name_ar AS service_name, p.name AS provider_name FROM tickets t
       JOIN services s ON s.id=t.service_id LEFT JOIN providers p ON p.id=t.provider_id
       WHERE t.business_id=? ORDER BY t.date DESC, t.seq DESC LIMIT 5000`,
    ).all(req.auth!.businessId));
    const esc = (v: unknown) => `"${String(v ?? '').replace(/"/g, '""')}"`;
    const header = 'التاريخ,الرمز,النوع,الخدمة,مقدّم الخدمة,العميل,الهاتف,الموعد,الحالة,أولوية';
    const lines = list.map((t) => [
      t.date, t.code, str(t.kind) === 'appointment' ? 'حجز' : 'زيارة مباشرة',
      t.service_name, t.provider_name ?? '', t.customer_name, t.phone,
      t.scheduled_time ?? '', t.status, num(t.priority) ? 'نعم' : 'لا',
    ].map(esc).join(','));
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', 'attachment; filename="dawrak-tickets.csv"');
    res.send(`﻿${header}\n${lines.join('\n')}`);
  }));

  app.get('/api/audit', requireAuth, wrap((req, res) => {
    const list = rows(db.prepare(
      'SELECT * FROM audit_log WHERE business_id=? ORDER BY id DESC LIMIT 100',
    ).all(req.auth!.businessId));
    res.json(list.map((a) => ({
      id: num(a.id), action: str(a.action), entity: str(a.entity),
      entityId: a.entity_id === null ? null : num(a.entity_id),
      detail: str(a.detail), createdAt: str(a.created_at),
    })));
  }));

  // ---------- static client ----------
  const clientDir = join(process.cwd(), 'dist-client');
  if (existsSync(clientDir)) {
    app.use(express.static(clientDir));
    app.get(/^\/(?!api\/).*/, (_req, res) => res.sendFile(join(clientDir, 'index.html')));
  }

  app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    if (err instanceof HttpError) { res.status(err.status).json({ error: err.message }); return; }
    console.error(err);
    res.status(500).json({ error: 'حدث خطأ غير متوقع' });
  });

  return app;
}

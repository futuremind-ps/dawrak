import type { DB } from './db.js';
import { tx } from './db.js';
import { hashPassword } from './auth.js';
import { DEFAULT_HOURS, generateTrackingCode, nowInZone, ticketDisplayCode, toHHMM } from './domain.js';
import { notify } from './notifications.js';

/** Idempotent demo seed: عيادة الشفاء (slug: shifa). Runs only when no
 *  business exists yet (or via `npm run seed` on an empty database). */
export function seedDemo(db: DB): boolean {
  const existing = db.prepare('SELECT COUNT(*) AS c FROM businesses').get() as { c: number };
  if (Number(existing.c) > 0) return false;

  tx(db, () => {
    const biz = db.prepare(
      `INSERT INTO businesses (name,slug,timezone,slot_minutes,max_advance_days,queue_prefix,working_hours)
       VALUES (?,?,?,?,?,?,?)`,
    ).run('عيادة الشفاء', 'shifa', 'Asia/Hebron', 15, 30, 'A', JSON.stringify(DEFAULT_HOURS));
    const businessId = Number(biz.lastInsertRowid);

    db.prepare('INSERT INTO users (business_id,name,email,password_hash) VALUES (?,?,?,?)')
      .run(businessId, 'مدير العيادة', 'demo@dawrak.app', hashPassword('demo1234'));

    const services: [string, string, number, string][] = [
      ['كشف عام', 'General consultation', 30, '#0d9488'],
      ['طب أسنان', 'Dentistry', 45, '#0284c7'],
      ['طب أطفال', 'Pediatrics', 20, '#d97706'],
      ['تحاليل مخبرية', 'Lab tests', 15, '#7c3aed'],
    ];
    const serviceIds = services.map(([ar, en, dur, color]) => Number(
      db.prepare('INSERT INTO services (business_id,name_ar,name_en,duration_minutes,color) VALUES (?,?,?,?,?)')
        .run(businessId, ar, en, dur, color).lastInsertRowid,
    ));

    const providers: [string, string, number[]][] = [
      ['د. سارة الحداد', 'طبيبة عامة', [0, 2]],
      ['د. عمر ناصر', 'طبيب أسنان', [1]],
      ['د. ليلى قاسم', 'طبيبة أطفال ومختبر', [2, 3]],
    ];
    const providerIds = providers.map(([name, title, svcIdx]) => {
      const pid = Number(db.prepare('INSERT INTO providers (business_id,name,title) VALUES (?,?,?)')
        .run(businessId, name, title).lastInsertRowid);
      for (const i of svcIdx) {
        db.prepare('INSERT INTO provider_services (provider_id,service_id) VALUES (?,?)').run(pid, serviceIds[i]);
      }
      return pid;
    });

    const now = nowInZone('Asia/Hebron');
    const today = now.date;
    const at = (minutesAgo: number) => new Date(Date.now() - minutesAgo * 60000)
      .toISOString().replace('T', ' ').slice(0, 19);
    let seq = 0;
    const insert = (t: {
      kind: 'appointment' | 'walkin'; service: number; provider: number; name: string; phone: string;
      scheduled: string | null; status: string; priority?: number;
      createdAgo: number; calledAgo?: number; startedAgo?: number; finishedAgo?: number;
    }) => {
      seq += 1;
      const r = db.prepare(
        `INSERT INTO tickets (business_id,code,tracking_code,kind,service_id,provider_id,customer_name,phone,
           date,scheduled_time,seq,status,priority,called_count,created_at,called_at,started_at,finished_at)
         VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      ).run(businessId, ticketDisplayCode('A', seq), generateTrackingCode(), t.kind,
        serviceIds[t.service], providerIds[t.provider], t.name, t.phone, today, t.scheduled,
        seq, t.status, t.priority ? 1 : 0, t.calledAgo !== undefined ? 1 : 0,
        at(t.createdAgo),
        t.calledAgo !== undefined ? at(t.calledAgo) : null,
        t.startedAgo !== undefined ? at(t.startedAgo) : null,
        t.finishedAgo !== undefined ? at(t.finishedAgo) : null);
      return Number(r.lastInsertRowid);
    };

    // Completed earlier today (feeds the wait-time predictor with real durations).
    insert({ kind: 'appointment', service: 0, provider: 0, name: 'أبو محمد', phone: '0599000111', scheduled: toHHMM(Math.max(540, now.minutes - 180)), status: 'done', createdAgo: 300, calledAgo: 175, startedAgo: 172, finishedAgo: 145 });
    insert({ kind: 'walkin', service: 3, provider: 2, name: 'ريم خليل', phone: '0599000222', scheduled: null, status: 'done', createdAgo: 150, calledAgo: 140, startedAgo: 138, finishedAgo: 124 });
    insert({ kind: 'appointment', service: 1, provider: 1, name: 'خالد سمير', phone: '0599000333', scheduled: toHHMM(Math.max(555, now.minutes - 120)), status: 'done', createdAgo: 400, calledAgo: 115, startedAgo: 112, finishedAgo: 70 });
    insert({ kind: 'appointment', service: 2, provider: 2, name: 'أم يوسف', phone: '0599000444', scheduled: toHHMM(Math.max(570, now.minutes - 90)), status: 'no_show', createdAgo: 500, calledAgo: 85, finishedAgo: 80 });
    insert({ kind: 'walkin', service: 0, provider: 0, name: 'حاجّة فاطمة', phone: '0599000555', scheduled: null, status: 'done', priority: 1, createdAgo: 95, calledAgo: 88, startedAgo: 86, finishedAgo: 58 });

    // Live now.
    insert({ kind: 'appointment', service: 0, provider: 0, name: 'سامر عودة', phone: '0599000666', scheduled: toHHMM(now.minutes - 10), status: 'in_service', createdAgo: 200, calledAgo: 18, startedAgo: 14 });
    insert({ kind: 'walkin', service: 1, provider: 1, name: 'نور الدين', phone: '0599000777', scheduled: null, status: 'called', createdAgo: 45, calledAgo: 2 });

    // Waiting: mixed appointments + walk-ins, one priority.
    const waitingId = insert({ kind: 'appointment', service: 2, provider: 2, name: 'أم ليان', phone: '0599000888', scheduled: toHHMM(now.minutes + 15), status: 'waiting', createdAgo: 240 });
    insert({ kind: 'walkin', service: 0, provider: 0, name: 'حاج أبو العبد', phone: '0599000999', scheduled: null, status: 'waiting', priority: 1, createdAgo: 12 });
    insert({ kind: 'walkin', service: 3, provider: 2, name: 'دينا مراد', phone: '0599001010', scheduled: null, status: 'waiting', createdAgo: 8 });
    insert({ kind: 'appointment', service: 1, provider: 1, name: 'ياسمين حرب', phone: '0599001111', scheduled: toHHMM(now.minutes + 45), status: 'waiting', createdAgo: 300 });
    insert({ kind: 'appointment', service: 0, provider: 0, name: 'طارق زيدان', phone: '0599001212', scheduled: toHHMM(now.minutes + 60), status: 'waiting', createdAgo: 320 });

    notify(db, {
      businessId, ticketId: waitingId, type: 'booking_confirmed', recipient: '0599000888',
      message: 'تم تأكيد حجزك في عيادة الشفاء. رقم تذكرتك A-008',
    });
  });
  return true;
}

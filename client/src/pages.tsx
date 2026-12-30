import { useEffect, useMemo, useState, type FormEvent } from 'react';
import {
  api, fmtWait, getToken, navigate, setToken,
  type Business, type Provider, type Service, type Ticket, type User,
} from './api';
import {
  EmptyState, ErrorState, Modal, QrImage, Spinner, StatusBadge, TicketStub, toast, usePolling,
} from './components';

export interface Session { user: User; business: Business }

export function AuthPage({ mode, onSession }: { mode: 'login' | 'register'; onSession: (s: Session) => void }) {
  const [name, setName] = useState('');
  const [businessName, setBusinessName] = useState('');
  const [slug, setSlug] = useState('');
  const [email, setEmail] = useState(mode === 'login' ? 'demo@dawrak.app' : '');
  const [password, setPassword] = useState(mode === 'login' ? 'demo1234' : '');
  const [busy, setBusy] = useState(false);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    try {
      const body = mode === 'login'
        ? { email, password }
        : { name, email, password, businessName, slug: slug || undefined };
      const r = await api<{ token: string } & Session>(`/api/auth/${mode}`, { method: 'POST', body, auth: false });
      setToken(r.token);
      onSession({ user: r.user, business: r.business });
      navigate('/app');
    } catch (err) {
      toast(err instanceof Error ? err.message : 'تعذّر تسجيل الدخول', 'err');
    } finally {
      setBusy(false);
    }
  };

  return (
    <main className="public-page">
      <form className="card auth" onSubmit={submit}>
        <div className="logo center">🎟️ دورك</div>
        <h1>{mode === 'login' ? 'دخول المنشآت' : 'أنشئ منشأتك'}</h1>
        {mode === 'register' && (
          <>
            <label>اسمك<input value={name} onChange={(e) => setName(e.target.value)} required /></label>
            <label>اسم المنشأة<input value={businessName} onChange={(e) => setBusinessName(e.target.value)} required placeholder="عيادة الشفاء" /></label>
            <label>رابط الحجز (إنجليزي)<input value={slug} onChange={(e) => setSlug(e.target.value)} placeholder="shifa" dir="ltr" /></label>
          </>
        )}
        <label>البريد الإلكتروني<input type="email" value={email} onChange={(e) => setEmail(e.target.value)} required dir="ltr" /></label>
        <label>كلمة السر<input type="password" value={password} onChange={(e) => setPassword(e.target.value)} required /></label>
        <button className="btn primary big full" disabled={busy}>
          {busy ? 'جارٍ…' : mode === 'login' ? 'دخول' : 'إنشاء الحساب'}
        </button>
        {mode === 'login'
          ? <p className="muted center">حساب تجريبي: demo@dawrak.app / demo1234 · <a href="/register" onClick={(e) => { e.preventDefault(); navigate('/register'); }}>حساب جديد</a></p>
          : <p className="muted center"><a href="/login" onClick={(e) => { e.preventDefault(); navigate('/login'); }}>لديك حساب؟ ادخل</a></p>}
      </form>
    </main>
  );
}

interface Summary {
  date: string;
  kpis: { booked: number; walkIns: number; served: number; waiting: number; noShowRate: number; avgWaitMinutes: number; avgServiceMinutes: number };
  peakHours: { hour: number; count: number }[];
  perProvider: { id: number; name: string; served: number; noShows: number; total: number }[];
  last14: { date: string; total: number; served: number }[];
}

export function Dashboard({ session }: { session: Session }) {
  const { data, error, loading, reload } = usePolling(() => api<Summary>('/api/reports/summary'), [], 15000);
  if (loading) return <Spinner />;
  if (error || !data) return <ErrorState message={error ?? ''} onRetry={() => void reload()} />;
  const k = data.kpis;
  const max14 = Math.max(1, ...data.last14.map((d) => d.total));
  return (
    <div className="page">
      <h1>لوحة اليوم · {session.business.name}</h1>
      <div className="kpi-grid">
        {[
          ['📅 حجوزات اليوم', k.booked], ['🚶 زيارات مباشرة', k.walkIns],
          ['✅ تمت خدمتهم', k.served], ['⏳ بالانتظار الآن', k.waiting],
          ['⏱️ متوسط الانتظار', `${k.avgWaitMinutes} د`], ['🛎️ متوسط الخدمة', `${k.avgServiceMinutes} د`],
          ['🚫 نسبة عدم الحضور', `${k.noShowRate}%`],
        ].map(([label, value]) => (
          <div key={String(label)} className="kpi"><span>{label}</span><b>{value}</b></div>
        ))}
      </div>
      <div className="card">
        <h3>آخر ١٤ يومًا</h3>
        <div className="bars">
          {data.last14.map((d) => (
            <div key={d.date} className="bar-col" title={`${d.date}: ${d.total}`}>
              <div className="bar" style={{ height: `${(d.total / max14) * 100}%` }} />
              <span>{d.date.slice(8)}</span>
            </div>
          ))}
        </div>
      </div>
      <div className="quick-links">
        <button className="btn primary" onClick={() => navigate('/app/queue')}>فتح لوحة الطابور</button>
        <button className="btn" onClick={() => navigate(`/book/${session.business.slug}`)}>صفحة الحجز العامة</button>
        <button className="btn" onClick={() => navigate(`/display/${session.business.slug}`)}>شاشة العرض</button>
      </div>
    </div>
  );
}

interface QueueData { date: string; waiting: Ticket[]; called: Ticket[]; inService: Ticket[]; finished: Ticket[] }

export function QueueBoard({ session }: { session: Session }) {
  const { data, error, loading, reload } = usePolling(() => api<QueueData>('/api/queue/today'), [], 5000);
  const services = usePolling(() => api<Service[]>('/api/services'), [], 0);
  const providers = usePolling(() => api<Provider[]>('/api/providers'), [], 0);
  const [walkinOpen, setWalkinOpen] = useState(false);
  const [created, setCreated] = useState<Ticket | null>(null);

  const act = async (ticket: Ticket, action: string, extra: Record<string, unknown> = {}) => {
    try {
      await api(`/api/tickets/${ticket.id}/action`, { method: 'POST', body: { action, ...extra } });
      await reload();
    } catch (err) {
      toast(err instanceof Error ? err.message : 'تعذّر التنفيذ', 'err');
    }
  };
  const callNext = async (providerId?: number) => {
    try {
      const t = await api<Ticket>('/api/queue/call-next', { method: 'POST', body: { providerId } });
      toast(`تم نداء ${t.code} — ${t.customerName}`);
      await reload();
    } catch (err) {
      toast(err instanceof Error ? err.message : 'لا يوجد أحد بالانتظار', 'err');
    }
  };

  if (loading) return <Spinner />;
  if (error || !data) return <ErrorState message={error ?? ''} onRetry={() => void reload()} />;

  const column = (title: string, tickets: Ticket[], render: (t: Ticket) => React.ReactNode) => (
    <section className="queue-col">
      <h3>{title} <span className="count">{tickets.length}</span></h3>
      {tickets.length === 0 ? <p className="muted">لا شيء هنا</p> : tickets.map(render)}
    </section>
  );

  return (
    <div className="page">
      <div className="page-head">
        <h1>طابور اليوم · {data.date}</h1>
        <div className="head-actions">
          <button className="btn" onClick={() => setWalkinOpen(true)}>+ تذكرة زيارة مباشرة</button>
          <button className="btn primary big" onClick={() => void callNext()}>📣 نادِ التالي</button>
        </div>
      </div>
      {providers.data && providers.data.filter((p) => p.active).length > 1 && (
        <div className="call-by-provider">
          {providers.data.filter((p) => p.active).map((p) => (
            <button key={p.id} className="btn small" onClick={() => void callNext(p.id)}>نداء لـ {p.name}</button>
          ))}
        </div>
      )}

      <div className="queue-grid">
        {column('⏳ بالانتظار', data.waiting, (t) => (
          <div key={t.id} className="queue-card">
            <TicketStub ticket={t} />
            <div className="queue-meta">#{t.position} · انتظار متوقع {fmtWait(t.estimatedWaitMinutes)}{t.phone ? ` · ${t.phone}` : ''}</div>
            <div className="row-actions">
              <button className="btn small primary" onClick={() => void act(t, 'call')}>نداء</button>
              <button className="btn small" onClick={() => void act(t, 'priority', { priority: !t.priority })}>
                {t.priority ? 'إلغاء الأولوية' : '⭐ أولوية'}
              </button>
              <button className="btn small danger-ghost" onClick={() => void act(t, 'no_show')}>لم يحضر</button>
              <button className="btn small danger-ghost" onClick={() => void act(t, 'cancel')}>إلغاء</button>
            </div>
          </div>
        ))}
        {column('🔔 تم النداء', data.called, (t) => (
          <div key={t.id} className="queue-card called">
            <TicketStub ticket={t} />
            <div className="row-actions">
              <button className="btn small primary" onClick={() => void act(t, 'start')}>بدء الخدمة</button>
              <button className="btn small" onClick={() => void act(t, 'recall')}>إعادة النداء</button>
              <button className="btn small danger-ghost" onClick={() => void act(t, 'no_show')}>لم يحضر</button>
            </div>
          </div>
        ))}
        {column('🛎️ قيد الخدمة', data.inService, (t) => (
          <div key={t.id} className="queue-card serving">
            <TicketStub ticket={t} />
            <div className="row-actions">
              <button className="btn small primary" onClick={() => void act(t, 'complete')}>إنهاء الخدمة ✓</button>
            </div>
          </div>
        ))}
        {column('🏁 منتهية', data.finished.slice().reverse(), (t) => (
          <div key={t.id} className="queue-card done"><TicketStub ticket={t} /></div>
        ))}
      </div>

      {walkinOpen && services.data && (
        <WalkinModal
          services={services.data.filter((s) => s.active)}
          providers={(providers.data ?? []).filter((p) => p.active)}
          onClose={() => setWalkinOpen(false)}
          onCreated={(t) => { setCreated(t); setWalkinOpen(false); void reload(); }}
        />
      )}
      {created && (
        <Modal title="تذكرة جديدة" onClose={() => setCreated(null)}>
          <TicketStub ticket={created} big />
          <p className="muted">الموقع #{created.position} · انتظار متوقع {fmtWait(created.estimatedWaitMinutes)}</p>
          <div className="center"><QrImage value={`${window.location.origin}/ticket/${created.trackingCode}`} size={140} /></div>
          <p className="muted center">العميل يمسح الرمز لتتبّع دوره · {session.business.name}</p>
          <button className="btn primary full" onClick={() => setCreated(null)}>تم</button>
        </Modal>
      )}
    </div>
  );
}

function WalkinModal({ services, providers, onClose, onCreated }: {
  services: Service[]; providers: Provider[]; onClose: () => void; onCreated: (t: Ticket) => void;
}) {
  const [serviceId, setServiceId] = useState(services[0]?.id ?? 0);
  const [providerId, setProviderId] = useState<number | null>(null);
  const [name, setName] = useState('');
  const [phone, setPhone] = useState('');
  const [priority, setPriority] = useState(false);
  const eligible = providers.filter((p) => p.serviceIds.includes(serviceId));
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    try {
      const t = await api<Ticket>('/api/queue/walkin', {
        method: 'POST',
        body: { serviceId, providerId, customerName: name || 'زائر', phone, priority },
      });
      onCreated(t);
    } catch (err) {
      toast(err instanceof Error ? err.message : 'تعذّر إنشاء التذكرة', 'err');
    }
  };
  return (
    <Modal title="تذكرة زيارة مباشرة" onClose={onClose}>
      <form onSubmit={submit} className="form-stack">
        <label>الخدمة
          <select value={serviceId} onChange={(e) => { setServiceId(Number(e.target.value)); setProviderId(null); }}>
            {services.map((s) => <option key={s.id} value={s.id}>{s.nameAr} ({s.durationMinutes} د)</option>)}
          </select>
        </label>
        <label>مقدّم الخدمة
          <select value={providerId ?? ''} onChange={(e) => setProviderId(e.target.value ? Number(e.target.value) : null)}>
            <option value="">أي مقدّم متاح</option>
            {eligible.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
          </select>
        </label>
        <label>اسم العميل<input value={name} onChange={(e) => setName(e.target.value)} placeholder="زائر" /></label>
        <label>الهاتف<input value={phone} onChange={(e) => setPhone(e.target.value)} inputMode="tel" /></label>
        <label className="check"><input type="checkbox" checked={priority} onChange={(e) => setPriority(e.target.checked)} /> أولوية (كبير سن / حالة عاجلة)</label>
        <button className="btn primary full">إصدار التذكرة</button>
      </form>
    </Modal>
  );
}

export function AppointmentsPage() {
  const [date, setDate] = useState(() => new Date().toISOString().slice(0, 10));
  const { data, error, loading, reload } = usePolling(
    () => api<{ date: string; appointments: Ticket[] }>(`/api/appointments?date=${date}`), [date], 10000,
  );
  return (
    <div className="page">
      <div className="page-head">
        <h1>المواعيد</h1>
        <input type="date" value={date} onChange={(e) => setDate(e.target.value)} />
      </div>
      {loading ? <Spinner /> : error ? <ErrorState message={error} onRetry={() => void reload()} />
        : !data || data.appointments.length === 0
          ? <EmptyState title="لا مواعيد في هذا اليوم" hint="شارك رابط الحجز العام مع عملائك" />
          : (
            <div className="day-list">
              {data.appointments.map((t) => (
                <div key={t.id} className="day-row">
                  <b className="day-time">{t.scheduledTime}</b>
                  <TicketStub ticket={t} />
                  <span className="muted">{t.phone}</span>
                </div>
              ))}
            </div>
          )}
    </div>
  );
}

export function ServicesPage() {
  const { data, error, loading, reload } = usePolling(() => api<Service[]>('/api/services'), [], 0);
  const [editing, setEditing] = useState<Partial<Service> | null>(null);
  const save = async (e: FormEvent) => {
    e.preventDefault();
    if (!editing) return;
    try {
      if (editing.id) await api(`/api/services/${editing.id}`, { method: 'PUT', body: editing });
      else await api('/api/services', { method: 'POST', body: editing });
      toast('حُفظت الخدمة');
      setEditing(null);
      await reload();
    } catch (err) { toast(err instanceof Error ? err.message : 'تعذّر الحفظ', 'err'); }
  };
  return (
    <div className="page">
      <div className="page-head"><h1>الخدمات</h1>
        <button className="btn primary" onClick={() => setEditing({ nameAr: '', nameEn: '', durationMinutes: 30, color: '#0d9488', active: true })}>+ خدمة</button>
      </div>
      {loading ? <Spinner /> : error ? <ErrorState message={error} onRetry={() => void reload()} />
        : (
          <div className="cards-grid">
            {(data ?? []).map((s) => (
              <div key={s.id} className="card service-card" style={{ '--svc': s.color } as React.CSSProperties}>
                <h3>{s.nameAr}</h3>
                <p className="muted">{s.nameEn} · {s.durationMinutes} دقيقة · {s.active ? 'فعّالة' : 'موقوفة'}</p>
                <div className="row-actions">
                  <button className="btn small" onClick={() => setEditing(s)}>تعديل</button>
                  <button className="btn small danger-ghost" onClick={async () => {
                    await api(`/api/services/${s.id}`, { method: 'DELETE' });
                    await reload();
                  }}>حذف/إيقاف</button>
                </div>
              </div>
            ))}
          </div>
        )}
      {editing && (
        <Modal title={editing.id ? 'تعديل خدمة' : 'خدمة جديدة'} onClose={() => setEditing(null)}>
          <form className="form-stack" onSubmit={save}>
            <label>الاسم بالعربية<input value={editing.nameAr ?? ''} required onChange={(e) => setEditing({ ...editing, nameAr: e.target.value })} /></label>
            <label>الاسم بالإنجليزية<input value={editing.nameEn ?? ''} onChange={(e) => setEditing({ ...editing, nameEn: e.target.value })} dir="ltr" /></label>
            <label>المدة (دقائق)<input type="number" min={5} max={480} value={editing.durationMinutes ?? 30}
              onChange={(e) => setEditing({ ...editing, durationMinutes: Number(e.target.value) })} /></label>
            <label>اللون<input type="color" value={editing.color ?? '#0d9488'} onChange={(e) => setEditing({ ...editing, color: e.target.value })} /></label>
            <label className="check"><input type="checkbox" checked={editing.active !== false}
              onChange={(e) => setEditing({ ...editing, active: e.target.checked })} /> فعّالة</label>
            <button className="btn primary full">حفظ</button>
          </form>
        </Modal>
      )}
    </div>
  );
}

export function StaffPage() {
  const providers = usePolling(() => api<Provider[]>('/api/providers'), [], 0);
  const services = usePolling(() => api<Service[]>('/api/services'), [], 0);
  const [editing, setEditing] = useState<Partial<Provider> | null>(null);
  const save = async (e: FormEvent) => {
    e.preventDefault();
    if (!editing) return;
    try {
      if (editing.id) await api(`/api/providers/${editing.id}`, { method: 'PUT', body: editing });
      else await api('/api/providers', { method: 'POST', body: editing });
      toast('حُفظ مقدّم الخدمة');
      setEditing(null);
      await providers.reload();
    } catch (err) { toast(err instanceof Error ? err.message : 'تعذّر الحفظ', 'err'); }
  };
  const serviceName = (id: number) => services.data?.find((s) => s.id === id)?.nameAr ?? '';
  return (
    <div className="page">
      <div className="page-head"><h1>مقدّمو الخدمة</h1>
        <button className="btn primary" onClick={() => setEditing({ name: '', title: '', dailyCapacity: null, active: true, serviceIds: [] })}>+ مقدّم خدمة</button>
      </div>
      {providers.loading ? <Spinner /> : providers.error ? <ErrorState message={providers.error} onRetry={() => void providers.reload()} />
        : (
          <div className="cards-grid">
            {(providers.data ?? []).map((p) => (
              <div key={p.id} className="card">
                <h3>{p.name}</h3>
                <p className="muted">{p.title} · {p.active ? 'فعّال' : 'موقوف'}{p.dailyCapacity ? ` · حد يومي ${p.dailyCapacity}` : ''}</p>
                <p>{p.serviceIds.map(serviceName).filter(Boolean).join('، ') || 'بدون خدمات'}</p>
                <div className="row-actions">
                  <button className="btn small" onClick={() => setEditing(p)}>تعديل</button>
                  <button className="btn small danger-ghost" onClick={async () => {
                    await api(`/api/providers/${p.id}`, { method: 'DELETE' });
                    await providers.reload();
                  }}>حذف/إيقاف</button>
                </div>
              </div>
            ))}
          </div>
        )}
      {editing && (
        <Modal title={editing.id ? 'تعديل مقدّم خدمة' : 'مقدّم خدمة جديد'} onClose={() => setEditing(null)}>
          <form className="form-stack" onSubmit={save}>
            <label>الاسم<input value={editing.name ?? ''} required onChange={(e) => setEditing({ ...editing, name: e.target.value })} /></label>
            <label>المسمّى<input value={editing.title ?? ''} onChange={(e) => setEditing({ ...editing, title: e.target.value })} /></label>
            <label>الحد اليومي (اختياري)<input type="number" min={1} value={editing.dailyCapacity ?? ''}
              onChange={(e) => setEditing({ ...editing, dailyCapacity: e.target.value ? Number(e.target.value) : null })} /></label>
            <fieldset>
              <legend>الخدمات التي يقدّمها</legend>
              {(services.data ?? []).map((s) => (
                <label key={s.id} className="check">
                  <input type="checkbox" checked={(editing.serviceIds ?? []).includes(s.id)}
                    onChange={(e) => setEditing({
                      ...editing,
                      serviceIds: e.target.checked
                        ? [...(editing.serviceIds ?? []), s.id]
                        : (editing.serviceIds ?? []).filter((id) => id !== s.id),
                    })} />
                  {s.nameAr}
                </label>
              ))}
            </fieldset>
            <label className="check"><input type="checkbox" checked={editing.active !== false}
              onChange={(e) => setEditing({ ...editing, active: e.target.checked })} /> فعّال</label>
            <button className="btn primary full">حفظ</button>
          </form>
        </Modal>
      )}
    </div>
  );
}

interface Customer { phone: string; name: string; visits: number; served: number; noShows: number; lastVisit: string }

export function CustomersPage() {
  const [search, setSearch] = useState('');
  const { data, error, loading, reload } = usePolling(
    () => api<Customer[]>(`/api/customers?search=${encodeURIComponent(search)}`), [search], 0,
  );
  const [selected, setSelected] = useState<string | null>(null);
  const history = usePolling(
    () => (selected ? api<{ history: Ticket[] }>(`/api/customers/${encodeURIComponent(selected)}`) : Promise.resolve(null)),
    [selected], 0,
  );
  return (
    <div className="page">
      <div className="page-head"><h1>العملاء</h1>
        <input placeholder="بحث بالاسم أو الهاتف…" value={search} onChange={(e) => setSearch(e.target.value)} />
      </div>
      {loading ? <Spinner /> : error ? <ErrorState message={error} onRetry={() => void reload()} />
        : !data || data.length === 0 ? <EmptyState title="لا عملاء بعد" hint="يظهر العملاء هنا تلقائيًا من الحجوزات والتذاكر" />
          : (
            <div className="table-wrap"><table>
              <thead><tr><th>الاسم</th><th>الهاتف</th><th>الزيارات</th><th>تمت خدمته</th><th>عدم حضور</th><th>آخر زيارة</th><th /></tr></thead>
              <tbody>
                {data.map((c) => (
                  <tr key={c.phone}>
                    <td>{c.name}</td><td dir="ltr">{c.phone}</td><td>{c.visits}</td><td>{c.served}</td>
                    <td>{c.noShows}</td><td>{c.lastVisit}</td>
                    <td><button className="btn small" onClick={() => setSelected(c.phone)}>السجل</button></td>
                  </tr>
                ))}
              </tbody>
            </table></div>
          )}
      {selected && (
        <Modal title={`سجل ${selected}`} onClose={() => setSelected(null)}>
          {history.loading ? <Spinner /> : (history.data?.history ?? []).map((t) => (
            <div key={t.id} className="day-row"><span>{t.date}</span><TicketStub ticket={t} /></div>
          ))}
        </Modal>
      )}
    </div>
  );
}

export function ReportsPage() {
  const { data, error, loading, reload } = usePolling(() => api<Summary>('/api/reports/summary'), [], 0);
  const notifications = usePolling(
    () => api<{ id: number; type: string; recipient: string; message: string; createdAt: string }[]>('/api/notifications'), [], 0,
  );
  const exportCsv = async () => {
    const res = await fetch('/api/reports/export.csv', { headers: { Authorization: `Bearer ${getToken()}` } });
    const blob = await res.blob();
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'dawrak-tickets.csv';
    a.click();
    URL.revokeObjectURL(url);
  };
  if (loading) return <Spinner />;
  if (error || !data) return <ErrorState message={error ?? ''} onRetry={() => void reload()} />;
  const maxPeak = Math.max(1, ...data.peakHours.map((h) => h.count));
  return (
    <div className="page">
      <div className="page-head"><h1>التقارير</h1>
        <div className="head-actions">
          <button className="btn" onClick={async () => {
            const r = await api<{ sent: number }>('/api/notifications/reminders/run', { method: 'POST', body: {} });
            toast(r.sent ? `أُرسل ${r.sent} تذكير` : 'لا تذكيرات مستحقة الآن');
            await notifications.reload();
          }}>إرسال تذكيرات الساعة القادمة</button>
          <button className="btn primary" onClick={() => void exportCsv()}>تصدير CSV</button>
        </div>
      </div>
      <div className="card">
        <h3>ساعات الذروة اليوم</h3>
        {data.peakHours.length === 0 ? <p className="muted">لا بيانات بعد</p> : (
          <div className="bars">
            {data.peakHours.map((h) => (
              <div key={h.hour} className="bar-col" title={`${h.hour}:00 — ${h.count}`}>
                <div className="bar alt" style={{ height: `${(h.count / maxPeak) * 100}%` }} />
                <span>{h.hour}</span>
              </div>
            ))}
          </div>
        )}
      </div>
      <div className="card">
        <h3>أداء مقدّمي الخدمة اليوم</h3>
        <div className="table-wrap"><table>
          <thead><tr><th>المقدّم</th><th>تمت خدمتهم</th><th>عدم حضور</th><th>المجموع</th></tr></thead>
          <tbody>
            {data.perProvider.map((p) => (
              <tr key={p.id}><td>{p.name}</td><td>{p.served}</td><td>{p.noShows}</td><td>{p.total}</td></tr>
            ))}
          </tbody>
        </table></div>
      </div>
      <div className="card">
        <h3>سجل الإشعارات</h3>
        <p className="muted">القناة الفعّالة حاليًا: السجل الداخلي. قنوات واتساب/SMS قابلة للإضافة (انظر README).</p>
        {(notifications.data ?? []).slice(0, 20).map((n) => (
          <div key={n.id} className="notif-row">
            <StatusBadge status={n.type === 'called' ? 'called' : n.type === 'completed' ? 'done' : 'waiting'} />
            <span>{n.message}</span>
            <span className="muted">{n.createdAt}</span>
          </div>
        ))}
        {(notifications.data ?? []).length === 0 && <p className="muted">لا إشعارات بعد</p>}
      </div>
    </div>
  );
}

const DAY_NAMES = ['الأحد', 'الاثنين', 'الثلاثاء', 'الأربعاء', 'الخميس', 'الجمعة', 'السبت'];

export function SettingsPage({ session, onBusiness }: { session: Session; onBusiness: (b: Business) => void }) {
  const [form, setForm] = useState<Business>(session.business);
  const audit = usePolling(
    () => api<{ id: number; action: string; detail: string; createdAt: string }[]>('/api/audit'), [], 0,
  );
  useEffect(() => setForm(session.business), [session.business]);
  const save = async (e: FormEvent) => {
    e.preventDefault();
    try {
      const updated = await api<Business>('/api/business', { method: 'PUT', body: form });
      onBusiness(updated);
      toast('حُفظت الإعدادات');
    } catch (err) { toast(err instanceof Error ? err.message : 'تعذّر الحفظ', 'err'); }
  };
  const setDay = (day: string, patch: Partial<{ open: string; close: string; closed: boolean }>) => {
    setForm({ ...form, workingHours: { ...form.workingHours, [day]: { ...form.workingHours[day]!, ...patch } } });
  };
  return (
    <div className="page">
      <h1>الإعدادات</h1>
      <form className="card form-stack" onSubmit={save}>
        <div className="form-grid">
          <label>اسم المنشأة<input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} required /></label>
          <label>رابط الحجز<input value={form.slug} onChange={(e) => setForm({ ...form, slug: e.target.value })} dir="ltr" required /></label>
          <label>المنطقة الزمنية<input value={form.timezone} onChange={(e) => setForm({ ...form, timezone: e.target.value })} dir="ltr" /></label>
          <label>بادئة التذاكر<input value={form.queuePrefix} maxLength={3} onChange={(e) => setForm({ ...form, queuePrefix: e.target.value })} /></label>
          <label>مدة الفترة (دقائق)<input type="number" min={5} max={120} value={form.slotMinutes}
            onChange={(e) => setForm({ ...form, slotMinutes: Number(e.target.value) })} /></label>
          <label>أقصى حجز مسبق (أيام)<input type="number" min={1} max={365} value={form.maxAdvanceDays}
            onChange={(e) => setForm({ ...form, maxAdvanceDays: Number(e.target.value) })} /></label>
        </div>
        <p className="muted">
          رابط الحجز: <b dir="ltr">{window.location.origin}/book/{form.slug}</b> ·
          شاشة العرض: <b dir="ltr">{window.location.origin}/display/{form.slug}</b>
        </p>
        <h3>ساعات العمل</h3>
        {DAY_NAMES.map((name, i) => {
          const day = form.workingHours[String(i)] ?? { open: '09:00', close: '17:00', closed: false };
          return (
            <div key={name} className="hours-row">
              <span>{name}</span>
              <input type="time" value={day.open} disabled={day.closed} onChange={(e) => setDay(String(i), { open: e.target.value })} />
              <span>إلى</span>
              <input type="time" value={day.close} disabled={day.closed} onChange={(e) => setDay(String(i), { close: e.target.value })} />
              <label className="check"><input type="checkbox" checked={day.closed}
                onChange={(e) => setDay(String(i), { closed: e.target.checked })} /> مغلق</label>
            </div>
          );
        })}
        <button className="btn primary">حفظ الإعدادات</button>
      </form>
      <div className="card">
        <h3>سجل التدقيق</h3>
        {(audit.data ?? []).slice(0, 30).map((a) => (
          <div key={a.id} className="notif-row">
            <code dir="ltr">{a.action}</code><span>{a.detail}</span><span className="muted">{a.createdAt}</span>
          </div>
        ))}
        {(audit.data ?? []).length === 0 && <p className="muted">لا نشاط مسجل بعد</p>}
      </div>
    </div>
  );
}

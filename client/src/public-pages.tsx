import { useEffect, useMemo, useRef, useState } from 'react';
import { api, fmtWait, navigate, type Business, type Provider, type Service, type Ticket } from './api';
import { EmptyState, ErrorState, QrImage, Spinner, StatusBadge, TicketStub, toast, usePolling } from './components';

export function Landing() {
  return (
    <div className="landing">
      <header className="landing-nav">
        <div className="logo">🎟️ دورك <span>Dawrak</span></div>
        <nav>
          <a href="/book/shifa" onClick={(e) => { e.preventDefault(); navigate('/book/shifa'); }}>جرّب الحجز</a>
          <a href="/display/shifa" onClick={(e) => { e.preventDefault(); navigate('/display/shifa'); }}>شاشة العرض</a>
          <button className="btn ghost" onClick={() => navigate('/login')}>دخول المنشآت</button>
          <button className="btn primary" onClick={() => navigate('/register')}>ابدأ مجانًا</button>
        </nav>
      </header>

      <section className="hero">
        <div className="hero-text">
          <p className="eyebrow">نظام الطوابير والحجوزات الذكي بالعربية</p>
          <h1>لا مزيد من<br /><span className="hero-accent">غرف الانتظار.</span></h1>
          <p className="hero-sub">
            العيادات والحلّاقون ومراكز الخدمة والبلديات ما زالت تعمل بتذاكر ورقية ومناداة الأسماء.
            «دورك» يستبدلها بطوابير حيّة، حجز مواعيد، شاشة عرض تنادي بالعربية،
            وتتبّع التذكرة من هاتف العميل — مع توقّع وقت الانتظار من مدد الخدمة الفعلية.
          </p>
          <div className="hero-cta">
            <button className="btn primary big" onClick={() => navigate('/register')}>أنشئ منشأتك</button>
            <button className="btn big" onClick={() => navigate('/book/shifa')}>احجز في عيادة الشفاء التجريبية</button>
          </div>
          <p className="hero-note">مفتوح المصدر برخصة MIT · عربي أولًا RTL · يعمل كتطبيق PWA</p>
        </div>
        <div className="hero-board" aria-hidden="true">
          <div className="hero-board-head">عيادة الشفاء · الآن يُخدَم</div>
          <div className="hero-now">A-006</div>
          <div className="hero-next">
            <span>التالي</span>
            <div className="hero-chips"><b>A-007</b><b>A-008</b><b>A-009</b><b>A-010</b></div>
          </div>
          <div className="hero-voice">🔊 «التذكرة A-007، تفضّل إلى نقطة الخدمة»</div>
        </div>
      </section>

      <section className="features">
        {[
          ['📅', 'حجز مواعيد عام', 'رابط حجز خاص بمنشأتك: العميل يختار الخدمة والمقدّم والوقت المتاح فعليًا، دون حساب ودون حجز مزدوج.'],
          ['🎟️', 'طابور حيّ عادل', 'المواعيد والزيارات المباشرة تتشابك بعدالة حسب الوقت، مع أولوية لكبار السن والحالات العاجلة.'],
          ['📺', 'شاشة عرض ونداء صوتي', 'شاشة تلفاز بأرقام كبيرة تنادي التذكرة بالعربية تلقائيًا عند استدعائها.'],
          ['📱', 'تتبّع بـ QR', 'العميل يمسح الرمز ويرى موقعه ووقت الانتظار المتوقع من هاتفه، ويستطيع الإلغاء.'],
          ['⏱️', 'توقّع وقت الانتظار', 'تقديرات تتعلّم من مدد الخدمة الفعلية لكل خدمة ومقدّم، لا من أرقام ثابتة.'],
          ['📊', 'تقارير واضحة', 'مؤشرات اليوم، ساعات الذروة، أداء المقدّمين، نسبة عدم الحضور، وتصدير CSV.'],
        ].map(([icon, title, text]) => (
          <article key={title} className="feature-card">
            <div className="feature-icon">{icon}</div>
            <h3>{title}</h3>
            <p>{text}</p>
          </article>
        ))}
      </section>

      <footer className="landing-foot">
        <span>دورك · Dawrak — من FutureMind Technologies</span>
        <span>جرّب الحساب التجريبي: demo@dawrak.app / demo1234</span>
      </footer>
    </div>
  );
}

interface PublicData { business: Business; services: Service[]; providers: Provider[] }

export function BookPage({ slug }: { slug: string }) {
  const { data, error, loading } = usePolling(
    () => api<PublicData>(`/api/public/${slug}`, { auth: false }), [slug], 0,
  );
  const [serviceId, setServiceId] = useState<number | null>(null);
  const [providerId, setProviderId] = useState<number | null>(null);
  const [date, setDate] = useState(() => new Date().toISOString().slice(0, 10));
  const [slots, setSlots] = useState<string[]>([]);
  const [slotsLoading, setSlotsLoading] = useState(false);
  const [time, setTime] = useState<string | null>(null);
  const [name, setName] = useState('');
  const [phone, setPhone] = useState('');
  const [booked, setBooked] = useState<Ticket | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const providersForService = useMemo(() => {
    if (!data || serviceId === null) return [];
    return data.providers.filter((p) => p.serviceIds.includes(serviceId));
  }, [data, serviceId]);

  useEffect(() => {
    if (serviceId === null) { setSlots([]); return; }
    setSlotsLoading(true);
    setTime(null);
    const q = new URLSearchParams({ serviceId: String(serviceId), date });
    if (providerId) q.set('providerId', String(providerId));
    api<{ slots: string[] }>(`/api/public/${slug}/slots?${q}`, { auth: false })
      .then((r) => setSlots(r.slots))
      .catch(() => setSlots([]))
      .finally(() => setSlotsLoading(false));
  }, [slug, serviceId, providerId, date]);

  if (loading) return <Spinner />;
  if (error || !data) return <ErrorState message={error ?? 'المنشأة غير موجودة'} />;

  if (booked) {
    const trackUrl = `${window.location.origin}/ticket/${booked.trackingCode}`;
    return (
      <main className="public-page">
        <div className="card ticket-success">
          <h1>✅ تم تأكيد حجزك</h1>
          <TicketStub ticket={booked} big />
          <p>موعدك {booked.date} الساعة {booked.scheduledTime} في {data.business.name}</p>
          <QrImage value={trackUrl} />
          <p className="muted">امسح الرمز لتتبّع دورك، أو احفظ الرابط:</p>
          <a href={trackUrl} onClick={(e) => { e.preventDefault(); navigate(`/ticket/${booked.trackingCode}`); }}>{trackUrl}</a>
          <button className="btn" onClick={() => { setBooked(null); setTime(null); }}>حجز آخر</button>
        </div>
      </main>
    );
  }

  const submit = async () => {
    if (serviceId === null || !time || !name.trim() || !phone.trim()) {
      toast('أكمل الخدمة والوقت والاسم ورقم الهاتف', 'err');
      return;
    }
    setSubmitting(true);
    try {
      const ticket = await api<Ticket>(`/api/public/${slug}/book`, {
        method: 'POST', auth: false,
        body: { serviceId, providerId, date, time, customerName: name, phone },
      });
      setBooked(ticket);
    } catch (err) {
      toast(err instanceof Error ? err.message : 'تعذّر الحجز', 'err');
    } finally {
      setSubmitting(false);
    }
  };

  const maxDate = new Date(Date.now() + data.business.maxAdvanceDays * 86400000).toISOString().slice(0, 10);
  return (
    <main className="public-page">
      <div className="card booking">
        <p className="eyebrow">حجز موعد</p>
        <h1>{data.business.name}</h1>

        <h3>١ · اختر الخدمة</h3>
        <div className="choice-grid">
          {data.services.map((s) => (
            <button key={s.id} className={`choice ${serviceId === s.id ? 'selected' : ''}`}
              style={{ '--svc': s.color } as React.CSSProperties}
              onClick={() => { setServiceId(s.id); setProviderId(null); }}>
              <strong>{s.nameAr}</strong>
              <span>{s.durationMinutes} دقيقة</span>
            </button>
          ))}
        </div>
        {data.services.length === 0 && <EmptyState title="لا خدمات متاحة حاليًا" />}

        {serviceId !== null && (
          <>
            <h3>٢ · مقدّم الخدمة</h3>
            <div className="choice-grid">
              <button className={`choice ${providerId === null ? 'selected' : ''}`} onClick={() => setProviderId(null)}>
                <strong>أي مقدّم متاح</strong><span>الأسرع</span>
              </button>
              {providersForService.map((p) => (
                <button key={p.id} className={`choice ${providerId === p.id ? 'selected' : ''}`}
                  onClick={() => setProviderId(p.id)}>
                  <strong>{p.name}</strong><span>{p.title}</span>
                </button>
              ))}
            </div>

            <h3>٣ · التاريخ والوقت</h3>
            <input type="date" value={date} min={new Date().toISOString().slice(0, 10)} max={maxDate}
              onChange={(e) => setDate(e.target.value)} />
            {slotsLoading ? <Spinner label="جارٍ جلب الأوقات المتاحة…" />
              : slots.length === 0
                ? <EmptyState title="لا أوقات متاحة في هذا اليوم" hint="جرّب يومًا آخر أو مقدّم خدمة آخر" />
                : (
                  <div className="slot-grid">
                    {slots.map((s) => (
                      <button key={s} className={`slot ${time === s ? 'selected' : ''}`} onClick={() => setTime(s)}>{s}</button>
                    ))}
                  </div>
                )}

            <h3>٤ · بياناتك</h3>
            <div className="form-grid">
              <label>الاسم<input value={name} onChange={(e) => setName(e.target.value)} placeholder="اسمك الكامل" /></label>
              <label>رقم الهاتف<input value={phone} onChange={(e) => setPhone(e.target.value)} placeholder="0599…" inputMode="tel" /></label>
            </div>
            <button className="btn primary big full" disabled={submitting} onClick={() => void submit()}>
              {submitting ? 'جارٍ الحجز…' : 'تأكيد الحجز'}
            </button>
          </>
        )}
      </div>
    </main>
  );
}

interface DisplayData {
  business: { name: string; slug: string };
  nowServing: Ticket[];
  nextUp: Ticket[];
  waitingCount: number;
}

export function DisplayPage({ slug }: { slug: string }) {
  const { data, error, loading } = usePolling(
    () => api<DisplayData>(`/api/public/${slug}/display`, { auth: false }), [slug], 4000,
  );
  const [muted, setMuted] = useState(false);
  const [clock, setClock] = useState(new Date());
  const announced = useRef<Set<string>>(new Set());

  useEffect(() => {
    const id = setInterval(() => setClock(new Date()), 1000);
    return () => clearInterval(id);
  }, []);

  useEffect(() => {
    if (!data || muted || !('speechSynthesis' in window)) return;
    for (const t of data.nowServing) {
      const key = `${t.id}-${t.calledCount}`;
      if (t.status === 'called' && !announced.current.has(key)) {
        announced.current.add(key);
        const utter = new SpeechSynthesisUtterance(
          `التذكرة ${t.code.split('').join(' ')}، ${t.customerName}، تفضّل إلى ${t.providerName ?? 'نقطة الخدمة'}`,
        );
        const voices = window.speechSynthesis.getVoices();
        utter.voice = voices.find((v) => v.lang.startsWith('ar-EG'))
          ?? voices.find((v) => v.lang.startsWith('ar-SA'))
          ?? voices.find((v) => v.lang.startsWith('ar')) ?? null;
        utter.lang = utter.voice?.lang ?? 'ar-EG';
        utter.rate = 0.92;
        window.speechSynthesis.speak(utter);
      }
    }
  }, [data, muted]);

  if (loading) return <div className="display"><Spinner label="جارٍ تحميل شاشة العرض…" /></div>;
  if (error || !data) return <div className="display"><ErrorState message={error ?? 'المنشأة غير موجودة'} /></div>;

  return (
    <div className="display">
      <header className="display-head">
        <div>
          <div className="display-biz">{data.business.name}</div>
          <div className="display-sub">بالانتظار: {data.waitingCount}</div>
        </div>
        <div className="display-clock">
          {clock.toLocaleTimeString('ar-EG', { hour: '2-digit', minute: '2-digit' })}
          <button className="btn ghost light" onClick={() => setMuted((m) => !m)}>
            {muted ? '🔇 النداء صامت' : '🔊 النداء الصوتي'}
          </button>
        </div>
      </header>

      <section className="display-serving">
        <h2>الآن يُخدَم</h2>
        {data.nowServing.length === 0
          ? <div className="display-none">—</div>
          : (
            <div className="serving-grid">
              {data.nowServing.map((t) => (
                <div key={t.id} className={`serving-card ${t.status}`}>
                  <div className="serving-code">{t.code}</div>
                  <div className="serving-who">{t.providerName ?? t.serviceName}</div>
                  <StatusBadge status={t.status} />
                </div>
              ))}
            </div>
          )}
      </section>

      <section className="display-next">
        <h2>التالي</h2>
        {data.nextUp.length === 0
          ? <p className="display-empty">لا أحد بالانتظار حاليًا</p>
          : (
            <div className="next-list">
              {data.nextUp.map((t) => (
                <div key={t.id} className="next-item">
                  <b>{t.code}</b>
                  <span>{t.serviceName}</span>
                  <span className="next-wait">{fmtWait(t.estimatedWaitMinutes)}</span>
                </div>
              ))}
            </div>
          )}
      </section>
    </div>
  );
}

export function TicketPage({ code }: { code: string }) {
  const { data, error, loading, reload } = usePolling(
    () => api<Ticket>(`/api/public/ticket/${code}`, { auth: false }), [code], 5000,
  );
  const [cancelling, setCancelling] = useState(false);

  if (loading) return <Spinner />;
  if (error || !data) return <ErrorState message={error ?? 'التذكرة غير موجودة'} onRetry={() => void reload()} />;

  const active = ['waiting', 'called', 'in_service'].includes(data.status);
  const cancel = async () => {
    if (!window.confirm('إلغاء هذه التذكرة؟')) return;
    setCancelling(true);
    try {
      await api(`/api/public/ticket/${code}/cancel`, { method: 'POST', auth: false });
      toast('تم إلغاء التذكرة');
      await reload();
    } catch (err) {
      toast(err instanceof Error ? err.message : 'تعذّر الإلغاء', 'err');
    } finally {
      setCancelling(false);
    }
  };

  return (
    <main className="public-page">
      <div className="card ticket-track">
        <p className="eyebrow">{data.businessName}</p>
        <div className={`track-code ${data.status}`}>{data.code}</div>
        <StatusBadge status={data.status} />
        <h2>{data.customerName}</h2>
        <p className="muted">
          {data.serviceName}{data.providerName ? ` · ${data.providerName}` : ''}
          {data.kind === 'appointment' ? ` · موعد ${data.date} ${data.scheduledTime ?? ''}` : ' · زيارة مباشرة'}
        </p>

        {data.status === 'waiting' && (
          <div className="track-stats">
            <div><b>{data.position ?? '—'}</b><span>موقعك بالطابور</span></div>
            <div><b>{data.waitingAhead ?? 0}</b><span>قبلك</span></div>
            <div><b>{fmtWait(data.estimatedWaitMinutes)}</b><span>الانتظار المتوقع</span></div>
          </div>
        )}
        {data.status === 'called' && <p className="track-call">🔔 دورك الآن! تفضّل إلى {data.providerName ?? 'نقطة الخدمة'}</p>}
        {data.status === 'in_service' && <p className="track-call">أنت قيد الخدمة الآن، بالتوفيق 🌿</p>}
        {data.status === 'done' && <p className="track-call">تمت خدمتك، شكرًا لزيارتك 🌿</p>}
        {data.status === 'no_show' && <p className="track-call">سُجّلت التذكرة كعدم حضور. تواصل مع المنشأة لإعادة الحجز.</p>}
        {data.status === 'cancelled' && <p className="track-call">هذه التذكرة ملغاة.</p>}

        <QrImage value={`${window.location.origin}/ticket/${code}`} size={130} />
        {active && (
          <button className="btn danger" disabled={cancelling} onClick={() => void cancel()}>
            {cancelling ? 'جارٍ الإلغاء…' : 'إلغاء التذكرة'}
          </button>
        )}
        {data.businessSlug && (
          <button className="btn ghost" onClick={() => navigate(`/book/${data.businessSlug}`)}>حجز موعد جديد</button>
        )}
      </div>
    </main>
  );
}

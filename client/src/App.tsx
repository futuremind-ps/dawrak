import { useEffect, useState } from 'react';
import { api, getToken, navigate, setToken, type Business } from './api';
import { Spinner, Toasts } from './components';
import { BookPage, DisplayPage, Landing, TicketPage } from './public-pages';
import {
  AppointmentsPage, AuthPage, CustomersPage, Dashboard, QueueBoard,
  ReportsPage, ServicesPage, SettingsPage, StaffPage, type Session,
} from './pages';

const NAV: [string, string, string][] = [
  ['/app', '🏠', 'الرئيسية'],
  ['/app/queue', '🎟️', 'الطابور'],
  ['/app/appointments', '📅', 'المواعيد'],
  ['/app/services', '🛎️', 'الخدمات'],
  ['/app/staff', '👥', 'مقدّمو الخدمة'],
  ['/app/customers', '🧑‍🤝‍🧑', 'العملاء'],
  ['/app/reports', '📊', 'التقارير'],
  ['/app/settings', '⚙️', 'الإعدادات'],
];

export default function App() {
  const [path, setPath] = useState(window.location.pathname);
  const [session, setSession] = useState<Session | null>(null);
  const [checking, setChecking] = useState(true);
  const [menuOpen, setMenuOpen] = useState(false);

  useEffect(() => {
    const onPop = () => { setPath(window.location.pathname); setMenuOpen(false); };
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, []);

  useEffect(() => {
    if (!getToken()) { setChecking(false); return; }
    api<Session>('/api/auth/me')
      .then(setSession)
      .catch(() => setToken(null))
      .finally(() => setChecking(false));
  }, []);

  const book = path.match(/^\/book\/([a-z0-9-]+)$/);
  const display = path.match(/^\/display\/([a-z0-9-]+)$/);
  const ticket = path.match(/^\/ticket\/([A-Za-z0-9]+)$/);

  let content: React.ReactNode;
  if (path === '/') content = <Landing />;
  else if (book) content = <BookPage slug={book[1]!} />;
  else if (display) content = <DisplayPage slug={display[1]!} />;
  else if (ticket) content = <TicketPage code={ticket[1]!.toUpperCase()} />;
  else if (path === '/login' || path === '/register') {
    content = session
      ? <Spinner />
      : <AuthPage mode={path === '/login' ? 'login' : 'register'} onSession={setSession} />;
    if (session) navigate('/app');
  } else if (path.startsWith('/app')) {
    if (checking) content = <Spinner />;
    else if (!session) {
      content = <AuthPage mode="login" onSession={setSession} />;
    } else {
      const page = (() => {
        switch (path) {
          case '/app/queue': return <QueueBoard session={session} />;
          case '/app/appointments': return <AppointmentsPage />;
          case '/app/services': return <ServicesPage />;
          case '/app/staff': return <StaffPage />;
          case '/app/customers': return <CustomersPage />;
          case '/app/reports': return <ReportsPage />;
          case '/app/settings':
            return (
              <SettingsPage
                session={session}
                onBusiness={(b: Business) => setSession({ ...session, business: b })}
              />
            );
          default: return <Dashboard session={session} />;
        }
      })();
      content = (
        <div className="shell">
          <aside className={`sidebar ${menuOpen ? 'open' : ''}`}>
            <div className="logo">🎟️ دورك <span>Dawrak</span></div>
            <div className="side-biz">{session.business.name}</div>
            <nav>
              {NAV.map(([href, icon, label]) => (
                <a key={href} href={href} className={path === href ? 'active' : ''}
                  onClick={(e) => { e.preventDefault(); navigate(href); }}>
                  <span>{icon}</span> {label}
                </a>
              ))}
            </nav>
            <div className="side-foot">
              <div className="muted">{session.user.name}</div>
              <button className="btn ghost small" onClick={async () => {
                await api('/api/auth/logout', { method: 'POST', body: {} }).catch(() => undefined);
                setToken(null);
                setSession(null);
                navigate('/');
              }}>تسجيل الخروج</button>
            </div>
          </aside>
          <div className="shell-main">
            <header className="mobile-bar">
              <button className="icon-btn" onClick={() => setMenuOpen((o) => !o)} aria-label="القائمة">☰</button>
              <div className="logo">🎟️ دورك</div>
              <button className="btn primary small" onClick={() => navigate('/app/queue')}>الطابور</button>
            </header>
            {page}
          </div>
        </div>
      );
    }
  } else {
    content = (
      <main className="public-page">
        <div className="card center">
          <h1>٤٠٤</h1>
          <p>الصفحة غير موجودة</p>
          <button className="btn primary" onClick={() => navigate('/')}>الرئيسية</button>
        </div>
      </main>
    );
  }

  return (
    <>
      {content}
      <Toasts />
    </>
  );
}

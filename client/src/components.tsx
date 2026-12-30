import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import QRCode from 'qrcode';
import { STATUS_AR, type Ticket } from './api';

export function usePolling<T>(fn: () => Promise<T>, deps: unknown[], intervalMs = 5000) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const fnRef = useRef(fn);
  fnRef.current = fn;
  const reload = useCallback(async () => {
    try {
      setData(await fnRef.current());
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'حدث خطأ');
    } finally {
      setLoading(false);
    }
  }, []);
  useEffect(() => {
    setLoading(true);
    void reload();
    if (intervalMs <= 0) return undefined;
    const id = setInterval(() => void reload(), intervalMs);
    return () => clearInterval(id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [...deps, intervalMs, reload]);
  return { data, error, loading, reload, setData };
}

let toastListener: ((msg: string, kind: 'ok' | 'err') => void) | null = null;
export function toast(msg: string, kind: 'ok' | 'err' = 'ok'): void {
  toastListener?.(msg, kind);
}

export function Toasts() {
  const [items, setItems] = useState<{ id: number; msg: string; kind: string }[]>([]);
  useEffect(() => {
    toastListener = (msg, kind) => {
      const id = Date.now() + Math.random();
      setItems((prev) => [...prev, { id, msg, kind }]);
      setTimeout(() => setItems((prev) => prev.filter((i) => i.id !== id)), 3800);
    };
    return () => { toastListener = null; };
  }, []);
  return (
    <div className="toasts" aria-live="polite">
      {items.map((i) => <div key={i.id} className={`toast ${i.kind}`}>{i.msg}</div>)}
    </div>
  );
}

export function Spinner({ label = 'جارٍ التحميل…' }: { label?: string }) {
  return <div className="state"><div className="spinner" /><p>{label}</p></div>;
}

export function EmptyState({ title, hint, children }: { title: string; hint?: string; children?: ReactNode }) {
  return (
    <div className="state empty">
      <div className="empty-ticket">🎟️</div>
      <h3>{title}</h3>
      {hint && <p>{hint}</p>}
      {children}
    </div>
  );
}

export function ErrorState({ message, onRetry }: { message: string; onRetry?: () => void }) {
  return (
    <div className="state error">
      <h3>حدث خطأ</h3>
      <p>{message}</p>
      {onRetry && <button className="btn" onClick={onRetry}>إعادة المحاولة</button>}
    </div>
  );
}

export function StatusBadge({ status }: { status: string }) {
  return <span className={`badge st-${status}`}>{STATUS_AR[status] ?? status}</span>;
}

export function TicketStub({ ticket, big = false }: { ticket: Ticket; big?: boolean }) {
  return (
    <div className={`stub ${big ? 'stub-big' : ''}`} style={{ '--svc': ticket.serviceColor } as React.CSSProperties}>
      <div className="stub-code">{ticket.code}</div>
      <div className="stub-meta">
        <strong>{ticket.customerName}</strong>
        <span>{ticket.serviceName}{ticket.providerName ? ` · ${ticket.providerName}` : ''}</span>
        <span className="stub-sub">
          {ticket.kind === 'appointment' ? `موعد ${ticket.scheduledTime ?? ''}` : 'زيارة مباشرة'}
          {ticket.priority ? ' · أولوية ⭐' : ''}
        </span>
      </div>
      <StatusBadge status={ticket.status} />
    </div>
  );
}

export function QrImage({ value, size = 160 }: { value: string; size?: number }) {
  const [src, setSrc] = useState('');
  useEffect(() => {
    QRCode.toDataURL(value, { width: size * 2, margin: 1, color: { dark: '#0b3b39', light: '#ffffff' } })
      .then(setSrc)
      .catch(() => setSrc(''));
  }, [value, size]);
  if (!src) return <div className="qr-placeholder" style={{ width: size, height: size }} />;
  return <img className="qr" src={src} alt="رمز QR لتتبع التذكرة" width={size} height={size} />;
}

export function Modal({ title, onClose, children }: { title: string; onClose: () => void; children: ReactNode }) {
  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal" onClick={(e) => e.stopPropagation()} role="dialog" aria-label={title}>
        <div className="modal-head">
          <h3>{title}</h3>
          <button className="icon-btn" onClick={onClose} aria-label="إغلاق">✕</button>
        </div>
        {children}
      </div>
    </div>
  );
}

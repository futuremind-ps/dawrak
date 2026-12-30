export interface Business {
  id: number; name: string; slug: string; timezone: string;
  slotMinutes: number; maxAdvanceDays: number; queuePrefix: string;
  workingHours: Record<string, { open: string; close: string; closed: boolean }>;
}
export interface Service {
  id: number; nameAr: string; nameEn: string; durationMinutes: number; color: string; active: boolean;
}
export interface Provider {
  id: number; name: string; title: string; dailyCapacity: number | null; active: boolean; serviceIds: number[];
}
export interface Ticket {
  id: number; code: string; trackingCode: string; kind: 'appointment' | 'walkin';
  serviceId: number; serviceName: string; serviceColor: string;
  providerId: number | null; providerName: string | null;
  customerName: string; phone: string; date: string; scheduledTime: string | null;
  seq: number; status: string; priority: boolean; notes: string; calledCount: number;
  position?: number | null; estimatedWaitMinutes?: number | null;
  businessName?: string; businessSlug?: string; waitingAhead?: number;
}
export interface User { id: number; name: string; email: string }

const TOKEN_KEY = 'dawrak-token';
export const getToken = () => localStorage.getItem(TOKEN_KEY);
export const setToken = (t: string | null) => {
  if (t) localStorage.setItem(TOKEN_KEY, t);
  else localStorage.removeItem(TOKEN_KEY);
};

export class ApiError extends Error {
  constructor(public status: number, message: string) { super(message); }
}

export async function api<T>(path: string, options: { method?: string; body?: unknown; auth?: boolean } = {}): Promise<T> {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (options.auth !== false) {
    const token = getToken();
    if (token) headers.Authorization = `Bearer ${token}`;
  }
  const res = await fetch(path, {
    method: options.method ?? 'GET',
    headers,
    body: options.body === undefined ? undefined : JSON.stringify(options.body),
  });
  const data = (await res.json().catch(() => ({}))) as { error?: string };
  if (!res.ok) throw new ApiError(res.status, data.error ?? 'حدث خطأ غير متوقع');
  return data as T;
}

export const STATUS_AR: Record<string, string> = {
  waiting: 'بالانتظار', called: 'تم النداء', in_service: 'قيد الخدمة',
  done: 'انتهى', no_show: 'لم يحضر', cancelled: 'ملغي',
};

export function navigate(path: string): void {
  window.history.pushState({}, '', path);
  window.dispatchEvent(new PopStateEvent('popstate'));
  window.scrollTo(0, 0);
}

export function fmtWait(minutes: number | null | undefined): string {
  if (minutes === null || minutes === undefined) return '—';
  if (minutes <= 1) return 'الآن تقريبًا';
  if (minutes < 60) return `~${minutes} دقيقة`;
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return m ? `~${h} ساعة و${m} دقيقة` : `~${h} ساعة`;
}

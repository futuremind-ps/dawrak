<div align="center">

# 🎟️ دورك · Dawrak

### The Arabic-first smart queue & appointment system.
### No more waiting rooms.

[![CI](https://github.com/futuremind-ps/dawrak/actions/workflows/ci.yml/badge.svg)](https://github.com/futuremind-ps/dawrak/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-0d9488.svg)](LICENSE)
[![Arabic-first](https://img.shields.io/badge/Arabic--first-RTL-0b3b39.svg)](#)
[![No external services](https://img.shields.io/badge/runs%20offline%20of%20clouds-self--hosted-2ee6c8.svg)](#quick-start)

**[العربية](README.ar.md)** · English

</div>

Clinics, barbers, service centers, municipalities and repair shops across the Arab world still run on paper tickets and shouting names across a crowded room. **Dawrak** replaces that with live queues, appointment booking, a public TV display board that announces tickets in Arabic, QR ticket tracking for customers, and wait-time prediction learned from actual service durations.

## ✨ Features

- 📅 **Public booking page** at `/book/:slug` — no account needed. Customers pick a service, a provider (or "any available"), a date, and a genuinely available slot computed from working hours, service duration, existing bookings and daily capacity. Double-booking is rejected inside a database transaction.
- 🎟️ **Live queue board** for staff — today's queue in fair order (appointments and walk-ins interleaved by effective time, priority flag for urgent/elderly), with `waiting → called → in_service → done / no_show / cancelled` transitions, call-next (globally or per provider), recall, and full timestamps.
- ⏱️ **Wait-time prediction** — estimates from a rolling average of *actual* completed service durations per service/provider (nominal duration as fallback), simulated across parallel counters. Shown on the staff board, the TV display and the customer's phone.
- 📺 **Public display board** at `/display/:slug` — TV-friendly big numerals, now-serving per provider, next-up list with estimates, live clock, and **Arabic voice announcements** via the Web Speech API (`ar-EG`/`ar-SA` voice fallback) with a mute toggle.
- 📱 **Customer ticket tracking** at `/ticket/:code` — position, people ahead, estimated wait, live status via polling, self-cancellation, and a QR code for every ticket.
- 🚶 **Walk-in tickets** issued instantly by staff, with QR handoff.
- 🛎️ **Services & providers** — Arabic/English names, durations, colors, which services each provider offers, optional daily capacity.
- 👥 **Customers** derived automatically from bookings (phone as identity): visit history, served/no-show counts, search.
- 📊 **Dashboard & reports** — today's KPIs (booked, walk-ins, served, no-show rate, average wait/service), peak-hours chart, per-provider stats, 14-day volume, CSV export with UTF-8 BOM for Excel.
- 🔔 **Notifications** — channel abstraction with an implemented in-app log channel; automatic entries on booking confirmed / called / completed / cancelled, plus reminder-due computation and a one-click reminder run. WhatsApp/SMS channels are pluggable but **not wired in v0.1** (see Limitations).
- 🔐 **Auth & isolation** — scrypt password hashing, HS256 signed tokens, every query scoped by `business_id`.
- 📲 **PWA** — installable, Arabic RTL throughout, responsive with mobile navigation.
- 🧾 **Audit log** of queue and admin actions.

## 🚀 Quick start

Requirements: Node.js ≥ 22.5 (uses the built-in `node:sqlite`; developed on Node 24).

```bash
git clone https://github.com/futuremind-ps/dawrak.git
cd dawrak
npm install
npm run dev        # API on :4000, web on http://localhost:5173
```

On first run an Arabic demo clinic (**عيادة الشفاء**, slug `shifa`) is seeded with services, three providers and a live mixed queue.

| | |
|---|---|
| Demo login | `demo@dawrak.app` / `demo1234` *(demo only — change/remove in production)* |
| Public booking | http://localhost:5173/book/shifa |
| TV display | http://localhost:5173/display/shifa |

Production:

```bash
npm run build
JWT_SECRET="a-long-random-secret" npm start   # serves API + client on :4000
```

Docker:

```bash
docker compose up --build
```

Environment variables are documented in [`.env.example`](.env.example): `PORT`, `DATABASE_PATH`, `JWT_SECRET`, `SEED_DEMO` (`0` disables demo seeding).

## 🏗️ Architecture

```
client/   React 19 + Vite + TypeScript (strict), Arabic-first RTL, PWA
server/   Express 4 + TypeScript (strict)
          src/domain.ts        pure logic: slots, fair ordering, wait prediction, codes
          src/app.ts           REST API, business-scoped queries, transactions
          src/db.ts            SQLite (node:sqlite), WAL, foreign keys, migrations
          src/auth.ts          scrypt + HS256 tokens
          src/notifications.ts channel abstraction (log channel implemented)
          src/seed.ts          idempotent Arabic demo clinic
server/tests/  node:test — domain unit tests + full API integration tests
```

Money is not involved; times are stored as local `HH:MM` + `YYYY-MM-DD` in the business timezone, timestamps in UTC.

### Fair queue ordering

Priority tickets go first. Everyone else is ordered by *effective time*: an appointment's scheduled time, or a walk-in's arrival time. A walk-in who arrived at 10:05 is served before a 10:30 appointment; a 10:00 appointment is never pushed behind walk-ins who arrived after 10:00.

### API overview

| Area | Endpoints |
|---|---|
| Auth | `POST /api/auth/register` · `login` · `logout`, `GET /api/auth/me` |
| Business | `GET/PUT /api/business` |
| Catalogue | `GET/POST/PUT/DELETE /api/services`, `/api/providers` |
| Public | `GET /api/public/:slug`, `GET /api/public/:slug/slots`, `POST /api/public/:slug/book`, `GET /api/public/:slug/display`, `GET /api/public/ticket/:code`, `POST /api/public/ticket/:code/cancel` |
| Queue | `GET /api/queue/today`, `POST /api/queue/walkin`, `POST /api/queue/call-next`, `POST /api/tickets/:id/action` |
| Appointments | `GET/POST /api/appointments` |
| Insights | `GET /api/customers`, `GET /api/reports/summary`, `GET /api/reports/export.csv`, `GET /api/notifications`, `GET /api/notifications/reminders-due`, `POST /api/notifications/reminders/run`, `GET /api/audit` |

## 🧪 Tests

```bash
npm run typecheck   # strict, server + client
npm test            # 35 tests: slot computation, fairness, wait prediction,
                    # codes, auth, isolation, booking/double-booking,
                    # call-next flow, tracking, display, reports/CSV
npm run build
```

## 🗺️ Roadmap

- WhatsApp/SMS notification channels (provider integrations)
- Multi-branch businesses and staff roles/permissions
- Recurring appointments and provider breaks/vacations
- WebSocket live updates (polling today)
- Printed ticket support and kiosk mode
- English UI toggle

## ⚠️ Honest limitations (v0.1)

- One business per user account; no staff roles yet.
- WhatsApp/SMS notifications are **not wired** — the log channel records every notification in-app; adding a provider channel is a small, documented extension point.
- Live updates use polling (4–5s), not WebSockets.
- Voice announcements depend on the display device having an Arabic TTS voice; otherwise the browser default voice is used.
- Auth token is stored in `localStorage`; serve over HTTPS in production.
- Working hours are per weekday; holidays/breaks are not modeled yet.

## 🤝 Contributing

Issues and pull requests are welcome — see [CONTRIBUTING.md](CONTRIBUTING.md). Arabic and English both work.

## 📄 License

MIT © FutureMind Technologies — see [LICENSE](LICENSE).

<div align="center">

**دورك — لأن وقت الناس له قيمة.**
Built with 🌿 by [FutureMind Technologies](https://futuremind.ps)

</div>

import type { DB } from './db.js';

/**
 * Notification channel abstraction.
 *
 * The `log` channel is implemented: every notification is recorded in the
 * notifications table and visible in the dashboard. WhatsApp/SMS channels are
 * intentionally NOT wired in v0.1 — add a channel here (e.g. using the
 * WhatsApp Business API or an SMS gateway) and register it in `channels`;
 * callers use `notify()` and never talk to a provider directly.
 */
export interface NotificationInput {
  businessId: number;
  ticketId: number | null;
  type: 'booking_confirmed' | 'called' | 'reminder' | 'completed' | 'cancelled';
  recipient: string;
  message: string;
}

export interface NotificationChannel {
  name: string;
  send(db: DB, input: NotificationInput): void;
}

export const logChannel: NotificationChannel = {
  name: 'log',
  send(db, input) {
    db.prepare(
      'INSERT INTO notifications (business_id, ticket_id, channel, type, recipient, message) VALUES (?,?,?,?,?,?)',
    ).run(input.businessId, input.ticketId, 'log', input.type, input.recipient, input.message);
  },
};

// Register additional channels here when a provider is configured, e.g.:
// export const whatsappChannel: NotificationChannel = { name: 'whatsapp', send() { /* not wired in v0.1 */ } };
export const channels: NotificationChannel[] = [logChannel];

export function notify(db: DB, input: NotificationInput): void {
  for (const channel of channels) channel.send(db, input);
}

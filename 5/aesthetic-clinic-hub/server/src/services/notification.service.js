import { ROLES } from '../constants/domain.js';
import { Clinic, Doctor, Notification, User } from '../models/index.js';
import { newId } from '../models/helpers.js';
import { logger } from '../utils/logger.js';
import { plain } from './views.js';

/**
 * In-app notifications (the header bell). Appointment events are written
 * here after the appointment change has been saved. Each notification has an
 * eventKey ("<appointment>:<event>:<revision>") that is unique per
 * recipient, so retrying a request — or repeating a write — never notifies
 * anyone twice. Delivery is in-app only: no SMS, e-mail or push provider is
 * configured.
 */

/** Clinic-side recipients: the clinic's staff accounts and the treating doctor (when they have an account). */
export async function clinicRecipients({ clinicId, doctorId }) {
  const [staff, doctor, clinic] = await Promise.all([
    User.find({ role: ROLES.CLINIC, clinicId, status: 'active' }).select('_id').lean(),
    doctorId ? Doctor.findById(doctorId).select('userId').lean() : null,
    Clinic.findById(clinicId).select('ownerId').lean(),
  ]);
  const staffIds = [...new Set([...staff.map((user) => user._id), clinic?.ownerId].filter(Boolean))];
  return { staffIds, doctorUserId: doctor?.userId ?? null };
}

/**
 * Writes notifications idempotently. `items`: [{ userId, event, title, body,
 * link, appointmentId, revision }]. Never throws: the appointment change has
 * already been committed, so a failed notification is logged, not reported
 * as a failed booking.
 */
export async function notify(items) {
  const unique = new Map();
  items
    .filter((item) => item.userId)
    .forEach((item) => unique.set(`${item.userId}|${item.appointmentId}:${item.event}:${item.revision}`, item));
  await Promise.all(
    [...unique.values()].map(async (item) => {
      const eventKey = `${item.appointmentId}:${item.event}:${item.revision}`;
      try {
        await Notification.updateOne(
          { userId: item.userId, eventKey },
          {
            $setOnInsert: {
              _id: newId('ntf'),
              userId: item.userId,
              type: 'appointment',
              title: item.title,
              body: item.body ?? '',
              link: item.link ?? null,
              read: false,
              appointmentId: item.appointmentId,
              event: item.event,
              eventKey,
            },
          },
          { upsert: true },
        );
      } catch (error) {
        // A concurrent identical write wins the unique (userId, eventKey) index: the notification exists, which is the goal.
        if (error?.code !== 11000) logger.error('notification not stored', { event: item.event, appointmentId: item.appointmentId, error: error.message });
      }
    }),
  );
}

/** GET /me/notifications — the newest eight, like the header menu in mock mode. */
export async function listNotifications(userId, { limit = 8 } = {}) {
  const rows = await Notification.find({ userId }).sort({ createdAt: -1, _id: -1 }).limit(limit).lean();
  return rows.map((row) => {
    const { eventKey: _eventKey, ...view } = plain(row);
    return view;
  });
}

/** PATCH /me/notifications/read */
export async function markAllRead(userId) {
  const { modifiedCount } = await Notification.updateMany({ userId, read: false }, { $set: { read: true } });
  return { ok: true, updated: modifiedCount };
}

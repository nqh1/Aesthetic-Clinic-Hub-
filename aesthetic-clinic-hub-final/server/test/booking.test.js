import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, describe, it } from 'node:test';
import { Appointment, ClinicService, DoctorLeave, Notification, User } from '../src/models/index.js';
import { auditReservations } from '../src/services/slotLock.js';
import { setNow } from '../src/utils/clock.js';
import { addDays, dayOfWeek, todayKey, toScheduledAt } from '../src/utils/time.js';
import { signIn, startTestServer } from './helpers.js';

/**
 * Booking engine end to end (FR-5, FR-6): HTTP → Express → services →
 * MongoDB, against a freshly seeded "<db>_test" database. Dates are chosen
 * weeks ahead so seeded appointments never interfere; the clock is pinned
 * only where a test is about "now" (lead time, time zone, visit day).
 */
let ctx;
let api;
const cookies = {};

const TARIQ = 'doc-tariq-al-khatib'; // Sun/Mon/Wed/Thu/Sat 12:00–21:00 at DermaArt
const REEM = 'doc-reem-al-saud';
const BOTOX = 'cs-dermaart-botox'; // 30 min — Reem, Lama, Tariq
const MORPHEUS = 'cs-dermaart-morpheus8'; // 60 min — Mona, Tariq

/** The first given weekday at least `minAhead` days from today (Riyadh). */
function weekday(dow, minAhead) {
  let key = addDays(todayKey(), minAhead);
  while (dayOfWeek(key) !== dow) key = addDays(key, 1);
  return key;
}
const SUNDAYS = Array.from({ length: 12 }, (_, i) => weekday(0, 56 + i * 7));
const key = () => `test-${randomUUID()}`;

const book = (cookie, { service = BOTOX, doctorId = 'any', dateKey, slot, idempotencyKey = key(), clinicId = 'dermaart', ...extra }) =>
  api('/api/appointments', { method: 'POST', cookie, body: { clinicId, clinicServiceId: service, doctorId, dateKey, slot, idempotencyKey, ...extra } });

const slots = async ({ service = BOTOX, doctorId = 'any', date, clinicId = 'dermaart' }) => {
  const result = await api(`/api/availability/slots?clinicId=${clinicId}&clinicServiceId=${service}&doctorId=${doctorId}&date=${date}`);
  assert.equal(result.status, 200, result.text);
  return Object.fromEntries(result.body.data.map((item) => [item.slot, item.status]));
};

const setStatus = (cookie, id, status, reason) => api(`/api/appointments/${id}/status`, { method: 'PATCH', cookie, body: { status, ...(reason ? { reason } : {}) } });

before(async () => {
  ctx = await startTestServer();
  api = ctx.api;
  const patients = await User.find({ role: 'patient', status: 'active' }).sort({ _id: 1 }).select('email').lean();
  cookies.patients = await Promise.all(patients.slice(0, 10).map((user) => signIn(api, user.email)));
  [cookies.sara, cookies.nouf] = await Promise.all([signIn(api, 'sara@demo.sa'), signIn(api, 'nouf.b@mail.sa')]);
  cookies.manager = await signIn(api, 'manager@dermaart.sa', { portal: 'clinic' });
  cookies.otherManager = await signIn(api, 'ops@lauraskin.sa', { portal: 'clinic' });
  cookies.admin = await signIn(api, 'admin@aestheticclinichub.sa', { portal: 'clinic' });
  cookies.tariq = await signIn(api, 'tariq.k@dermaart.sa', { portal: 'practitioner' });
  cookies.reem = await signIn(api, 'reem.alsaud@dermaart.sa', { portal: 'practitioner' });
});
after(async () => {
  setNow(null);
  await ctx?.stop();
});

describe('availability (from real schedules, leave and bookings)', () => {
  it('offers only times that fit the doctor’s working block and the clinic’s hours', async () => {
    const day = await slots({ doctorId: TARIQ, date: SUNDAYS[0] });
    // 12:00–21:00 block, 30-minute visit: 21:15 would end after 21:00; 09:00–11:30 start before the block.
    assert.deepEqual(Object.keys(day), ['12:15', '13:00', '14:00', '15:30', '16:45', '17:30', '18:00', '19:15', '20:30']);
    assert.ok(Object.values(day).every((status) => status === 'available'));
    const longer = await slots({ service: MORPHEUS, doctorId: TARIQ, date: SUNDAYS[0] });
    assert.ok(!('20:30' in longer), 'a 60-minute visit at 20:30 would end after the block');
  });

  it('returns an empty day (not an error) when nothing can be offered', async () => {
    const friday = weekday(5, 60); // DermaArt is closed on Fridays
    const tuesday = weekday(2, 60); // Dr. Tariq does not work on Tuesdays
    assert.deepEqual(await slots({ date: friday }), {});
    assert.deepEqual(await slots({ doctorId: TARIQ, date: tuesday }), {});
    assert.deepEqual(await slots({ date: addDays(todayKey(), -3) }), {}, 'past dates offer nothing');
  });

  it('rejects malformed dates and unknown records clearly', async () => {
    const bad = await api(`/api/availability/slots?clinicId=dermaart&clinicServiceId=${BOTOX}&date=2026-13-40`);
    assert.equal(bad.status, 400);
    assert.ok(bad.body.errors.date);
    assert.equal((await api(`/api/availability/slots?clinicId=nope&clinicServiceId=${BOTOX}&date=${SUNDAYS[0]}`)).status, 404);
    assert.equal((await api(`/api/availability/slots?clinicId=dermaart&clinicServiceId=nope&date=${SUNDAYS[0]}`)).status, 404);
    const mismatch = await api(`/api/availability/slots?clinicId=dermaart&clinicServiceId=${BOTOX}&doctorId=doc-mona-al-husseini&date=${SUNDAYS[0]}`);
    assert.equal(mismatch.status, 400);
    assert.ok(mismatch.body.errors.doctorId);
  });

  it('removes days the doctor is on leave', async () => {
    const leave = await DoctorLeave.create({ doctorId: TARIQ, startDate: SUNDAYS[1], endDate: SUNDAYS[1], reason: 'Conference' });
    try {
      assert.deepEqual(await slots({ doctorId: TARIQ, date: SUNDAYS[1] }), {});
      assert.ok(Object.keys(await slots({ doctorId: TARIQ, date: SUNDAYS[2] })).length > 0, 'other days are unaffected');
    } finally {
      await leave.deleteOne();
    }
  });

  it('builds the month calendar and closes past days', async () => {
    const [year, month] = todayKey().split('-').map(Number);
    const result = await api(`/api/availability?clinicId=dermaart&clinicServiceId=${BOTOX}&year=${year}&month=${month - 1}`);
    assert.equal(result.status, 200);
    const cells = result.body.data;
    assert.equal(cells.length % 7, 0);
    assert.ok(cells.filter((cell) => cell.key < todayKey()).every((cell) => cell.status === 'closed'));
    assert.ok(cells.filter((cell) => !cell.inMonth).every((cell) => cell.status === 'closed'));
    assert.ok(cells.filter((cell) => cell.inMonth && dayOfWeek(cell.key) === 5).every((cell) => cell.status === 'closed'), 'Fridays are closed');
  });

  it('applies the 30-minute lead time and Riyadh day boundaries', async () => {
    const day = SUNDAYS[3];
    try {
      setNow(toScheduledAt(day, '11:50')); // 11:50 Riyadh: 12:15 starts within 30 minutes
      let today = await slots({ doctorId: TARIQ, date: day });
      assert.equal(today['12:15'], 'booked');
      assert.equal(today['13:00'], 'available');
      // 00:30 Riyadh on `day` is still the previous day in UTC: `day` is already "today", the UTC date is the past.
      setNow(toScheduledAt(day, '00:30'));
      today = await slots({ doctorId: TARIQ, date: day });
      assert.equal(today['12:15'], 'available');
      assert.deepEqual(await slots({ doctorId: TARIQ, date: addDays(day, -1) }), {});
    } finally {
      setNow(null);
    }
  });

  it('marks times held by requests as reserved, confirmed visits as booked, and frees cancelled ones', async () => {
    const day = SUNDAYS[4];
    const booking = await book(cookies.sara, { doctorId: TARIQ, dateKey: day, slot: '13:00' });
    assert.equal(booking.status, 201);
    assert.equal((await slots({ doctorId: TARIQ, date: day }))['13:00'], 'reserved');
    assert.equal((await setStatus(cookies.manager, booking.body.data.id, 'confirmed')).status, 200);
    assert.equal((await slots({ doctorId: TARIQ, date: day }))['13:00'], 'booked');
    assert.equal((await api(`/api/appointments/${booking.body.data.id}/cancel`, { method: 'PATCH', cookie: cookies.sara, body: { reason: 'Travelling' } })).status, 200);
    assert.equal((await slots({ doctorId: TARIQ, date: day }))['13:00'], 'available');
  });
});

describe('booking (FR-5)', () => {
  it('creates a pending booking from database values, never from the request', async () => {
    const nouf = await User.findOne({ email: 'nouf.b@mail.sa' }).lean();
    const result = await book(cookies.sara, {
      doctorId: TARIQ,
      dateKey: SUNDAYS[5],
      slot: '12:15',
      priceCharged: 1,
      status: 'confirmed',
      durationMinutes: 999,
      userId: nouf._id,
      patientNotes: 'First visit',
      preferences: { privateSuite: true },
    });
    assert.equal(result.status, 201, result.text);
    const appointment = result.body.data;
    assert.equal(appointment.status, 'pending', 'GP1 FR-5: created as Pending');
    assert.equal(appointment.priceCharged, 1200);
    assert.equal(appointment.vatAmount, 157);
    assert.equal(appointment.durationMinutes, 30);
    assert.equal(appointment.userId, 'usr-sara-al-muqrin');
    assert.equal(appointment.doctor.id, TARIQ);
    assert.equal(appointment.suite, 'Private VIP Suite');
    assert.equal(appointment.dateKey, SUNDAYS[5]);
    assert.equal(appointment.slot, '12:15');
    for (const hidden of ['idempotencyKey', 'revision', 'holdsSlot', 'createdBy']) assert.ok(!(hidden in appointment), `${hidden} is internal`);
    // Persisted and retrievable later.
    const reread = await api(`/api/appointments/${appointment.id}`, { cookie: cookies.sara });
    assert.equal(reread.status, 200);
    assert.equal(reread.body.data.status, 'pending');
    const upcoming = await api('/api/me/appointments?scope=upcoming', { cookie: cookies.sara });
    assert.ok(upcoming.body.data.some((item) => item.id === appointment.id));
    const stored = await Appointment.findById(appointment.id).lean();
    assert.equal(stored.holdsSlot, true);
    assert.equal(stored.source, 'patient');
  });

  it('requires a signed-in patient (or the clinic’s own staff)', async () => {
    const body = { dateKey: SUNDAYS[5], slot: '14:00' };
    assert.equal((await book(null, body)).status, 401);
    assert.equal((await book(cookies.tariq, body)).status, 403);
    assert.equal((await book(cookies.admin, body)).status, 403);
    assert.equal((await book(cookies.otherManager, { ...body, userId: 'usr-sara-al-muqrin' })).status, 403);
  });

  it('validates clinic, listing, doctor, date and time against the database', async () => {
    const day = SUNDAYS[5];
    assert.equal((await book(cookies.sara, { clinicId: 'no-such-clinic', dateKey: day, slot: '14:00' })).status, 404);
    assert.equal((await book(cookies.sara, { clinicId: 'lumina-dermatology', dateKey: day, slot: '14:00' })).status, 404, 'FR-3: unverified clinics take no bookings');
    assert.equal((await book(cookies.sara, { service: 'cs-no-such-listing', dateKey: day, slot: '14:00' })).status, 404);
    const otherClinic = await ClinicService.findOne({ clinicId: { $ne: 'dermaart' } }).lean();
    assert.equal((await book(cookies.sara, { service: otherClinic._id, dateKey: day, slot: '14:00' })).status, 404, 'a listing of another clinic');
    const mismatch = await book(cookies.sara, { doctorId: 'doc-mona-al-husseini', dateKey: day, slot: '14:00' });
    assert.equal(mismatch.status, 400);
    assert.ok(mismatch.body.errors.doctorId);
    assert.equal((await book(cookies.sara, { doctorId: 'doc-ghost', dateKey: day, slot: '14:00' })).status, 400);
    const offGrid = await book(cookies.sara, { dateKey: day, slot: '09:30' });
    assert.equal(offGrid.status, 400);
    assert.ok(offGrid.body.errors.slot);
    assert.equal((await book(cookies.sara, { dateKey: addDays(todayKey(), -1), slot: '14:00' })).status, 400);
    assert.equal((await book(cookies.sara, { dateKey: day, slot: '14:00', idempotencyKey: 'x' })).status, 400);
    await ClinicService.updateOne({ _id: BOTOX }, { isAvailable: false });
    try {
      assert.equal((await book(cookies.sara, { dateKey: day, slot: '14:00' })).status, 400, 'paused listing');
    } finally {
      await ClinicService.updateOne({ _id: BOTOX }, { isAvailable: true });
    }
    // Outside the doctor's hours: the time is not offered, so it cannot be booked.
    assert.equal((await book(cookies.sara, { doctorId: TARIQ, dateKey: day, slot: '10:00' })).status, 409);
  });

  it('rejects overlapping visits of different lengths for the same doctor', async () => {
    const day = SUNDAYS[6];
    assert.equal((await book(cookies.sara, { service: MORPHEUS, doctorId: TARIQ, dateKey: day, slot: '12:15' })).status, 201); // 12:15–13:15
    const overlap = await book(cookies.nouf, { service: BOTOX, doctorId: TARIQ, dateKey: day, slot: '13:00' }); // 13:00–13:30
    assert.equal(overlap.status, 409);
    assert.equal(overlap.body.code, 'SLOT_TAKEN');
    assert.equal(overlap.body.message, 'Selected time slot is no longer available.');
    assert.equal((await book(cookies.nouf, { service: BOTOX, doctorId: TARIQ, dateKey: day, slot: '14:00' })).status, 201);
  });

  it('lets exactly one of many simultaneous requests take a time', async () => {
    const day = SUNDAYS[7];
    const results = await Promise.all(cookies.patients.map((cookie) => book(cookie, { doctorId: TARIQ, dateKey: day, slot: '15:30' })));
    assert.equal(results.filter((r) => r.status === 201).length, 1, results.map((r) => r.status).join(','));
    assert.equal(results.filter((r) => r.status === 409).length, cookies.patients.length - 1);
    assert.equal(await Appointment.countDocuments({ doctorId: TARIQ, scheduledAt: toScheduledAt(day, '15:30'), holdsSlot: true }), 1);
    assert.deepEqual(await auditReservations(), []);
  });

  it('keeps simultaneous overlapping requests with different start times apart', async () => {
    for (const day of SUNDAYS.slice(8, 12)) {
      // 60 minutes at 16:45 (until 17:45) races 30 minutes at 17:30.
      const [long, short] = await Promise.all([
        book(cookies.patients[0], { service: MORPHEUS, doctorId: TARIQ, dateKey: day, slot: '16:45' }),
        book(cookies.patients[1], { service: BOTOX, doctorId: TARIQ, dateKey: day, slot: '17:30' }),
      ]);
      assert.deepEqual([long.status, short.status].sort(), [201, 409], `${day}: ${long.status}/${short.status}`);
    }
    assert.deepEqual(await auditReservations(), []);
  });

  it('treats a repeated submission as the same booking', async () => {
    const day = SUNDAYS[6];
    const idempotencyKey = key();
    const first = await book(cookies.sara, { doctorId: REEM, dateKey: day, slot: '15:30', idempotencyKey });
    const again = await book(cookies.sara, { doctorId: REEM, dateKey: day, slot: '15:30', idempotencyKey });
    assert.equal(first.status, 201);
    assert.equal(again.status, 200);
    assert.equal(again.body.data.id, first.body.data.id);
    const changed = await book(cookies.sara, { doctorId: REEM, dateKey: day, slot: '16:45', idempotencyKey });
    assert.equal(changed.status, 409, 'same key, different details');
    // Five identical submissions at once (double-click, flaky network) create one booking.
    const burstKey = key();
    const burst = await Promise.all(Array.from({ length: 5 }, () => book(cookies.nouf, { doctorId: REEM, dateKey: day, slot: '18:00', idempotencyKey: burstKey })));
    assert.ok(burst.every((r) => [200, 201].includes(r.status)), burst.map((r) => r.status).join(','));
    assert.equal(new Set(burst.map((r) => r.body.data.id)).size, 1);
    assert.equal(await Appointment.countDocuments({ idempotencyKey: burstKey }), 1);
  });

  it('lets clinic staff book for a registered patient (confirmed at once)', async () => {
    const nouf = await User.findOne({ email: 'nouf.b@mail.sa' }).lean();
    const result = await book(cookies.manager, { doctorId: REEM, dateKey: SUNDAYS[7], slot: '19:15', userId: nouf._id });
    assert.equal(result.status, 201, result.text);
    assert.equal(result.body.data.status, 'confirmed');
    assert.equal(result.body.data.userId, nouf._id);
    assert.equal(result.body.data.source, 'clinic');
    const notStaffPatient = await book(cookies.manager, { doctorId: REEM, dateKey: SUNDAYS[7], slot: '20:30', userId: 'usr-lina-al-shammari' });
    assert.equal(notStaffPatient.status, 400);
    const patients = await api('/api/clinics/dermaart/patients', { cookie: cookies.manager });
    assert.equal(patients.status, 200);
    assert.ok(patients.body.data.items.every((item) => Object.keys(item).sort().join() === 'email,id,name,phone'));
    assert.equal((await api('/api/clinics/dermaart/patients', { cookie: cookies.otherManager })).status, 403);
  });
});

describe('appointment lifecycle (FR-6)', () => {
  const notificationsFor = (appointmentId, event) => Notification.find({ appointmentId, event }).lean();

  it('clinic accepts or declines requests; the patient is notified exactly once', async () => {
    const day = weekday(1, 140); // a Monday
    const request = (await book(cookies.sara, { doctorId: REEM, dateKey: day, slot: '12:15' })).body.data;
    const received = await notificationsFor(request.id, 'booking_received');
    assert.deepEqual(received.map((n) => n.userId).sort(), ['usr-lina-al-shammari', 'usr-reem-al-saud'], 'clinic staff and the treating doctor');
    assert.equal((await notificationsFor(request.id, 'booking_requested'))[0].userId, 'usr-sara-al-muqrin');

    const accepted = await setStatus(cookies.manager, request.id, 'confirmed');
    assert.equal(accepted.status, 200);
    assert.equal(accepted.body.data.status, 'confirmed');
    assert.equal(accepted.body.data.decision, 'accepted');
    assert.equal((await setStatus(cookies.manager, request.id, 'confirmed')).status, 200, 'repeating is harmless');
    const confirmations = await notificationsFor(request.id, 'appointment_confirmed');
    assert.equal(confirmations.length, 1);
    assert.equal(confirmations[0].userId, 'usr-sara-al-muqrin');
    assert.equal(confirmations[0].read, false);

    const second = (await book(cookies.nouf, { doctorId: REEM, dateKey: day, slot: '14:00' })).body.data;
    const declined = await setStatus(cookies.reem, second.id, 'cancelled', 'Dr. Reem is fully booked that afternoon.');
    assert.equal(declined.status, 200);
    assert.equal(declined.body.data.status, 'cancelled');
    assert.equal(declined.body.data.decision, 'declined');
    assert.equal(declined.body.data.cancelledBy, 'clinic');
    assert.equal((await slots({ doctorId: REEM, date: day }))['14:00'], 'available', 'declining releases the time');
    const declineNotes = await notificationsFor(second.id, 'appointment_declined');
    assert.equal(declineNotes.length, 1);
    assert.equal(declineNotes[0].body, 'Dr. Reem is fully booked that afternoon.');
  });

  it('patients reschedule and cancel their own upcoming bookings; the old time is released', async () => {
    const day = weekday(3, 140); // a Wednesday
    const booking = (await book(cookies.sara, { doctorId: TARIQ, dateKey: day, slot: '12:15' })).body.data;
    const moved = await api(`/api/appointments/${booking.id}/reschedule`, { method: 'PATCH', cookie: cookies.sara, body: { date: day, slot: '14:00' } });
    assert.equal(moved.status, 200, moved.text);
    assert.equal(moved.body.data.slot, '14:00');
    assert.equal(moved.body.data.status, 'pending', 'a request stays pending until the clinic decides');
    let day1 = await slots({ doctorId: TARIQ, date: day });
    assert.equal(day1['12:15'], 'available');
    assert.equal(day1['14:00'], 'reserved');
    assert.equal((await notificationsFor(booking.id, 'appointment_rescheduled')).length, 2, 'staff and doctor');

    // Another patient's time cannot be taken by rescheduling; the original time is kept.
    await book(cookies.nouf, { doctorId: TARIQ, dateKey: day, slot: '15:30' });
    const clash = await api(`/api/appointments/${booking.id}/reschedule`, { method: 'PATCH', cookie: cookies.sara, body: { date: day, slot: '15:30' } });
    assert.equal(clash.status, 409);
    assert.equal((await Appointment.findById(booking.id).lean()).scheduledAt.getTime(), toScheduledAt(day, '14:00').getTime());

    // A confirmed booking moved by the patient becomes "rescheduled".
    await setStatus(cookies.manager, booking.id, 'confirmed');
    const again = await api(`/api/appointments/${booking.id}/reschedule`, { method: 'PATCH', cookie: cookies.sara, body: { date: day, slot: '16:45' } });
    assert.equal(again.body.data.status, 'rescheduled');

    const cancelled = await api(`/api/appointments/${booking.id}/cancel`, { method: 'PATCH', cookie: cookies.sara, body: { reason: 'Plans changed' } });
    assert.equal(cancelled.status, 200);
    assert.equal(cancelled.body.data.status, 'cancelled');
    assert.equal(cancelled.body.data.cancelledBy, 'patient');
    assert.ok(cancelled.body.data.cancelledAt);
    day1 = await slots({ doctorId: TARIQ, date: day });
    assert.equal(day1['16:45'], 'available');
    assert.equal((await api(`/api/appointments/${booking.id}/cancel`, { method: 'PATCH', cookie: cookies.sara, body: {} })).status, 200, 'repeat cancel is a no-op');
    assert.equal((await notificationsFor(booking.id, 'appointment_cancelled')).length, 2, 'notified once per recipient');
    assert.equal((await api(`/api/appointments/${booking.id}/reschedule`, { method: 'PATCH', cookie: cookies.sara, body: { date: day, slot: '18:00' } })).status, 400);
    assert.deepEqual(await auditReservations(), []);
  });

  it('runs the visit workflow on the visit day and frees the time when completed', async () => {
    const day = weekday(4, 140); // a Thursday
    const booking = (await book(cookies.sara, { doctorId: REEM, dateKey: day, slot: '17:30' })).body.data;
    assert.equal((await setStatus(cookies.manager, booking.id, 'checked_in')).status, 400, 'pending → checked_in is not a valid transition');
    await setStatus(cookies.manager, booking.id, 'confirmed');
    const early = await setStatus(cookies.manager, booking.id, 'checked_in');
    assert.equal(early.status, 400);
    assert.match(early.body.message, /day of their visit/);
    assert.equal((await setStatus(cookies.manager, booking.id, 'no_show')).status, 400, 'no-show only after the start time');
    try {
      setNow(toScheduledAt(day, '15:00'));
      // Signed in on the visit day (140 days ahead): a session from today would have ended long before
      // (60-day inactivity timeout and 90-day absolute end, Phase 7).
      const reemThatDay = await signIn(api, 'reem.alsaud@dermaart.sa', { portal: 'practitioner' });
      for (const status of ['checked_in', 'in_session', 'completed']) {
        const step = await setStatus(reemThatDay, booking.id, status);
        assert.equal(step.status, 200, `${status}: ${step.text}`);
        assert.equal(step.body.data.status, status);
      }
      assert.equal((await slots({ doctorId: REEM, date: day }))['17:30'], 'available', 'completed visits release their time');
    } finally {
      setNow(null);
    }
    assert.equal((await setStatus(cookies.manager, booking.id, 'confirmed')).status, 400, 'completed is final');
    const done = await notificationsFor(booking.id, 'visit_completed');
    assert.equal(done.length, 1);
    assert.equal(done[0].link, `/patient/appointments/${booking.id}`);
  });

  it('clinic proposals: accepting moves and confirms the booking; declining closes a request', async () => {
    const day = weekday(6, 140); // a Saturday
    const booking = (await book(cookies.sara, { doctorId: TARIQ, dateKey: day, slot: '13:00' })).body.data;
    const proposed = await api(`/api/appointments/${booking.id}/propose`, { method: 'PATCH', cookie: cookies.manager, body: { date: day, slot: '16:45' } });
    assert.equal(proposed.status, 200, proposed.text);
    assert.equal(proposed.body.data.proposal.slot, '16:45');
    assert.equal(proposed.body.data.slot, '13:00', 'the booking keeps its time until the patient answers');
    const answer = await api(`/api/appointments/${booking.id}/proposal`, { method: 'PATCH', cookie: cookies.sara, body: { accept: true } });
    assert.equal(answer.status, 200, answer.text);
    assert.equal(answer.body.data.slot, '16:45');
    assert.equal(answer.body.data.status, 'confirmed');
    assert.equal(answer.body.data.proposal, null);
    const day1 = await slots({ doctorId: TARIQ, date: day });
    assert.equal(day1['13:00'], 'available');
    assert.equal(day1['16:45'], 'booked');

    const other = (await book(cookies.nouf, { doctorId: TARIQ, dateKey: day, slot: '19:15' })).body.data;
    await api(`/api/appointments/${other.id}/propose`, { method: 'PATCH', cookie: cookies.tariq, body: { date: day, slot: '20:30' } });
    const declined = await api(`/api/appointments/${other.id}/proposal`, { method: 'PATCH', cookie: cookies.nouf, body: { accept: false } });
    assert.equal(declined.body.data.status, 'cancelled');
    assert.equal((await slots({ doctorId: TARIQ, date: day }))['19:15'], 'available');
    assert.equal((await api(`/api/appointments/${other.id}/proposal`, { method: 'PATCH', cookie: cookies.nouf, body: { accept: true } })).status, 400, 'no open proposal');
  });

  it('keeps every record within its owner’s reach', async () => {
    const day = weekday(1, 147);
    const booking = (await book(cookies.sara, { doctorId: REEM, dateKey: day, slot: '13:00' })).body.data;
    assert.equal((await api(`/api/appointments/${booking.id}`, { cookie: cookies.nouf })).status, 404, 'another patient');
    assert.equal((await api(`/api/appointments/${booking.id}/cancel`, { method: 'PATCH', cookie: cookies.nouf, body: {} })).status, 404);
    assert.equal((await setStatus(cookies.otherManager, booking.id, 'confirmed')).status, 404, 'another clinic');
    assert.equal((await setStatus(cookies.tariq, booking.id, 'confirmed')).status, 404, 'a doctor who is not treating');
    assert.equal((await setStatus(cookies.sara, booking.id, 'confirmed')).status, 403, 'patients cannot accept their own requests');
    assert.equal((await api(`/api/appointments/${booking.id}`, { cookie: cookies.admin })).status, 200, 'admins can look');
    assert.equal((await setStatus(cookies.admin, booking.id, 'confirmed')).status, 403, 'but not manage');
    assert.equal((await api('/api/clinics/laura-skin/appointments', { cookie: cookies.manager })).status, 403);
    assert.equal((await api(`/api/doctors/${TARIQ}/appointments`, { cookie: cookies.reem })).status, 403);
    assert.equal((await api('/api/me/appointments', { cookie: cookies.manager })).status, 403);
    assert.equal((await api('/api/admin/appointments', { cookie: cookies.manager })).status, 403);
  });

  it('simultaneous decisions on one appointment leave it consistent', async () => {
    const day = weekday(3, 154);
    for (const slot of ['12:15', '14:00', '16:45']) {
      const booking = (await book(cookies.sara, { doctorId: TARIQ, dateKey: day, slot })).body.data;
      const [accept, cancel] = await Promise.all([
        setStatus(cookies.manager, booking.id, 'confirmed'),
        api(`/api/appointments/${booking.id}/cancel`, { method: 'PATCH', cookie: cookies.sara, body: {} }),
      ]);
      assert.ok([200, 409].includes(accept.status) && [200, 409].includes(cancel.status), `${accept.status}/${cancel.status}`);
      const stored = await Appointment.findById(booking.id).lean();
      assert.ok(['confirmed', 'cancelled'].includes(stored.status));
      assert.equal(stored.holdsSlot, stored.status !== 'cancelled');
    }
    assert.deepEqual(await auditReservations(), []);
  });
});

describe('appointment lists and notifications', () => {
  it('serves the clinic queue with tab counts and search', async () => {
    const result = await api('/api/clinics/dermaart/appointments?tab=pending&pageSize=5', { cookie: cookies.manager });
    assert.equal(result.status, 200);
    const page = result.body.data;
    assert.deepEqual(Object.keys(page).sort(), ['counts', 'items', 'page', 'pageSize', 'total', 'totalPages']);
    assert.deepEqual(Object.keys(page.counts).sort(), ['all', 'cancelled', 'completed', 'pending', 'today', 'upcoming']);
    assert.ok(page.items.every((item) => item.status === 'pending' && item.clinic.id === 'dermaart'));
    assert.equal(page.total, page.counts.pending);
    const search = await api('/api/clinics/dermaart/appointments?tab=all&q=Nouf&pageSize=100', { cookie: cookies.manager });
    assert.ok(search.body.data.items.length > 0 && search.body.data.items.every((item) => item.patient.name.includes('Nouf')));
    const doctor = await api(`/api/doctors/${TARIQ}/appointments?tab=all`, { cookie: cookies.tariq });
    assert.ok(doctor.body.data.items.every((item) => item.doctor.id === TARIQ));
    const admin = await api('/api/admin/appointments?status=pending', { cookie: cookies.admin });
    assert.ok(admin.body.data.items.every((item) => item.status === 'pending'));
    assert.ok(admin.body.data.counts.pending >= admin.body.data.total);
  });

  it('serves each user their own notifications and marks them read', async () => {
    const mine = await api('/api/me/notifications', { cookie: cookies.sara });
    assert.equal(mine.status, 200);
    assert.ok(mine.body.data.length > 0 && mine.body.data.length <= 8);
    assert.ok(mine.body.data.every((item) => item.userId === 'usr-sara-al-muqrin' && !('eventKey' in item)));
    assert.ok(mine.body.data.some((item) => item.appointmentId));
    assert.equal((await api('/api/me/notifications/read', { method: 'PATCH', cookie: cookies.sara })).status, 200);
    assert.equal(await Notification.countDocuments({ userId: 'usr-sara-al-muqrin', read: false }), 0);
    assert.ok((await Notification.countDocuments({ userId: 'usr-nouf-al-bader', read: false })) > 0, 'other people’s notifications are untouched');
    assert.equal((await api('/api/me/notifications')).status, 401);
  });
});

import { isLiveDomain, PAGE_SIZE } from '@/constants/config';
import { UPCOMING_APPOINTMENT_STATUSES } from '@/constants/status';
import { MOVABLE_STATUSES, statusChangeError } from '@/utils/appointmentRules';
import { includedVat } from '@/utils/clinic';
import { fromDateKey, fromScheduledAt, getMonthMatrix, toScheduledAt, todayKey } from '@/utils/date';
import { formatLongDate, formatSlot } from '@/utils/format';
import { badRequest, conflict, forbidden, generateId, http, mockRequest, notFound, paginate } from './apiClient';
import { getDayStatus, getDoctorSlots, getMergedSlots, isSlotAvailable } from './mock/availability';
import { db } from './mock/mockDb';
import { appointmentView, isPublicClinic } from './mock/selectors';

/** 'appointments' calls the REST API when live (VITE_API_DOMAINS / VITE_USE_MOCK_API), else the mock database. */
const LIVE = isLiveDomain('appointments');

/**
 * Appointments — availability, booking (FR-5), patient management (view /
 * cancel), clinic management (FR-6) and admin oversight.
 * REST endpoints (implemented in server/): GET /availability, GET /availability/slots,
 * POST /appointments, GET /appointments/:id, PATCH /appointments/:id/cancel,
 * PATCH /appointments/:id/reschedule, GET /appointments/:id/reschedule-slots,
 * PATCH /appointments/:id/status, PATCH /appointments/:id/propose,
 * PATCH /appointments/:id/proposal, GET /me/appointments,
 * GET /clinics/:id/appointments, GET /clinics/:id/patients,
 * GET /doctors/:id/appointments, GET /admin/appointments
 */

const nowIso = () => new Date().toISOString();
const whenText = (dateKey, slot) => `${formatLongDate(fromDateKey(dateKey))} at ${formatSlot(slot)}`;

function notify(userId, { title, body, link }) {
  if (!userId) return;
  db.insert('notifications', { id: generateId('ntf'), userId, type: 'appointment', title, body, link, read: false, createdAt: nowIso() });
}

/** Clinic-side recipients (clinic manager + treating doctor) for patient decisions. */
function notifyClinic(appointment, message) {
  const clinic = db.find('clinics', appointment.clinicId);
  const doctor = db.find('doctors', appointment.doctorId);
  notify(clinic?.ownerId, { ...message, link: '/clinic/appointments?tab=all' });
  notify(doctor?.userId, { ...message, link: '/doctor/appointments?tab=upcoming' });
}

/** Active specialists who perform a clinic treatment (service.doctorIds is the source of truth). */
function eligibleDoctorIds(service) {
  return service.doctorIds.filter((id) => {
    const doctor = db.find('doctors', id);
    return doctor?.status === 'active' && doctor.clinicIds.includes(service.clinicId);
  });
}

/**
 * Validates the treatment ↔ specialist pairing. Booking links can carry any
 * doctor id, so the pairing is always re-checked here rather than trusted.
 */
function assertDoctorPerforms(service, doctorId) {
  if (!doctorId || doctorId === 'any') return;
  if (!eligibleDoctorIds(service).includes(doctorId)) {
    const doctor = db.find('doctors', doctorId);
    throw badRequest(`${doctor?.name ?? 'This specialist'} does not perform ${service.shortTitle} at this clinic. Please choose another specialist.`, {
      doctorId: 'This specialist does not perform the selected treatment.',
    });
  }
}

function serviceDoctors(clinicServiceId, doctorId) {
  const service = db.find('clinicServices', clinicServiceId);
  if (!service) throw notFound('Treatment');
  assertDoctorPerforms(service, doctorId);
  const ids = doctorId && doctorId !== 'any' ? [doctorId] : eligibleDoctorIds(service);
  return { service, doctorIds: ids };
}

// ── Availability ──────────────────────────────────────────────────────────

/** Calendar month: [{ key, day, inMonth, status: 'available'|'full'|'closed' }]. */
export function getMonthAvailability({ clinicId, clinicServiceId, doctorId, year, month }) {
  if (LIVE) return http('/availability', { params: { clinicId, clinicServiceId, doctorId, year, month } });
  return mockRequest(
    () => {
      const { service, doctorIds } = serviceDoctors(clinicServiceId, doctorId);
      return getMonthMatrix(year, month).map((cell) => ({
        ...cell,
        status: cell.inMonth ? getDayStatus({ clinicId, doctorIds, dateKey: cell.key, durationMinutes: service.durationMinutes }) : 'closed',
      }));
    },
    { delay: 250 },
  );
}

/** Time slots for a date: [{ slot, status, doctorId }]. */
export function getSlots({ clinicId, clinicServiceId, doctorId, dateKey }) {
  if (LIVE) return http('/availability/slots', { params: { clinicId, clinicServiceId, doctorId, date: dateKey } });
  return mockRequest(
    () => {
      const { service, doctorIds } = serviceDoctors(clinicServiceId, doctorId);
      return getMergedSlots({ clinicId, doctorIds, dateKey, durationMinutes: service.durationMinutes });
    },
    { delay: 250 },
  );
}

// ── Booking (FR-5) ────────────────────────────────────────────────────────

/**
 * Creates an appointment. Business rules from the requirements:
 * - user must be logged in (enforced by the route + API auth guard),
 * - the time slot must still be available (double-booking prevention),
 * - idempotency_key prevents duplicate submissions,
 * - price_charged is locked at booking time,
 * - GP1 FR-5: a patient's booking is created Pending until the clinic accepts
 *   or declines it (FR-6). A booking made by clinic staff for a patient
 *   (`bookedByClinic`) is the clinic's own decision and starts Confirmed.
 * The API derives the patient and status from the session, not the payload.
 */
export function createAppointment(payload) {
  if (LIVE) return http('/appointments', { method: 'POST', body: payload });
  return mockRequest(() => {
    const { userId, clinicId, clinicServiceId, doctorId, dateKey, slot, idempotencyKey } = payload;
    const existing = db.all('appointments').find((apt) => apt.idempotencyKey === idempotencyKey);
    if (existing) return appointmentView(existing);

    const clinic = db.find('clinics', clinicId);
    if (!isPublicClinic(clinic)) throw badRequest('This clinic is not accepting bookings right now.');
    const service = db.find('clinicServices', clinicServiceId);
    if (!service || !service.isAvailable || service.clinicId !== clinicId) throw badRequest('This treatment is no longer available.');
    assertDoctorPerforms(service, doctorId);
    if (dateKey < todayKey()) throw badRequest('Please choose a future date.');

    const candidates = doctorId && doctorId !== 'any' ? [doctorId] : eligibleDoctorIds(service);
    const assignedDoctor = candidates.find((id) =>
      isSlotAvailable({ clinicId, doctorId: id, dateKey, slot, durationMinutes: service.durationMinutes }),
    );
    if (!assignedDoctor) throw conflict('Selected time slot is no longer available.');

    // Prices are VAT-inclusive, so the stored VAT is the share contained in the price.
    const vat = includedVat(service.priceMin);
    const record = db.insert('appointments', {
      id: generateId('apt'),
      clinicId,
      clinicServiceId,
      treatmentId: service.treatmentId,
      userId,
      doctorId: assignedDoctor,
      scheduledAt: toScheduledAt(dateKey, slot),
      durationMinutes: service.durationMinutes,
      priceCharged: service.priceMin,
      vatAmount: vat,
      currency: 'SAR',
      status: payload.bookedByClinic ? 'confirmed' : 'pending',
      source: payload.bookedByClinic ? 'clinic' : 'patient',
      decision: payload.bookedByClinic ? 'accepted' : null,
      idempotencyKey,
      patientNotes: payload.patientNotes ?? '',
      preferences: payload.preferences ?? { privateSuite: false, femaleStaff: false },
      paymentMethod: payload.paymentMethod ?? 'clinic',
      suite: payload.preferences?.privateSuite ? 'Private VIP Suite' : null,
      proposal: null,
      cancelledAt: null,
      createdAt: nowIso(),
    });
    notify(userId, {
      title: record.status === 'confirmed' ? 'Appointment booked' : 'Request sent to clinic',
      body: `${service.shortTitle} at ${clinic.name}.`,
      link: `/patient/appointments/${record.id}`,
    });
    // UC-4 step 5: alert the clinic about a patient's request.
    if (record.status === 'pending') {
      notifyClinic(record, { title: 'New booking request', body: `${db.find('users', userId)?.name ?? 'A patient'} requested ${service.shortTitle} on ${whenText(dateKey, slot)}.` });
    }
    return appointmentView(record);
  });
}

// ── Patient ───────────────────────────────────────────────────────────────

export function getPatientAppointments(userId, { scope = 'upcoming' } = {}) {
  if (LIVE) return http('/me/appointments', { params: { scope } });
  return mockRequest(() => {
    const now = nowIso();
    const mine = db.where('appointments', (apt) => apt.userId === userId);
    const scopes = {
      upcoming: (apt) => UPCOMING_APPOINTMENT_STATUSES.includes(apt.status) && apt.scheduledAt >= now,
      past: (apt) => ['completed', 'no_show'].includes(apt.status) || (apt.scheduledAt < now && !['cancelled'].includes(apt.status)),
      cancelled: (apt) => apt.status === 'cancelled',
      all: () => true,
    };
    const list = mine.filter(scopes[scope] ?? scopes.all);
    list.sort((a, b) => (scope === 'upcoming' ? a.scheduledAt.localeCompare(b.scheduledAt) : b.scheduledAt.localeCompare(a.scheduledAt)));
    return list.map(appointmentView);
  });
}

export function getAppointmentById(id, { userId } = {}) {
  if (LIVE) return http(`/appointments/${id}`);
  return mockRequest(() => {
    const appointment = db.find('appointments', id);
    if (!appointment) throw notFound('Appointment');
    if (userId && appointment.userId !== userId) throw forbidden('This appointment belongs to another account.');
    return appointmentView(appointment);
  });
}

export function cancelAppointment(id, { userId, reason = '' } = {}) {
  if (LIVE) return http(`/appointments/${id}/cancel`, { method: 'PATCH', body: { reason } });
  return mockRequest(() => {
    const appointment = db.find('appointments', id);
    if (!appointment) throw notFound('Appointment');
    if (userId && appointment.userId !== userId) throw forbidden();
    if (!UPCOMING_APPOINTMENT_STATUSES.includes(appointment.status)) throw badRequest('Only upcoming appointments can be cancelled.');
    // CHECK: cancelled_at is set iff status = cancelled.
    return appointmentView(db.update('appointments', id, { status: 'cancelled', cancelledAt: nowIso(), cancellationReason: reason, cancelledBy: 'patient', proposal: null }));
  });
}

export function rescheduleAppointment(id, { dateKey, slot, userId }) {
  if (LIVE) return http(`/appointments/${id}/reschedule`, { method: 'PATCH', body: { date: dateKey, slot } });
  return mockRequest(() => {
    const appointment = db.find('appointments', id);
    if (!appointment) throw notFound('Appointment');
    if (userId && appointment.userId !== userId) throw forbidden();
    const available = isSlotAvailable({
      clinicId: appointment.clinicId,
      doctorId: appointment.doctorId,
      dateKey,
      slot,
      durationMinutes: appointment.durationMinutes,
      ignoreAppointmentId: id,
    });
    if (!available) throw conflict('Selected time slot is no longer available.');
    // A request stays pending (the clinic has not decided yet); a confirmed booking becomes "rescheduled".
    const status = appointment.status === 'pending' ? 'pending' : 'rescheduled';
    return appointmentView(db.update('appointments', id, { scheduledAt: toScheduledAt(dateKey, slot), previousScheduledAt: appointment.scheduledAt, status, proposal: null }));
  });
}

/** Slots for rescheduling an existing appointment with the same doctor. */
export function getRescheduleSlots(id, dateKey) {
  if (LIVE) return http(`/appointments/${id}/reschedule-slots`, { params: { date: dateKey } });
  return mockRequest(() => {
    const appointment = db.find('appointments', id);
    if (!appointment) throw notFound('Appointment');
    return getDoctorSlots({
      clinicId: appointment.clinicId,
      doctorId: appointment.doctorId,
      dateKey,
      durationMinutes: appointment.durationMinutes,
      ignoreAppointmentId: id,
    });
  }, { delay: 200 });
}

// ── Clinic & doctor management (FR-6) ─────────────────────────────────────

const TAB_FILTERS = {
  today: (apt, today) => fromScheduledAt(apt.scheduledAt).dateKey === today && apt.status !== 'cancelled',
  upcoming: (apt, today) => fromScheduledAt(apt.scheduledAt).dateKey > today && ['confirmed', 'rescheduled'].includes(apt.status),
  pending: (apt) => apt.status === 'pending',
  completed: (apt) => ['completed', 'no_show'].includes(apt.status),
  cancelled: (apt) => apt.status === 'cancelled',
  all: () => true,
};

function listFor(predicate, { tab = 'today', q = '', doctorId = 'all', page = 1, pageSize = PAGE_SIZE.appointments } = {}) {
  const today = todayKey();
  const needle = q.trim().toLowerCase();
  const items = db
    .where('appointments', predicate)
    .filter((apt) => (TAB_FILTERS[tab] ?? TAB_FILTERS.all)(apt, today))
    .filter((apt) => doctorId === 'all' || apt.doctorId === doctorId)
    .map(appointmentView)
    .filter((apt) => !needle || `${apt.patient?.name} ${apt.service?.title} ${apt.doctor?.name}`.toLowerCase().includes(needle))
    .sort((a, b) => (['completed', 'cancelled', 'all'].includes(tab) ? b.scheduledAt.localeCompare(a.scheduledAt) : a.scheduledAt.localeCompare(b.scheduledAt)));
  return paginate(items, { page, pageSize });
}

function tabCounts(predicate) {
  const today = todayKey();
  const scoped = db.where('appointments', predicate);
  return Object.fromEntries(Object.entries(TAB_FILTERS).map(([key, filter]) => [key, scoped.filter((apt) => filter(apt, today)).length]));
}

export function getClinicAppointments(clinicId, params = {}) {
  if (LIVE) return http(`/clinics/${clinicId}/appointments`, { params });
  return mockRequest(() => ({ ...listFor((apt) => apt.clinicId === clinicId, params), counts: tabCounts((apt) => apt.clinicId === clinicId) }));
}

export function getDoctorAppointments(doctorId, params = {}) {
  if (LIVE) return http(`/doctors/${doctorId}/appointments`, { params });
  return mockRequest(() => ({ ...listFor((apt) => apt.doctorId === doctorId, params), counts: tabCounts((apt) => apt.doctorId === doctorId) }));
}

/** Allowed state transitions (Appointment State Diagram). */
const TRANSITIONS = {
  pending: ['confirmed', 'cancelled', 'rescheduled'],
  confirmed: ['checked_in', 'cancelled', 'no_show', 'rescheduled', 'completed'],
  rescheduled: ['confirmed', 'checked_in', 'cancelled', 'no_show'],
  checked_in: ['in_session', 'completed', 'no_show'],
  in_session: ['completed'],
  completed: [],
  cancelled: [],
  no_show: [],
};

export function updateAppointmentStatus(id, status, { reason = '' } = {}) {
  if (LIVE) return http(`/appointments/${id}/status`, { method: 'PATCH', body: { status, reason } });
  return mockRequest(() => {
    const appointment = db.find('appointments', id);
    if (!appointment) throw notFound('Appointment');
    if (!TRANSITIONS[appointment.status]?.includes(status)) {
      throw badRequest(`An appointment that is ${appointment.status.replace('_', ' ')} cannot be moved to ${status.replace('_', ' ')}.`);
    }
    const dateError = statusChangeError(appointment, status);
    if (dateError) throw badRequest(dateError);
    // Any decision on the booking supersedes an open time proposal.
    const patch = { status, proposal: null };
    if (status === 'confirmed' && appointment.status === 'pending') Object.assign(patch, { decision: 'accepted', decidedAt: nowIso() });
    if (status === 'cancelled') {
      Object.assign(patch, { cancelledAt: nowIso(), cancellationReason: reason, cancelledBy: 'clinic' });
      if (appointment.status === 'pending') Object.assign(patch, { decision: 'declined', decidedAt: nowIso() });
    }
    const updated = db.update('appointments', id, patch);
    const labels = {
      confirmed: 'Appointment confirmed',
      cancelled: appointment.status === 'pending' ? 'Appointment declined' : 'Appointment cancelled by the clinic',
      completed: 'Visit completed — share your experience',
    };
    if (labels[status]) {
      notify(appointment.userId, {
        title: labels[status],
        body: reason || `${db.find('clinicServices', appointment.clinicServiceId)?.shortTitle ?? 'Your appointment'} at ${db.find('clinics', appointment.clinicId)?.name}.`,
        link: `/patient/appointments/${id}`,
      });
    }
    return appointmentView(updated);
  });
}

/**
 * Clinic proposes another time. The booking keeps its current status and
 * time — the proposal waits for the patient (respondToProposal). The proposed
 * slot is checked now and again when the patient accepts.
 */
export function proposeNewTime(id, { dateKey, slot }) {
  if (LIVE) return http(`/appointments/${id}/propose`, { method: 'PATCH', body: { date: dateKey, slot } });
  return mockRequest(() => {
    const appointment = db.find('appointments', id);
    if (!appointment) throw notFound('Appointment');
    if (!MOVABLE_STATUSES.includes(appointment.status)) throw badRequest('Only pending or confirmed bookings can be moved to another time.');
    if (dateKey < todayKey()) throw badRequest('Please choose a future date.');
    const available = isSlotAvailable({
      clinicId: appointment.clinicId,
      doctorId: appointment.doctorId,
      dateKey,
      slot,
      durationMinutes: appointment.durationMinutes,
      ignoreAppointmentId: id,
    });
    if (!available) throw conflict('Selected time slot is no longer available.');
    const proposal = { dateKey, slot, scheduledAt: toScheduledAt(dateKey, slot), proposedAt: nowIso() };
    const updated = db.update('appointments', id, { proposal });
    const clinic = db.find('clinics', appointment.clinicId);
    const service = db.find('clinicServices', appointment.clinicServiceId);
    notify(appointment.userId, {
      title: 'New time proposed',
      body: `${clinic?.name} proposed ${whenText(dateKey, slot)} for your ${service?.shortTitle ?? 'appointment'}. Accept or decline it in My Appointments.`,
      link: `/patient/appointments/${id}`,
    });
    return appointmentView(updated);
  });
}

/**
 * Patient answers a clinic's proposed time.
 * - accept: the booking moves to the proposed time and is confirmed;
 * - decline: a pending request is closed; a confirmed booking keeps its original time.
 */
export function respondToProposal(id, { userId, accept }) {
  if (LIVE) return http(`/appointments/${id}/proposal`, { method: 'PATCH', body: { accept } });
  return mockRequest(() => {
    const appointment = db.find('appointments', id);
    if (!appointment) throw notFound('Appointment');
    if (userId && appointment.userId !== userId) throw forbidden();
    const { proposal } = appointment;
    if (!proposal) throw badRequest('This proposal is no longer open. Your appointment details are up to date.');
    const service = db.find('clinicServices', appointment.clinicServiceId);
    const patient = db.find('users', appointment.userId);
    const who = patient?.name ?? 'The patient';

    if (accept) {
      const available = isSlotAvailable({
        clinicId: appointment.clinicId,
        doctorId: appointment.doctorId,
        dateKey: proposal.dateKey,
        slot: proposal.slot,
        durationMinutes: appointment.durationMinutes,
        ignoreAppointmentId: id,
      });
      if (!available) throw conflict('That proposed time is no longer available. Decline it and the clinic can suggest another time.');
      const updated = db.update('appointments', id, { scheduledAt: proposal.scheduledAt, status: 'confirmed', proposal: null });
      notifyClinic(appointment, { title: 'Proposed time accepted', body: `${who} accepted ${whenText(proposal.dateKey, proposal.slot)} for ${service?.shortTitle ?? 'their visit'}.` });
      return appointmentView(updated);
    }

    const patch =
      appointment.status === 'pending'
        ? { proposal: null, status: 'cancelled', cancelledAt: nowIso(), cancellationReason: 'Declined the proposed time' }
        : { proposal: null };
    const updated = db.update('appointments', id, patch);
    notifyClinic(appointment, {
      title: 'Proposed time declined',
      body:
        appointment.status === 'pending'
          ? `${who} declined the proposed time, so the request for ${service?.shortTitle ?? 'the visit'} was closed.`
          : `${who} kept the original time for ${service?.shortTitle ?? 'their visit'}.`,
    });
    return appointmentView(updated);
  });
}

/**
 * Registered, active patients the clinic team can book for (phone / walk-in
 * bookings). Contact fields only — the API serves this to the clinic's own
 * staff (GET /clinics/:id/patients), not the admin user list.
 */
export function getBookablePatients(clinicId) {
  if (LIVE) return http(`/clinics/${clinicId}/patients`);
  return mockRequest(
    () => ({
      items: db
        .where('users', (user) => user.role === 'patient' && user.status === 'active')
        .sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id))
        .slice(0, 100)
        .map((user) => ({ id: user.id, name: user.name, phone: user.phone ?? null, email: user.email })),
    }),
    { delay: 200 },
  );
}

// ── Admin ─────────────────────────────────────────────────────────────────

export function getAdminAppointments({ status = 'all', clinicId = 'all', q = '', page = 1, pageSize = 10 } = {}) {
  if (LIVE) return http('/admin/appointments', { params: { status, clinicId, q, page, pageSize } });
  return mockRequest(() => {
    const needle = q.trim().toLowerCase();
    const items = db
      .all('appointments')
      .filter((apt) => status === 'all' || apt.status === status)
      .filter((apt) => clinicId === 'all' || apt.clinicId === clinicId)
      .map(appointmentView)
      .filter((apt) => !needle || `${apt.patient?.name} ${apt.clinic?.name} ${apt.doctor?.name} ${apt.service?.title}`.toLowerCase().includes(needle))
      .sort((a, b) => b.scheduledAt.localeCompare(a.scheduledAt));
    const counts = db.all('appointments').reduce((acc, apt) => ({ ...acc, [apt.status]: (acc[apt.status] ?? 0) + 1 }), {});
    return { ...paginate(items, { page, pageSize }), counts };
  });
}

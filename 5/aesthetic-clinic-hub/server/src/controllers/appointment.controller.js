import * as appointments from '../services/appointment.service.js';
import * as availability from '../services/availability.service.js';
import * as notifications from '../services/notification.service.js';
import { created, ok } from '../utils/respond.js';

// ── Availability (public: the booking steps before sign-in) ──
export async function month(req, res) {
  ok(res, await availability.monthAvailability(req.valid.query));
}

export async function slots(req, res) {
  const { date, ...rest } = req.valid.query;
  ok(res, await availability.daySlots({ ...rest, dateKey: date }));
}

// ── Booking ──
/** 201 for a new booking; 200 when a retried submission returns the booking it already made. */
export async function create(req, res) {
  const { appointment, replayed } = await appointments.createAppointment(req.user, req.valid.body);
  if (replayed) ok(res, appointment);
  else created(res, appointment);
}

export async function mine(req, res) {
  ok(res, await appointments.listPatientAppointments(req.user, req.valid.query));
}

export async function getById(req, res) {
  ok(res, await appointments.getAppointment(req.user, req.valid.params.id));
}

export async function cancel(req, res) {
  ok(res, await appointments.cancelByPatient(req.user, req.valid.params.id, req.valid.body));
}

export async function reschedule(req, res) {
  const { date, slot } = req.valid.body;
  ok(res, await appointments.rescheduleByPatient(req.user, req.valid.params.id, { dateKey: date, slot }));
}

export async function rescheduleSlots(req, res) {
  ok(res, await appointments.rescheduleSlotsFor(req.user, req.valid.params.id, req.valid.query.date));
}

export async function respond(req, res) {
  ok(res, await appointments.respondToProposal(req.user, req.valid.params.id, req.valid.body));
}

// ── Clinic & doctor management ──
export async function setStatus(req, res) {
  ok(res, await appointments.updateStatus(req.user, req.valid.params.id, req.valid.body));
}

export async function propose(req, res) {
  const { date, slot } = req.valid.body;
  ok(res, await appointments.proposeTime(req.user, req.valid.params.id, { dateKey: date, slot }));
}

export async function clinicQueue(req, res) {
  ok(res, await appointments.listClinicAppointments(req.user, req.valid.params.clinicId, req.valid.query));
}

export async function doctorQueue(req, res) {
  ok(res, await appointments.listDoctorAppointments(req.user, req.valid.params.doctorId, req.valid.query));
}

export async function patientsForBooking(req, res) {
  ok(res, await appointments.bookablePatients(req.user, req.valid.params.clinicId));
}

export async function adminList(req, res) {
  ok(res, await appointments.listAdminAppointments(req.valid.query));
}

// ── Notifications ──
export async function myNotifications(req, res) {
  ok(res, await notifications.listNotifications(req.user._id));
}

export async function markNotificationsRead(req, res) {
  ok(res, await notifications.markAllRead(req.user._id));
}

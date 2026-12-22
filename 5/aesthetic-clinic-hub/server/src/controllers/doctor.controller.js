import * as doctors from '../services/doctor.service.js';
import { created, ok } from '../utils/respond.js';

export async function list(req, res) {
  ok(res, await doctors.getDoctors(req.valid.query));
}

export async function specializations(_req, res) {
  ok(res, await doctors.getSpecializations());
}

export async function getById(req, res) {
  ok(res, await doctors.getDoctorById(req.valid.params.id));
}

export async function roster(req, res) {
  ok(res, await doctors.getClinicDoctors(req.user, req.valid.params.clinicId));
}

export async function addToRoster(req, res) {
  created(res, await doctors.saveClinicDoctor(req.user, req.valid.params.clinicId, null, req.valid.body));
}

export async function updateOnRoster(req, res) {
  ok(res, await doctors.saveClinicDoctor(req.user, req.valid.params.clinicId, req.valid.params.doctorId, req.valid.body));
}

export async function removeFromRoster(req, res) {
  ok(res, await doctors.removeClinicDoctor(req.user, req.valid.params.clinicId, req.valid.params.doctorId));
}

export async function schedule(req, res) {
  ok(res, await doctors.getDoctorSchedule(req.user, req.valid.params.doctorId));
}

export async function clinicSchedules(req, res) {
  ok(res, await doctors.getClinicSchedules(req.user, req.valid.params.clinicId, req.valid.query));
}

export async function updateSchedule(req, res) {
  ok(res, await doctors.updateDoctorSchedule(req.user, req.valid.params.doctorId, req.valid.body));
}

export async function addLeave(req, res) {
  created(res, await doctors.addDoctorLeave(req.user, req.valid.params.doctorId, req.valid.body));
}

export async function removeLeave(req, res) {
  ok(res, await doctors.removeDoctorLeave(req.user, req.valid.params.id));
}

export async function dashboard(req, res) {
  ok(res, await doctors.getDoctorDashboard(req.user, req.valid.params.doctorId));
}

export async function updateProfile(req, res) {
  ok(res, await doctors.updateDoctorProfile(req.user, req.valid.params.doctorId, req.valid.body));
}

export async function adminList(req, res) {
  ok(res, await doctors.getAdminDoctors(req.valid.query));
}

export async function setStatus(req, res) {
  ok(res, await doctors.setDoctorStatus(req.valid.params.id, req.valid.body.status));
}

import * as accountService from '../services/account.service.js';
import * as clinicService from '../services/clinic.service.js';
import { ok } from '../utils/respond.js';

// ── Saved clinics (signed-in account) ──
export async function savedClinicIds(req, res) {
  ok(res, await accountService.getSavedClinicIds(req.user._id));
}

export async function saveClinic(req, res) {
  ok(res, await accountService.saveClinic(req.user._id, req.valid.params.clinicId));
}

export async function removeSavedClinic(req, res) {
  ok(res, await accountService.removeSavedClinic(req.user._id, req.valid.params.clinicId));
}

// ── Admin ──
export async function listUsers(req, res) {
  ok(res, await accountService.listUsers(req.valid.query));
}

export async function setUserStatus(req, res) {
  ok(res, await accountService.setUserStatus(req.valid.params.id, req.valid.body.status, req.user));
}

export async function setClinicStatus(req, res) {
  ok(res, await clinicService.setClinicStatus(req.valid.params.id, req.valid.body, req.user));
}

export async function overview(_req, res) {
  ok(res, await accountService.adminOverview());
}

import * as catalogService from '../services/catalog.service.js';
import * as clinicService from '../services/clinic.service.js';
import { created, ok } from '../utils/respond.js';

export async function search(req, res) {
  ok(res, await clinicService.searchClinics(req.valid.query));
}

export async function stats(_req, res) {
  ok(res, await clinicService.getDirectoryStats());
}

export async function getById(req, res) {
  ok(res, await clinicService.getClinicById(req.valid.params.id, { viewer: req.user }));
}

export async function specialties(_req, res) {
  ok(res, await catalogService.getSpecialties());
}

export async function featured(req, res) {
  ok(res, await clinicService.featuredClinics(req.valid.query));
}

export async function services(req, res) {
  ok(res, await clinicService.getClinicServices(req.user, req.valid.params.clinicId, req.valid.query));
}

export async function createService(req, res) {
  created(res, await clinicService.saveClinicService(req.user, req.valid.params.clinicId, null, req.valid.body));
}

export async function updateService(req, res) {
  ok(res, await clinicService.saveClinicService(req.user, req.valid.params.clinicId, req.valid.params.serviceId, req.valid.body));
}

export async function deleteService(req, res) {
  ok(res, await clinicService.deleteClinicService(req.user, req.valid.params.id));
}

export async function serviceAvailability(req, res) {
  ok(res, await clinicService.setServiceAvailability(req.user, req.valid.params.id, req.valid.body.isAvailable));
}

export async function updateProfile(req, res) {
  ok(res, await clinicService.updateClinicProfile(req.user, req.valid.params.clinicId, req.valid.body));
}

export async function dashboard(req, res) {
  ok(res, await clinicService.getClinicDashboard(req.user, req.valid.params.clinicId));
}

export async function register(req, res) {
  created(res, await clinicService.registerClinic(req.valid.body));
}

export async function adminList(req, res) {
  ok(res, await clinicService.adminClinics(req.valid.query));
}

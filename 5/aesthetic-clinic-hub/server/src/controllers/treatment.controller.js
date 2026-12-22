import * as recommendations from '../services/recommendation.service.js';
import * as treatments from '../services/treatment.service.js';
import { created, ok } from '../utils/respond.js';

export async function list(req, res) {
  ok(res, await treatments.listTreatments(req.valid.query));
}

export async function popular(req, res) {
  ok(res, await treatments.popularTreatments(req.valid.query));
}

export async function getById(req, res) {
  ok(res, await treatments.getTreatment(req.valid.params.id));
}

export async function suggestions(req, res) {
  ok(res, await treatments.searchSuggestions(req.valid.query));
}

export async function adminList(req, res) {
  ok(res, await treatments.adminTreatments(req.valid.query));
}

export async function create(req, res) {
  created(res, await treatments.saveTreatment(null, req.valid.body));
}

export async function update(req, res) {
  ok(res, await treatments.saveTreatment(req.valid.params.id, req.valid.body));
}

export async function remove(req, res) {
  ok(res, await treatments.deleteTreatment(req.valid.params.id));
}

export async function recommend(req, res) {
  ok(res, await recommendations.recommend(req.valid.query));
}

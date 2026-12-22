import * as reviews from '../services/review.service.js';
import { created, ok } from '../utils/respond.js';

export async function featured(req, res) {
  ok(res, await reviews.featuredReviews(req.valid.query));
}

export async function forClinic(req, res) {
  ok(res, await reviews.clinicReviews(req.user, req.valid.params.clinicId, req.valid.query));
}

export async function mine(req, res) {
  ok(res, await reviews.patientReviews(req.user));
}

export async function reviewable(req, res) {
  ok(res, await reviews.reviewableAppointments(req.user));
}

export async function create(req, res) {
  created(res, await reviews.createReview(req.user, req.valid.body));
}

export async function reply(req, res) {
  ok(res, await reviews.replyToReview(req.user, req.valid.params.id, req.valid.body));
}

export async function adminList(req, res) {
  ok(res, await reviews.adminReviews(req.valid.query));
}

export async function moderate(req, res) {
  ok(res, await reviews.moderateReview(req.valid.params.id, req.valid.body.status));
}

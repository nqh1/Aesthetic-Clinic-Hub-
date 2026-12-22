import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { after, before, describe, it } from 'node:test';
import jwt from 'jsonwebtoken';
import mongoose from 'mongoose';
import { Appointment, ClinicService, Doctor, Review } from '../src/models/index.js';
import { createApiRouter } from '../src/routes/index.js';
import { listRoutes } from '../src/routes/inventory.js';
import { signIn, startTestServer } from './helpers.js';

/**
 * Authorization matrix (GP1 SEC-1, SEC-6; IDOR). The route list is read from
 * the live router, so a new route that forgets its guard fails here:
 *   1. every route is either a reviewed public route or requires a session;
 *   2. every session route answers 401 without a valid session;
 *   3. admin routes refuse every other role; patient-only routes refuse staff;
 *   4. record-level rules: a patient, clinic or doctor cannot read or change
 *      another one's records — and the refused writes change nothing.
 */
let ctx;
let api;
let routes;
const c = {};

/** Reviewed list of routes that need no session (GP1: browsing is public; FR-4 search, FR-1/FR-2 entry points). */
const PUBLIC_ROUTES = [
  'GET /api/health',
  'GET /api/health/db',
  'POST /api/auth/login',
  'POST /api/auth/register/check',
  'POST /api/auth/register',
  'POST /api/auth/logout',
  'POST /api/auth/forgot-password',
  'POST /api/auth/reset-password',
  'GET /api/specialties',
  'GET /api/treatments',
  'GET /api/treatments/popular',
  'GET /api/treatments/:id',
  'GET /api/search/suggestions',
  'GET /api/recommendations',
  'GET /api/clinics',
  'GET /api/clinics/stats',
  'GET /api/clinics/featured',
  'POST /api/clinics/register',
  'GET /api/doctors',
  'GET /api/doctors/specializations',
  'GET /api/doctors/:id',
  'GET /api/availability',
  'GET /api/availability/slots',
  'GET /api/reviews/featured',
];
/** Public routes that show more to a signed-in owner (e.g. an unverified clinic to its own staff). */
const OPTIONAL_SESSION_ROUTES = ['GET /api/clinics/:id', 'GET /api/clinics/:clinicId/services', 'GET /api/clinics/:clinicId/reviews'];

const key = (route) => `${route.method} ${route.path}`;
const concrete = (path) => path.replace(/^\/api/, '').replace(/:[A-Za-z]+/g, 'dermaart');
const call = (cookie, method, path, body) => api(`/api${path}`, { method, cookie, ...(method === 'GET' || method === 'DELETE' ? {} : { body: body ?? {} }) });
const futureDate = (days) => new Date(Date.now() + days * 86_400_000).toISOString().slice(0, 10);

/** A fingerprint of every collection the refused writes could touch. */
async function fingerprint() {
  const names = ['clinics', 'clinicservices', 'doctors', 'doctorschedules', 'doctorleaves', 'appointments', 'slotreservations', 'reviews', 'notifications', 'savedclinics', 'treatments'];
  const hash = createHash('sha256');
  for (const name of names) hash.update(JSON.stringify(await mongoose.connection.db.collection(name).find().sort({ _id: 1 }).toArray()));
  return hash.digest('hex');
}

before(async () => {
  ctx = await startTestServer();
  api = ctx.api;
  routes = listRoutes(createApiRouter(ctx.config));
  [c.sara, c.nouf, c.manager, c.otherManager, c.admin, c.reem, c.tariq] = await Promise.all([
    signIn(api, 'sara@demo.sa'),
    signIn(api, 'nouf.b@mail.sa'),
    signIn(api, 'manager@dermaart.sa', { portal: 'clinic' }),
    signIn(api, 'ops@lauraskin.sa', { portal: 'clinic' }),
    signIn(api, 'admin@aestheticclinichub.sa', { portal: 'clinic' }),
    signIn(api, 'reem.alsaud@dermaart.sa', { portal: 'practitioner' }),
    signIn(api, 'tariq.k@dermaart.sa', { portal: 'practitioner' }),
  ]);
});
after(() => ctx?.stop());

describe('route guards (read from the live router)', () => {
  it('has 82 routes, and every one is a reviewed public route or requires a session', () => {
    assert.equal(routes.length, 82, 'update this test (and docs/backend-mapping.md §2) when routes are added or removed');
    assert.deepEqual(routes.filter((route) => route.access === 'public').map(key).sort(), [...PUBLIC_ROUTES].sort());
    assert.deepEqual(routes.filter((route) => route.access === 'optional session').map(key).sort(), [...OPTIONAL_SESSION_ROUTES].sort());
    for (const route of routes.filter((item) => item.path.startsWith('/api/admin'))) assert.equal(route.roles, 'admin', key(route));
  });

  it('answers 401 on every session route without a session, or with a forged one', async () => {
    const forged = `ach_session=${jwt.sign({ sub: 'usr-sara-al-muqrin', tv: 0 }, 'not-the-server-secret-'.repeat(3), { algorithm: 'HS256', issuer: 'aesthetic-clinic-hub', expiresIn: 600 })}`;
    const protectedRoutes = routes.filter((route) => route.access === 'session');
    assert.equal(protectedRoutes.length, 55);
    for (const route of protectedRoutes) {
      for (const cookie of [undefined, forged]) {
        const result = await call(cookie, route.method, concrete(route.path));
        assert.equal(result.status, 401, `${key(route)} ${cookie ? 'forged' : 'anonymous'} → ${result.status} ${result.text.slice(0, 120)}`);
        assert.equal(result.body?.data, undefined, `${key(route)} returns no data`);
      }
    }
  });

  it('refuses every admin route to patients, clinic staff and doctors', async () => {
    const adminRoutes = routes.filter((route) => route.path.startsWith('/api/admin'));
    assert.equal(adminRoutes.length, 14);
    for (const route of adminRoutes) {
      for (const role of ['sara', 'manager', 'reem']) {
        const result = await call(c[role], route.method, concrete(route.path));
        assert.equal(result.status, 403, `${key(route)} as ${role} → ${result.status}`);
      }
    }
  });

  it('refuses patient-only routes to staff and admins', async () => {
    const patientRoutes = routes.filter((route) => route.roles === 'patient');
    assert.deepEqual(patientRoutes.map(key).sort(), ['GET /api/me/appointments', 'GET /api/me/reviewable-appointments', 'GET /api/me/reviews']);
    for (const route of patientRoutes) {
      for (const role of ['manager', 'reem', 'admin']) assert.equal((await call(c[role], route.method, concrete(route.path))).status, 403, `${key(route)} as ${role}`);
    }
  });
});

describe('record-level access (IDOR)', () => {
  it('keeps every patient, clinic and doctor out of records that are not theirs — and the refused writes change nothing', async () => {
    const lauraService = await ClinicService.findOne({ clinicId: 'laura-skin' }).lean();
    const lauraDoctor = await Doctor.findOne({ clinicIds: 'laura-skin', primaryClinicId: { $ne: 'dermaart' } }).lean();
    const lauraVisit = await Appointment.findOne({ clinicId: 'laura-skin' }).lean();
    const saraVisit = await Appointment.findOne({ userId: 'usr-sara-al-muqrin', status: { $in: ['pending', 'confirmed'] } }).lean();
    const reemOnlyVisit = await Appointment.findOne({ clinicId: 'dermaart', doctorId: 'doc-reem-al-saud' }).lean();
    const lauraReview = await Review.findOne({ clinicId: 'laura-skin' }).lean();
    for (const [name, value] of Object.entries({ lauraService, lauraDoctor, lauraVisit, saraVisit, reemOnlyVisit })) assert.ok(value, `seed has ${name}`);

    const newTime = { date: futureDate(10), slot: '10:00' };
    const specialist = { name: 'Dr. Not Theirs', title: 'Consultant Dermatologist', specialization: 'Dermatology', gender: 'female', scfhsLicense: 'SCFHS-99-MD-00001', experienceYears: 5, consultationFee: 300, languages: ['en'], bio: 'A specialist profile used only by the authorization test.' };
    const attempts = [
      // Another clinic's staff (DermaArt manager → Laura Skin)
      ['manager', 'GET', '/clinics/laura-skin/dashboard'],
      ['manager', 'GET', '/clinics/laura-skin/appointments'],
      ['manager', 'GET', '/clinics/laura-skin/patients'],
      ['manager', 'GET', '/clinics/laura-skin/doctors'],
      ['manager', 'GET', '/clinics/laura-skin/schedules'],
      ['manager', 'PATCH', `/clinics/laura-skin/services/${lauraService._id}`, {}],
      ['manager', 'PATCH', `/clinic-services/${lauraService._id}`, { isAvailable: false }],
      ['manager', 'DELETE', `/clinic-services/${lauraService._id}`],
      ['manager', 'POST', '/clinics/laura-skin/doctors', specialist],
      ['manager', 'PATCH', `/clinics/laura-skin/doctors/${lauraDoctor._id}`, specialist],
      ['manager', 'DELETE', `/clinics/laura-skin/doctors/${lauraDoctor._id}`],
      ['manager', 'GET', `/appointments/${lauraVisit._id}`],
      ['manager', 'PATCH', `/appointments/${lauraVisit._id}/status`, { status: 'cancelled', reason: 'Not our booking' }],
      ['manager', 'PATCH', `/appointments/${lauraVisit._id}/propose`, newTime],
      ...(lauraReview ? [['manager', 'POST', `/reviews/${lauraReview._id}/reply`, { text: 'A reply from the wrong clinic.' }]] : []),
      // A doctor who does not treat the patient / another doctor's workstation
      ['tariq', 'GET', '/doctors/doc-reem-al-saud/schedule'],
      ['tariq', 'GET', '/doctors/doc-reem-al-saud/appointments'],
      ['tariq', 'POST', '/doctors/doc-reem-al-saud/leave', { startDate: futureDate(20), endDate: futureDate(21), reason: 'Not mine' }],
      ['tariq', 'GET', `/appointments/${reemOnlyVisit._id}`],
      ['tariq', 'PATCH', `/appointments/${reemOnlyVisit._id}/propose`, newTime],
      // Another patient
      ['nouf', 'GET', `/appointments/${saraVisit._id}`],
      ['nouf', 'PATCH', `/appointments/${saraVisit._id}/reschedule`, newTime],
      ['nouf', 'GET', `/appointments/${saraVisit._id}/reschedule-slots?date=${newTime.date}`],
      ['nouf', 'PATCH', `/appointments/${saraVisit._id}/proposal`, { accept: true }],
      ['nouf', 'PATCH', `/appointments/${saraVisit._id}/cancel`, {}],
      // A patient on staff tools
      ['sara', 'GET', '/clinics/dermaart/appointments'],
      ['sara', 'GET', '/clinics/dermaart/patients'],
      ['sara', 'GET', '/clinics/dermaart/doctors'],
      ['sara', 'GET', '/clinics/dermaart/schedules'],
      ['sara', 'GET', '/doctors/doc-reem-al-saud/appointments'],
      ['sara', 'GET', '/doctors/doc-reem-al-saud/schedule'],
      ['sara', 'PATCH', `/appointments/${saraVisit._id}/status`, { status: 'confirmed' }],
      ['sara', 'PATCH', `/appointments/${saraVisit._id}/propose`, newTime],
      ['sara', 'PATCH', `/clinic-services/${lauraService._id}`, { isAvailable: false }],
    ];

    const before = await fingerprint();
    const unexpected = [];
    for (const [who, method, path, body] of attempts) {
      const result = await call(c[who], method, path, body);
      if (![403, 404].includes(result.status) || result.body?.data !== undefined) unexpected.push(`${who} ${method} ${path} → ${result.status} ${result.text.slice(0, 160)}`);
    }
    assert.deepEqual(unexpected, [], 'each attempt is refused with 403/404 and no data');
    assert.equal(await fingerprint(), before, 'no refused request changed any record');
  });

  it('still lets the owners use the same routes (the matrix is not passing because everything is closed)', async () => {
    const saraVisit = await Appointment.findOne({ userId: 'usr-sara-al-muqrin', status: { $in: ['pending', 'confirmed'] } }).lean();
    assert.equal((await call(c.sara, 'GET', `/appointments/${saraVisit._id}`)).status, 200);
    assert.equal((await call(c.manager, 'GET', '/clinics/dermaart/appointments')).status, 200);
    assert.equal((await call(c.otherManager, 'GET', '/clinics/laura-skin/dashboard')).status, 200);
    assert.equal((await call(c.reem, 'GET', '/doctors/doc-reem-al-saud/schedule')).status, 200);
    assert.equal((await call(c.admin, 'GET', '/admin/overview')).status, 200);
  });
});

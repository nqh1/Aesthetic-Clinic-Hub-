import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, describe, it } from 'node:test';
import { Appointment, Clinic, ClinicService, Doctor, User } from '../src/models/index.js';
import { addDays, dayOfWeek, todayKey } from '../src/utils/time.js';
import { signIn, startTestServer, TEST_PASSWORD } from './helpers.js';

/**
 * Real-data readiness (Phase 7): a brand-new clinic goes from application to
 * a booked, persisted appointment through the API only — the validated
 * workflows a real clinic would use, no seed shortcuts. The records are test
 * fixtures (".test" domains, made-up licence numbers), not real-world data.
 */
let ctx;
let api;
const NEW = {
  email: 'owner@onboarding-clinic.test',
  password: 'Onboard-pass-2026',
  name: 'Onboarding Test Clinic',
  license: 'MOH-77881-RUH',
};
const state = {};

function nextSunday(minAhead) {
  let key = addDays(todayKey(), minAhead);
  while (dayOfWeek(key) !== 0) key = addDays(key, 1);
  return key;
}

before(async () => {
  ctx = await startTestServer();
  api = ctx.api;
});
after(() => ctx?.stop());

describe('bootstrapping a real database', () => {
  it('creates the first administrator (never a demo account) and refuses duplicates and weak passwords', async () => {
    const { createAdministrator } = await import('../src/db/admin.js');
    assert.deepEqual((await createAdministrator({ name: 'Ops Admin', email: 'ops.admin@example.test', password: 'short' })).created, false);
    const result = await createAdministrator({ name: 'Ops Admin', email: 'ops.admin@example.test', password: 'Admin-pass-2026' });
    assert.equal(result.created, true, result.problems.join());
    const stored = await User.findById(result.id).select('+passwordHash').lean();
    assert.equal(stored.role, 'admin');
    assert.equal(stored.isDemo, false);
    assert.match(stored.passwordHash, /^\$argon2id\$/);
    assert.match((await createAdministrator({ name: 'Ops Admin', email: 'OPS.ADMIN@example.test', password: 'Admin-pass-2026' })).problems.join(), /already exists/);
    const cookie = await signIn(api, 'ops.admin@example.test', { portal: 'clinic', password: 'Admin-pass-2026' });
    assert.equal((await api('/api/admin/overview', { cookie })).status, 200);
  });
});

describe('a new clinic, from application to a booked visit', () => {
  it('applies through the public form; the application is validated and stays hidden until approved', async () => {
    const body = {
      nameEn: NEW.name,
      nameAr: 'عيادة اختبار',
      mohLicense: NEW.license,
      crNumber: '1010998877',
      specialtyLabel: 'Dermatology',
      directorName: 'Dr. Test Director',
      scfhsLicense: 'SCFHS-26-MD-77881',
      email: NEW.email,
      mobile: '0559998877',
      password: NEW.password,
      district: 'olaya',
      districtName: 'Al Olaya',
      address: 'Test Street 1, Al Olaya, Riyadh',
      amenities: [],
      documents: [
        { type: 'MOH Facility License', fileName: 'licence.pdf', size: '120 KB' },
        { type: 'Balady Municipal Permit', fileName: 'balady.pdf', size: '90 KB' },
      ],
    };
    const invalid = await api('/api/clinics/register', { method: 'POST', body: { ...body, mohLicense: 'not-a-licence', crNumber: '12' } });
    assert.equal(invalid.status, 400);
    assert.ok(invalid.body.errors.mohLicense && invalid.body.errors.crNumber, 'field errors for bad licence and CR numbers');

    const created = await api('/api/clinics/register', { method: 'POST', body });
    assert.equal(created.status, 201, created.text);
    const clinic = await Clinic.findOne({ licenseNumber: NEW.license }).lean();
    assert.equal(clinic.verificationStatus, 'pending');
    assert.doesNotMatch(clinic.description, /licensed by|Ministry of Health/i, 'the generated profile text claims no licensing the platform has not verified');
    state.clinicId = clinic._id;
    assert.equal((await api(`/api/clinics/${state.clinicId}`)).status, 404, 'FR-3: not public before approval');
    const search = await api(`/api/clinics?q=${encodeURIComponent(NEW.name)}`);
    assert.equal(search.body.data.items.length, 0);

    const duplicate = await api('/api/clinics/register', { method: 'POST', body: { ...body, email: 'other@onboarding-clinic.test', mobile: '0559998866' } });
    assert.equal(duplicate.status, 400, 'the same MOH licence cannot register twice');
    const owner = await User.findOne({ email: NEW.email }).select('+passwordHash isDemo').lean();
    assert.equal(owner.isDemo, false, 'real sign-ups are never demo accounts');
    assert.match(owner.passwordHash, /^\$argon2id\$/);
  });

  it('an administrator approves it', async () => {
    const admin = await signIn(api, 'admin@aestheticclinichub.sa', { portal: 'clinic' });
    const approved = await api(`/api/admin/clinics/${state.clinicId}/status`, { method: 'PATCH', cookie: admin, body: { status: 'verified' } });
    assert.equal(approved.status, 200, approved.text);
    assert.equal((await api(`/api/clinics/${state.clinicId}`)).status, 200, 'now public');
  });

  it('the clinic adds a specialist, working hours and a priced treatment listing', async () => {
    state.owner = await signIn(api, NEW.email, { portal: 'clinic', password: NEW.password });
    const doctor = await api(`/api/clinics/${state.clinicId}/doctors`, {
      method: 'POST',
      cookie: state.owner,
      body: { name: 'Test Specialist', title: 'Consultant Dermatologist', specialization: 'Dermatology', gender: 'female', scfhsLicense: 'SCFHS-26-MD-55123', experienceYears: 8, consultationFee: 400, languages: ['ar', 'en'], bio: 'A test specialist created by the onboarding test.' },
    });
    assert.equal(doctor.status, 201, doctor.text);
    state.doctorId = doctor.body.data.id;
    const hours = await api(`/api/doctors/${state.doctorId}/schedule`, { method: 'PUT', cookie: state.owner, body: { clinicId: state.clinicId, blocks: [{ dayOfWeek: 0, start: '12:00', end: '17:00' }] } });
    assert.equal(hours.status, 200, hours.text);

    const badListing = await api(`/api/clinics/${state.clinicId}/services`, {
      method: 'POST',
      cookie: state.owner,
      body: { treatmentId: 'botox-anti-wrinkle', title: 'Test botox listing', description: 'A treatment listing created by the onboarding test.', priceMin: 900, priceMax: 800, durationMinutes: 45, doctorIds: [state.doctorId] },
    });
    assert.equal(badListing.status, 400, 'maximum price must not be below the minimum');
    const listing = await api(`/api/clinics/${state.clinicId}/services`, {
      method: 'POST',
      cookie: state.owner,
      body: { treatmentId: 'botox-anti-wrinkle', title: 'Test botox listing', description: 'A treatment listing created by the onboarding test.', priceMin: 950, priceMax: 1100, durationMinutes: 45, doctorIds: [state.doctorId] },
    });
    assert.equal(listing.status, 201, listing.text);
    state.serviceId = listing.body.data.id;
    const stored = await ClinicService.findById(state.serviceId).lean();
    assert.deepEqual([stored.priceMin, stored.priceMax, stored.durationMinutes], [950, 1100, 45]);
  });

  it('patients find it: search, the treatment price comparison and bookable times', async () => {
    const search = await api(`/api/clinics?q=${encodeURIComponent(NEW.name)}`);
    assert.deepEqual(search.body.data.items.map((item) => item.id), [state.clinicId]);
    const treatment = await api('/api/treatments/botox-anti-wrinkle');
    const offer = treatment.body.data.offers.find((item) => item.clinic.id === state.clinicId);
    assert.ok(offer, 'the new clinic appears in the price comparison');
    assert.equal(offer.price ?? offer.priceMin, 950);
    state.date = nextSunday(21);
    const slots = await api(`/api/availability/slots?clinicId=${state.clinicId}&clinicServiceId=${state.serviceId}&doctorId=${state.doctorId}&date=${state.date}`);
    assert.equal(slots.status, 200, slots.text);
    const free = slots.body.data.filter((item) => item.status === 'available').map((item) => item.slot);
    assert.ok(free.length > 0, 'times inside the specialist’s Sunday hours');
    assert.ok(free.every((slot) => slot >= '12:00' && slot <= '16:15'), `a 45-minute visit must end by 17:00 (got ${free.join(', ')})`);
    state.slot = free[0];
    const monday = addDays(state.date, 1);
    const off = await api(`/api/availability/slots?clinicId=${state.clinicId}&clinicServiceId=${state.serviceId}&doctorId=${state.doctorId}&date=${monday}`);
    assert.equal(off.body.data.filter((item) => item.status === 'available').length, 0, 'no hours on Monday → nothing bookable');
  });

  it('a newly registered patient books it at the listing’s price and duration; the clinic accepts', async () => {
    const registered = await api('/api/auth/register', { method: 'POST', body: { name: 'Onboarding Patient', email: 'patient@onboarding-clinic.test', phone: '0557776655', password: TEST_PASSWORD, district: 'olaya', preferences: {} } });
    assert.equal(registered.status, 201, registered.text);
    const booked = await api('/api/appointments', {
      method: 'POST',
      cookie: registered.cookie,
      body: { clinicId: state.clinicId, clinicServiceId: state.serviceId, doctorId: state.doctorId, dateKey: state.date, slot: state.slot, idempotencyKey: `onboard-${randomUUID()}` },
    });
    assert.equal(booked.status, 201, booked.text);
    const appointment = await Appointment.findById(booked.body.data.id).lean();
    assert.equal(appointment.status, 'pending');
    assert.equal(appointment.priceCharged, 950, 'price from the clinic listing, not the catalog');
    assert.equal(appointment.durationMinutes, 45, 'duration from the clinic listing');
    const accepted = await api(`/api/appointments/${appointment._id}/status`, { method: 'PATCH', cookie: state.owner, body: { status: 'confirmed' } });
    assert.equal(accepted.status, 200, accepted.text);
    assert.equal((await Appointment.findById(appointment._id).lean()).status, 'confirmed');
    const again = await api(`/api/availability/slots?clinicId=${state.clinicId}&clinicServiceId=${state.serviceId}&doctorId=${state.doctorId}&date=${state.date}`);
    assert.notEqual(again.body.data.find((item) => item.slot === state.slot)?.status, 'available', 'the time is no longer offered');
  });

  it('suspending the clinic or the doctor stops new bookings', async () => {
    const admin = await signIn(api, 'admin@aestheticclinichub.sa', { portal: 'clinic' });
    assert.equal((await api(`/api/admin/doctors/${state.doctorId}/status`, { method: 'PATCH', cookie: admin, body: { status: 'inactive' } })).status, 200);
    const noDoctor = await api(`/api/availability/slots?clinicId=${state.clinicId}&clinicServiceId=${state.serviceId}&doctorId=${state.doctorId}&date=${nextSunday(28)}`);
    const offered = Array.isArray(noDoctor.body?.data) ? noDoctor.body.data.filter((item) => item.status === 'available') : [];
    assert.ok(noDoctor.status >= 400 || offered.length === 0, `an inactive doctor is not bookable (${noDoctor.status} ${noDoctor.text.slice(0, 120)})`);
    assert.equal((await Doctor.findById(state.doctorId).lean()).status, 'inactive');
    assert.equal((await api(`/api/admin/clinics/${state.clinicId}/status`, { method: 'PATCH', cookie: admin, body: { status: 'suspended', reason: 'Onboarding test' } })).status, 200);
    assert.equal((await api(`/api/clinics/${state.clinicId}`)).status, 404, 'a suspended clinic leaves the public directory');
  });
});

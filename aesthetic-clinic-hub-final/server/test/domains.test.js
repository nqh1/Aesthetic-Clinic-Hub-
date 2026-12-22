import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, describe, it } from 'node:test';
import { Appointment, Clinic, ClinicService, Doctor, DoctorSchedule, Review } from '../src/models/index.js';
import { setNow } from '../src/utils/clock.js';
import { addDays, dayOfWeek, todayKey, toScheduledAt } from '../src/utils/time.js';
import { assertNoSecrets, signIn, startTestServer } from './helpers.js';

/**
 * Reviews (FR-8), the clinic portal (FR-3 registration, menu, profile,
 * dashboard), doctors (roster, schedules, leave, workstation) and admin
 * oversight — HTTP → services → MongoDB on a seeded "<db>_test" database.
 */
let ctx;
let api;
const c = {};

function weekday(dow, minAhead) {
  let key = addDays(todayKey(), minAhead);
  while (dayOfWeek(key) !== dow) key = addDays(key, 1);
  return key;
}
const book = (cookie, body) => api('/api/appointments', { method: 'POST', cookie, body: { clinicId: 'dermaart', clinicServiceId: 'cs-dermaart-botox', doctorId: 'any', idempotencyKey: `t-${randomUUID()}`, ...body } });
const setStatus = (cookie, id, status) => api(`/api/appointments/${id}/status`, { method: 'PATCH', cookie, body: { status } });

/** Books, confirms and completes a visit (clock pinned to the visit day), returning the appointment id. */
async function completedVisit(patient, { dateKey, slot, doctorId = 'doc-reem-al-saud' }) {
  const id = (await book(patient, { doctorId, dateKey, slot })).body.data.id;
  await setStatus(c.manager, id, 'confirmed');
  try {
    setNow(toScheduledAt(dateKey, '09:00'));
    // Signed in on the visit day: today's session would be past the 60-day inactivity timeout by then (Phase 7).
    const managerThatDay = await signIn(api, 'manager@dermaart.sa', { portal: 'clinic' });
    for (const status of ['checked_in', 'in_session', 'completed']) assert.equal((await setStatus(managerThatDay, id, status)).status, 200);
  } finally {
    setNow(null);
  }
  return id;
}

before(async () => {
  ctx = await startTestServer();
  api = ctx.api;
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
after(async () => {
  setNow(null);
  await ctx?.stop();
});

describe('reviews (FR-8)', () => {
  const review = (cookie, appointmentId, extra = {}) =>
    api('/api/reviews', {
      method: 'POST',
      cookie,
      body: { appointmentId, rating: 5, subRatings: { cleanliness: 5, consultation: 5, results: 4, punctuality: 5 }, description: 'Calm, precise and very professional from start to finish.', ...extra },
    });

  it('only a completed visit of your own can be reviewed, once', async () => {
    const day = weekday(1, 70);
    const visit = await completedVisit(c.sara, { dateKey: day, slot: '12:15' });
    const reviewable = await api('/api/me/reviewable-appointments', { cookie: c.sara });
    assert.ok(reviewable.body.data.some((item) => item.id === visit), 'the completed visit becomes reviewable');

    const upcoming = (await book(c.sara, { doctorId: 'doc-reem-al-saud', dateKey: day, slot: '14:00' })).body.data.id;
    assert.equal((await review(c.sara, upcoming)).status, 400, 'not completed yet');
    assert.equal((await review(c.nouf, visit)).status, 404, 'someone else’s visit');
    assert.equal((await review(c.manager, visit)).status, 403);
    const invalid = await review(c.sara, visit, { rating: 6, description: 'Too short' });
    assert.equal(invalid.status, 400);
    assert.ok(invalid.body.errors.rating && invalid.body.errors.description);

    const [first, second] = await Promise.all([review(c.sara, visit), review(c.sara, visit)]);
    assert.deepEqual([first.status, second.status].sort(), [201, 409], 'simultaneous duplicates: one review');
    const created = [first, second].find((r) => r.status === 201).body.data;
    assert.equal(created.status, 'pending', 'moderated before it is public');
    assert.equal(created.isVerifiedPatient, true);
    assert.equal(created.doctorId, 'doc-reem-al-saud');
    assert.ok(!(await api('/api/me/reviewable-appointments', { cookie: c.sara })).body.data.some((item) => item.id === visit));
    assert.ok((await api('/api/me/reviews', { cookie: c.sara })).body.data.some((item) => item.id === created.id));
  });

  it('moderation publishes a review and the derived ratings follow', async () => {
    const visit = await completedVisit(c.nouf, { dateKey: weekday(3, 70), slot: '12:15' });
    const created = (await review(c.nouf, visit, { rating: 1, subRatings: { cleanliness: 1, consultation: 1, results: 1, punctuality: 1 }, description: 'The wait was long and nobody explained the delay to me.' })).body.data;
    const before = (await api('/api/clinics/dermaart')).body.data;
    const publicAll = (await api('/api/clinics/dermaart/reviews?status=all&pageSize=100')).body.data;
    assert.ok(publicAll.items.every((item) => item.status === 'approved'), 'the public only ever sees published reviews');
    const staffPending = (await api('/api/clinics/dermaart/reviews?status=pending', { cookie: c.manager })).body.data;
    assert.ok(staffPending.items.some((item) => item.id === created.id), 'the clinic sees its moderation queue');

    assert.equal((await api(`/api/admin/reviews/${created.id}/status`, { method: 'PATCH', cookie: c.manager, body: { status: 'approved' } })).status, 403);
    const approved = await api(`/api/admin/reviews/${created.id}/status`, { method: 'PATCH', cookie: c.admin, body: { status: 'approved' } });
    assert.equal(approved.body.data.status, 'approved');
    const after = (await api('/api/clinics/dermaart')).body.data;
    assert.equal(after.reviewCount, before.reviewCount + 1);
    assert.ok(after.rating < before.rating, 'a 1-star review lowers the derived rating');
    const queue = (await api('/api/admin/reviews?status=pending', { cookie: c.admin })).body.data;
    assert.ok(!queue.items.some((item) => item.id === created.id));
    assert.ok(queue.counts.approved > 0 && queue.counts.all >= queue.counts.approved);
  });

  it('the clinic answers its own published reviews once', async () => {
    const target = await Review.findOne({ clinicId: 'dermaart', status: 'approved', reply: null }).lean();
    assert.equal((await api(`/api/reviews/${target._id}/reply`, { method: 'POST', cookie: c.manager, body: { text: 'Too short' } })).status, 400);
    assert.equal((await api(`/api/reviews/${target._id}/reply`, { method: 'POST', cookie: c.otherManager, body: { text: 'Thank you for your kind words.' } })).status, 404);
    const replied = await api(`/api/reviews/${target._id}/reply`, { method: 'POST', cookie: c.manager, body: { text: 'Thank you for trusting our team with your care.' } });
    assert.equal(replied.status, 200);
    assert.equal(replied.body.data.reply.authorName, 'DermaArt Luxury Clinic Manager');
    assert.equal((await api(`/api/reviews/${target._id}/reply`, { method: 'POST', cookie: c.manager, body: { text: 'A second public answer.' } })).status, 409);
    const pending = await Review.findOne({ clinicId: 'dermaart', status: 'pending' }).lean();
    if (pending) assert.equal((await api(`/api/reviews/${pending._id}/reply`, { method: 'POST', cookie: c.manager, body: { text: 'Thank you for your feedback.' } })).status, 400);
    const featured = (await api('/api/reviews/featured?limit=3')).body.data;
    assert.ok(featured.length > 0 && featured.every((item) => item.featured && item.status === 'approved'));
  });
});

describe('clinic portal', () => {
  it('serves featured clinics in their curated order', async () => {
    const featured = (await api('/api/clinics/featured?limit=3')).body.data;
    assert.deepEqual(featured.map((clinic) => clinic.id), ['dermaart', 'laura-skin', 'elysian']);
  });

  it('manages the treatment menu with the same rules as the mock', async () => {
    const listing = { treatmentId: 'chemical-peel', title: 'Signature Brightening Peel', description: 'A layered peel protocol tailored to Riyadh sun exposure and skin type.', priceMin: 700, priceMax: 900, durationMinutes: 40, doctorIds: ['doc-mona-al-husseini'] };
    const catalog = await (await import('../src/models/index.js')).Treatment.findOne({ _id: { $nin: (await ClinicService.find({ clinicId: 'dermaart' }).lean()).map((s) => s.treatmentId) } }).lean();
    listing.treatmentId = catalog._id;
    assert.equal((await api('/api/clinics/dermaart/services', { method: 'POST', cookie: c.otherManager, body: listing })).status, 403);
    assert.equal((await api('/api/clinics/dermaart/services', { method: 'POST', cookie: c.manager, body: { ...listing, priceMax: 500 } })).status, 400, 'max price below min');
    const foreignDoctor = await api('/api/clinics/dermaart/services', { method: 'POST', cookie: c.manager, body: { ...listing, doctorIds: ['doc-maha-al-qahtani'] } });
    assert.equal(foreignDoctor.status, 400);
    assert.ok(foreignDoctor.body.errors.doctorIds);
    const created = await api('/api/clinics/dermaart/services', { method: 'POST', cookie: c.manager, body: listing });
    assert.equal(created.status, 201, created.text);
    assert.equal(created.body.data.highlights[0].label, '40 mins');
    assert.equal((await api('/api/clinics/dermaart/services', { method: 'POST', cookie: c.manager, body: listing })).status, 409, 'one listing per treatment');
    const id = created.body.data.id;
    const edited = await api(`/api/clinics/dermaart/services/${id}`, { method: 'PATCH', cookie: c.manager, body: { priceMin: 750, durationMinutes: 50 } });
    assert.equal(edited.body.data.priceMin, 750);
    assert.equal(edited.body.data.highlights[0].label, '50 mins');

    // Pausing stops new bookings; a booked listing cannot be removed; an unused one is deleted outright.
    const sunday = weekday(0, 63);
    assert.equal((await book(c.sara, { clinicServiceId: id, dateKey: sunday, slot: '12:15' })).status, 201);
    assert.equal((await api(`/api/clinic-services/${id}`, { method: 'PATCH', cookie: c.manager, body: { isAvailable: false } })).body.data.isAvailable, false);
    assert.equal((await book(c.nouf, { clinicServiceId: id, dateKey: sunday, slot: '14:00' })).status, 400);
    assert.ok(!(await api('/api/clinics/dermaart/services')).body.data.some((item) => item.id === id), 'paused listings are hidden from the public');
    assert.ok((await api('/api/clinics/dermaart/services?includeUnavailable=true', { cookie: c.manager })).body.data.some((item) => item.id === id));
    const blocked = await api(`/api/clinic-services/${id}`, { method: 'DELETE', cookie: c.manager });
    assert.equal(blocked.status, 409);
    assert.match(blocked.body.message, /upcoming booking/);
    await Appointment.updateMany({ clinicServiceId: id }, { $set: { status: 'cancelled', holdsSlot: false, cancelledAt: new Date() } });
    assert.equal((await api(`/api/clinic-services/${id}`, { method: 'DELETE', cookie: c.manager })).status, 200);
    assert.equal((await ClinicService.findById(id).lean()).isArchived, true, 'kept (archived) because it has booking history');
  });

  it('lets the manager edit the public profile, but not verification data', async () => {
    const result = await api('/api/clinics/dermaart', {
      method: 'PATCH',
      cookie: c.manager,
      body: { name: 'DermaArt Luxury Clinic', openingHours: { open: '10:00', close: '16:00', closedDays: [5] }, licenseNumber: 'MOH-00000', verificationStatus: 'pending', features: { weekend: true, mohLicensed: false } },
    });
    assert.equal(result.status, 200, result.text);
    const stored = await Clinic.findById('dermaart').lean();
    assert.equal(stored.openingHours.close, '16:00');
    assert.equal(stored.verificationStatus, 'verified', 'verification is admin-only');
    assert.notEqual(stored.licenseNumber, 'MOH-00000');
    assert.equal(stored.features.mohLicensed, true, 'the MOH badge is not self-declared');
    // New opening hours drive availability immediately.
    const slots = (await api(`/api/availability/slots?clinicId=dermaart&clinicServiceId=cs-dermaart-botox&doctorId=doc-reem-al-saud&date=${weekday(1, 77)}`)).body.data.map((s) => s.slot);
    assert.ok(slots.length > 0 && slots.every((slot) => slot < '15:31'), slots.join(','));
    assert.equal((await api('/api/clinics/dermaart', { method: 'PATCH', cookie: c.manager, body: { openingHours: { open: '18:00', close: '09:00', closedDays: [] } } })).status, 400);
    assert.equal((await api('/api/clinics/dermaart', { method: 'PATCH', cookie: c.otherManager, body: { name: 'Hijacked' } })).status, 403);
    await api('/api/clinics/dermaart', { method: 'PATCH', cookie: c.manager, body: { openingHours: { open: '10:00', close: '22:00', closedDays: [5] } } });
  });

  it('builds the dashboard from real bookings for the clinic team only', async () => {
    const result = await api('/api/clinics/dermaart/dashboard', { cookie: c.manager });
    assert.equal(result.status, 200, result.text);
    const data = result.body.data;
    assert.deepEqual(Object.keys(data).sort(), ['clinic', 'date', 'incoming', 'metrics', 'nextAvailable', 'queue', 'reviews', 'specialists', 'utilization']);
    assert.ok(data.incoming.every((apt) => apt.status === 'pending' && apt.clinic.id === 'dermaart'));
    assert.ok(data.queue.every((apt) => apt.dateKey === todayKey()));
    assert.equal(data.utilization.days.length, 6);
    assert.equal((await api('/api/clinics/dermaart/dashboard', { cookie: c.otherManager })).status, 403);
    assert.equal((await api('/api/clinics/dermaart/dashboard', { cookie: c.sara })).status, 403);
  });

  it('registers a clinic as pending (hidden until an admin verifies it)', async () => {
    const application = {
      nameEn: 'Noor Aesthetics',
      nameAr: 'نور للتجميل',
      mohLicense: 'MOH-55120-RUH',
      crNumber: '1010998877',
      specialtyLabel: 'Dermatology',
      directorName: 'Dr. Noor Al-Rashid',
      scfhsLicense: 'SCFHS-22-MD-55120',
      email: 'director@noor-aesthetics.sa',
      mobile: '0559871234',
      password: 'Noor-2026-secure',
      district: 'malqa',
      districtName: 'Al Malqa',
      address: 'King Salman Road, Building 12',
      amenities: ['valet'],
      documents: [
        { type: 'MOH Facility License', fileName: 'moh.pdf', size: '1.2 MB' },
        { type: 'Balady Municipal Permit', fileName: 'balady.pdf', size: '0.8 MB' },
      ],
    };
    const result = await api('/api/clinics/register', { method: 'POST', body: application });
    assert.equal(result.status, 201, result.text);
    assert.equal(result.body.data.status, 'pending');
    const { clinicId } = result.body.data;
    assert.equal((await api(`/api/clinics/${clinicId}`)).status, 404, 'FR-3: not public until verified');
    const owner = await signIn(api, 'director@noor-aesthetics.sa', { portal: 'clinic', password: 'Noor-2026-secure' });
    assert.equal((await api(`/api/clinics/${clinicId}`, { cookie: owner })).status, 200, 'the owner sees their own application');
    const queue = (await api('/api/admin/clinics?status=pending', { cookie: c.admin })).body.data;
    const entry = queue.find((item) => item.id === clinicId);
    assert.equal(entry.owner.email, 'director@noor-aesthetics.sa');
    assert.equal(entry.documents.length, 2);
    assertNoSecrets(assert, queue);
    const duplicate = await api('/api/clinics/register', { method: 'POST', body: { ...application, email: 'other@noor-aesthetics.sa', mobile: '0559871299' } });
    assert.equal(duplicate.status, 400);
    assert.ok(duplicate.body.errors.mohLicense);
  });
});

describe('doctors', () => {
  it('lists only active doctors at verified clinics, with filters', async () => {
    const all = (await api('/api/doctors?pageSize=100')).body.data;
    assert.ok(all.total > 0 && all.items.every((doc) => doc.status === 'active'));
    const female = (await api('/api/doctors?gender=female&pageSize=100')).body.data.items;
    assert.ok(female.length > 0 && female.every((doc) => doc.gender === 'female'));
    const byFee = (await api('/api/doctors?sort=fee&pageSize=100')).body.data.items.map((doc) => doc.consultationFee);
    assert.deepEqual(byFee, [...byFee].sort((a, b) => a - b));
    const profile = (await api('/api/doctors/doc-reem-al-saud')).body.data;
    assert.ok(profile.services.length > 0 && profile.clinics.some((clinic) => clinic.id === 'dermaart'));
    assert.ok(profile.nextAvailable === null || /^\d{4}-\d{2}-\d{2}$/.test(profile.nextAvailable.dateKey));
    assert.ok((await api('/api/doctors/specializations')).body.data.length > 0);
  });

  it('manages the clinic roster (SCFHS unique; no removal while bookings remain)', async () => {
    const specialist = { name: 'Huda Al-Saleh', title: 'Consultant Dermatologist', specialization: 'Dermatology', gender: 'female', scfhsLicense: 'SCFHS-24-DM-77001', experienceYears: 9, consultationFee: 450, languages: ['ar', 'en'], bio: 'Medical dermatology and gentle laser protocols.' };
    const added = await api('/api/clinics/dermaart/doctors', { method: 'POST', cookie: c.manager, body: specialist });
    assert.equal(added.status, 201, added.text);
    const id = added.body.data.id;
    assert.equal(added.body.data.name, 'Dr. Huda Al-Saleh');
    assert.equal((await DoctorSchedule.findOne({ doctorId: id, clinicId: 'dermaart' }).lean()).blocks.length, 5, 'default Sunday–Thursday hours');
    assert.equal((await api('/api/clinics/dermaart/doctors', { method: 'POST', cookie: c.manager, body: { ...specialist, name: 'Someone Else' } })).status, 400, 'SCFHS licence must be unique');
    assert.equal((await api('/api/clinics/dermaart/doctors', { method: 'POST', cookie: c.otherManager, body: specialist })).status, 403);
    const roster = (await api('/api/clinics/dermaart/doctors', { cookie: c.manager })).body.data;
    assert.ok(roster.some((doc) => doc.id === id && doc.scfhsLicense === 'SCFHS-24-DM-77001'));

    // Give the new specialist a treatment and a booking: removal is then blocked.
    await api('/api/clinics/dermaart/services/cs-dermaart-hydrafacial', { method: 'PATCH', cookie: c.manager, body: { doctorIds: ['doc-mona-al-husseini', id] } });
    const monday = weekday(1, 63);
    const booking = await book(c.sara, { clinicServiceId: 'cs-dermaart-hydrafacial', doctorId: id, dateKey: monday, slot: '12:15' });
    assert.equal(booking.status, 201, booking.text);
    assert.equal((await api(`/api/clinics/dermaart/doctors/${id}`, { method: 'DELETE', cookie: c.manager })).status, 409);
    await api(`/api/appointments/${booking.body.data.id}/cancel`, { method: 'PATCH', cookie: c.sara, body: {} });
    assert.equal((await api(`/api/clinics/dermaart/doctors/${id}`, { method: 'DELETE', cookie: c.manager })).status, 200);
    const removed = await Doctor.findById(id).lean();
    assert.equal(removed.status, 'inactive');
    assert.ok(!(await ClinicService.findById('cs-dermaart-hydrafacial').lean()).doctorIds.includes(id), 'removed from the menu too');
  });

  it('weekly hours: validated, editable by the doctor and their clinic, used by availability', async () => {
    const blocks = [{ dayOfWeek: 2, start: '12:00', end: '16:00' }];
    assert.equal((await api('/api/doctors/doc-tariq-al-khatib/schedule', { method: 'PUT', cookie: c.reem, body: { clinicId: 'dermaart', blocks } })).status, 404, 'another doctor');
    assert.equal((await api('/api/doctors/doc-tariq-al-khatib/schedule', { method: 'PUT', cookie: c.tariq, body: { clinicId: 'dermaart', blocks: [{ dayOfWeek: 2, start: '12:00', end: '15:00' }, { dayOfWeek: 2, start: '14:00', end: '18:00' }] } })).status, 400, 'overlapping blocks');
    const saved = await api('/api/doctors/doc-tariq-al-khatib/schedule', { method: 'PUT', cookie: c.tariq, body: { clinicId: 'dermaart', blocks } });
    assert.equal(saved.status, 200, saved.text);
    const tuesday = weekday(2, 63);
    const sunday = weekday(0, 63);
    const slotsOn = async (date) => (await api(`/api/availability/slots?clinicId=dermaart&clinicServiceId=cs-dermaart-botox&doctorId=doc-tariq-al-khatib&date=${date}`)).body.data.map((s) => s.slot);
    assert.deepEqual(await slotsOn(tuesday), ['12:15', '13:00', '14:00', '15:30']);
    assert.deepEqual(await slotsOn(sunday), [], 'no longer works on Sundays');
    const grid = (await api('/api/clinics/dermaart/schedules?days=7', { cookie: c.manager })).body.data;
    assert.ok(grid.every((row) => row.days.length === 7 && row.doctor.id));
    assert.ok((await api('/api/doctors/doc-tariq-al-khatib/schedule', { cookie: c.manager })).body.data.schedules.some((row) => row.clinic === 'DermaArt Luxury Clinic'));
  });

  it('leave: not in the past, not over bookings, and removes the days from availability', async () => {
    const thursday = weekday(4, 63);
    assert.equal((await api('/api/doctors/doc-reem-al-saud/leave', { method: 'POST', cookie: c.reem, body: { startDate: addDays(todayKey(), -1), endDate: todayKey(), reason: 'Travel' } })).status, 400);
    const booking = (await book(c.sara, { doctorId: 'doc-reem-al-saud', dateKey: thursday, slot: '12:15' })).body.data;
    const blocked = await api('/api/doctors/doc-reem-al-saud/leave', { method: 'POST', cookie: c.reem, body: { startDate: thursday, endDate: thursday, reason: 'Conference' } });
    assert.equal(blocked.status, 409);
    assert.match(blocked.body.message, /1 active booking/);
    await api(`/api/appointments/${booking.id}/cancel`, { method: 'PATCH', cookie: c.sara, body: {} });
    const leave = await api('/api/doctors/doc-reem-al-saud/leave', { method: 'POST', cookie: c.manager, body: { startDate: thursday, endDate: thursday, reason: 'Conference' } });
    assert.equal(leave.status, 201, leave.text);
    const slots = (await api(`/api/availability/slots?clinicId=dermaart&clinicServiceId=cs-dermaart-botox&doctorId=doc-reem-al-saud&date=${thursday}`)).body.data;
    assert.deepEqual(slots, []);
    assert.equal((await api('/api/doctors/doc-reem-al-saud/leave', { method: 'POST', cookie: c.reem, body: { startDate: thursday, endDate: thursday, reason: 'Again' } })).status, 400, 'overlapping leave');
    assert.equal((await api(`/api/doctor-leave/${leave.body.data.id}`, { method: 'DELETE', cookie: c.tariq })).status, 404, 'another doctor');
    assert.equal((await api(`/api/doctor-leave/${leave.body.data.id}`, { method: 'DELETE', cookie: c.reem })).status, 200);
  });

  it('workstation, own profile and admin oversight', async () => {
    const dashboard = await api('/api/doctors/doc-reem-al-saud/dashboard', { cookie: c.reem });
    assert.equal(dashboard.status, 200);
    assert.deepEqual(Object.keys(dashboard.body.data.metrics).sort(), ['completedToday', 'pending', 'rating', 'reviewCount', 'today', 'week']);
    assert.equal((await api('/api/doctors/doc-reem-al-saud/dashboard', { cookie: c.tariq })).status, 403);

    const profile = await api('/api/doctors/doc-reem-al-saud', { method: 'PATCH', cookie: c.reem, body: { headline: 'Facial balancing & skin quality', scfhsLicense: 'SCFHS-HIJACK', status: 'suspended' } });
    assert.equal(profile.status, 200, profile.text);
    const stored = await Doctor.findById('doc-reem-al-saud').lean();
    assert.equal(stored.headline, 'Facial balancing & skin quality');
    assert.notEqual(stored.scfhsLicense, 'SCFHS-HIJACK');
    assert.equal(stored.status, 'active');
    assert.equal((await api('/api/doctors/doc-reem-al-saud', { method: 'PATCH', cookie: c.tariq, body: { headline: 'Nope' } })).status, 403);

    const list = (await api('/api/admin/doctors?status=all', { cookie: c.admin })).body.data;
    assert.ok(list.some((doc) => doc.id === 'doc-reem-al-saud' && doc.scfhsLicense));
    assert.equal((await api('/api/admin/doctors/doc-tariq-al-khatib/status', { method: 'PATCH', cookie: c.admin, body: { status: 'inactive' } })).body.data.status, 'inactive');
    const notBookable = await api(`/api/availability/slots?clinicId=dermaart&clinicServiceId=cs-dermaart-botox&doctorId=doc-tariq-al-khatib&date=${weekday(2, 70)}`);
    assert.equal(notBookable.status, 400, 'inactive doctors cannot be booked');
    assert.equal((await api('/api/doctors/doc-tariq-al-khatib')).status, 404, 'and leave the public directory');
    await api('/api/admin/doctors/doc-tariq-al-khatib/status', { method: 'PATCH', cookie: c.admin, body: { status: 'active' } });
  });
});

describe('admin overview', () => {
  it('reports platform figures from the database', async () => {
    const result = await api('/api/admin/overview', { cookie: c.admin });
    assert.equal(result.status, 200);
    const { metrics, statusBreakdown, topClinics, recentUsers } = result.body.data;
    assert.ok(metrics.verifiedClinics >= 6 && metrics.patients > 0 && metrics.appointmentsThisMonth > 0);
    assert.equal(statusBreakdown.length, 5);
    assert.ok(topClinics.length <= 5 && recentUsers.length === 5);
    assertNoSecrets(assert, result.body);
    assert.equal((await api('/api/admin/overview', { cookie: c.manager })).status, 403);
  });
});

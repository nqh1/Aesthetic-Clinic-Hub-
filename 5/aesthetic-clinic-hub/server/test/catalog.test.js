import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { loadFrontendData } from '../seed/load-frontend-data.js';
import { RECOMMENDATION_AREAS, RECOMMENDATION_GOALS, RECOMMENDATION_RULES } from '../src/constants/recommendations.js';
import { ClinicService, DoctorLeave, Treatment } from '../src/models/index.js';
import { addDays, todayKey } from '../src/utils/time.js';
import { signIn, startTestServer } from './helpers.js';

/** Treatment catalog (public + admin) and the discovery assistant, over HTTP and MongoDB. */
let ctx;
let api;
const c = {};

before(async () => {
  ctx = await startTestServer();
  api = ctx.api;
  [c.admin, c.manager, c.sara] = await Promise.all([signIn(api, 'admin@aestheticclinichub.sa', { portal: 'clinic' }), signIn(api, 'manager@dermaart.sa', { portal: 'clinic' }), signIn(api, 'sara@demo.sa')]);
});
after(() => ctx?.stop());

describe('treatment catalog', () => {
  it('lists the catalog with pagination, search, specialty filter and sorting', async () => {
    const page = (await api('/api/treatments?pageSize=9')).body.data;
    assert.deepEqual(Object.keys(page).sort(), ['items', 'page', 'pageSize', 'total', 'totalPages']);
    assert.equal(page.total, 30);
    assert.equal(page.items.length, 9);
    const injectables = (await api('/api/treatments?specialty=injectables&pageSize=100')).body.data.items;
    assert.ok(injectables.length > 0 && injectables.every((t) => t.specialtyId === 'injectables'));
    const search = (await api('/api/treatments?q=botox&pageSize=100')).body.data.items.map((t) => t.id);
    assert.ok(search.includes('botox-anti-wrinkle') && search.includes('baby-botox'));
    const cheapest = (await api('/api/treatments?sort=price-asc&pageSize=100')).body.data.items.map((t) => t.priceFrom ?? Infinity);
    assert.deepEqual(cheapest, [...cheapest].sort((a, b) => a - b));
    assert.equal((await api('/api/treatments?sort=random')).status, 400);
    assert.equal((await api('/api/treatments?q=' + encodeURIComponent('.*'))).body.data.total, 0, 'search text is not a pattern');
  });

  it('derives prices and clinic counts only from bookable listings at verified clinics', async () => {
    const before = (await api('/api/treatments/botox-anti-wrinkle')).body.data;
    assert.ok(before.offers.length > 0);
    assert.ok(before.offers.every((offer, i, all) => i === 0 || all[i - 1].priceMin <= offer.priceMin), 'cheapest first');
    assert.equal(before.priceFrom, before.offers[0].priceMin);
    assert.ok(before.offers.every((offer) => offer.clinic.verificationStatus === 'verified' && offer.isAvailable && !offer.isArchived));
    // A listing at an UNVERIFIED clinic (FR-3) and a paused listing never show.
    const pending = await ClinicService.create({ clinicId: 'lumina-dermatology', treatmentId: 'botox-anti-wrinkle', title: 'Lumina Botox Express', description: 'Quick wrinkle relaxation at a clinic awaiting verification.', priceMin: 10, priceMax: 10, durationMinutes: 30 });
    const cheapest = before.offers[0];
    await ClinicService.updateOne({ _id: cheapest.id }, { isAvailable: false });
    try {
      const after = (await api('/api/treatments/botox-anti-wrinkle')).body.data;
      assert.ok(!after.offers.some((offer) => offer.id === pending._id || offer.id === cheapest.id));
      assert.ok(after.priceFrom > 10 && after.priceFrom >= cheapest.priceMin);
      assert.equal(after.clinicCount, new Set(after.offers.map((offer) => offer.clinicId)).size);
    } finally {
      await ClinicService.deleteOne({ _id: pending._id });
      await ClinicService.updateOne({ _id: cheapest.id }, { isAvailable: true });
    }
    assert.equal((await api('/api/treatments/no-such-treatment')).status, 404);
    const related = (await api('/api/treatments/botox-anti-wrinkle')).body.data.related;
    assert.ok(related.length <= 3 && related.every((t) => t.specialtyId === before.specialtyId && t.id !== 'botox-anti-wrinkle'));
  });

  it('serves popular treatments and search suggestions', async () => {
    const popular = (await api('/api/treatments/popular?limit=4')).body.data;
    assert.ok(Array.isArray(popular) && popular.length <= 4 && popular.every((t) => t.popular));
    const empty = (await api('/api/search/suggestions')).body.data;
    assert.ok(empty.treatments.length <= 4 && empty.treatments.every((t) => t.clinicCount > 0) && empty.clinics.length === 0);
    const derma = (await api('/api/search/suggestions?q=derma')).body.data;
    assert.ok(derma.clinics.some((clinic) => clinic.id === 'dermaart'));
    assert.ok(!derma.clinics.some((clinic) => clinic.id === 'lumina-dermatology'), 'unverified clinics are not suggested');
    assert.deepEqual(Object.keys(derma.clinics[0]).sort(), ['districtLabel', 'id', 'name']);
  });

  it('lets only admins manage the catalog, with uniqueness and relationship rules', async () => {
    const entry = { name: 'Lymphatic Drainage Facial', specialtyId: 'skin-renewal', shortDescription: 'Gentle de-puffing facial massage.', description: 'Manual lymphatic drainage to reduce puffiness and support skin clarity.', durationMinutes: 40 };
    assert.equal((await api('/api/admin/treatments', { method: 'POST', cookie: c.manager, body: entry })).status, 403);
    assert.equal((await api('/api/admin/treatments', { method: 'POST', body: entry })).status, 401);
    const specialty = (await api('/api/specialties')).body.data[0];
    entry.specialtyId = specialty.id;
    const created = await api('/api/admin/treatments', { method: 'POST', cookie: c.admin, body: entry });
    assert.equal(created.status, 201, created.text);
    assert.equal(created.body.data.category, specialty.category, 'category follows the specialty');
    assert.equal((await api('/api/admin/treatments', { method: 'POST', cookie: c.admin, body: { ...entry, name: 'LYMPHATIC drainage facial' } })).status, 400, 'names are unique, ignoring case');
    assert.equal((await api('/api/admin/treatments', { method: 'POST', cookie: c.admin, body: { ...entry, name: 'Another One', specialtyId: 'no-such-specialty' } })).status, 400);
    assert.equal((await api('/api/admin/treatments', { method: 'POST', cookie: c.admin, body: { ...entry, name: 'Too Short', durationMinutes: 1 } })).status, 400);
    const id = created.body.data.id;
    const edited = await api(`/api/admin/treatments/${id}`, { method: 'PATCH', cookie: c.admin, body: { durationMinutes: 45, downtime: 'None' } });
    assert.equal(edited.body.data.durationMinutes, 45);
    const list = (await api('/api/admin/treatments?q=lymphatic', { cookie: c.admin })).body.data;
    assert.equal(list.find((t) => t.id === id).listingCount, 0);
    assert.equal((await api(`/api/admin/treatments/${id}`, { method: 'DELETE', cookie: c.admin })).status, 200);
    assert.equal(await Treatment.exists({ _id: id }), null);

    const listed = await api('/api/admin/treatments/botox-anti-wrinkle', { method: 'DELETE', cookie: c.admin });
    assert.equal(listed.status, 409, 'clinics still list it');
    const recommended = await api('/api/admin/treatments/exosome-scalp-therapy', { method: 'DELETE', cookie: c.admin });
    assert.equal(recommended.status, 409, 'the discovery assistant still recommends it');
    assert.equal((await api('/api/admin/treatments/masseter-slimming', { method: 'DELETE', cookie: c.admin })).status, 200);
  });
});

describe('recommendations (discovery assistant)', () => {
  it('uses exactly the frontend’s rule table', async () => {
    const frontend = await loadFrontendData();
    assert.deepEqual(RECOMMENDATION_RULES, frontend.assistantMatches);
    assert.deepEqual(RECOMMENDATION_AREAS, frontend.assistantAreas);
    assert.deepEqual(RECOMMENDATION_GOALS, frontend.assistantGoals);
  });

  it('returns the matched treatment with counts from verified clinics and active specialists free this week', async () => {
    const result = await api('/api/recommendations?area=skin&goal=prevent');
    assert.equal(result.status, 200);
    const match = result.body.data;
    assert.equal(match.treatmentId, 'profhilo-bioremodeling');
    assert.equal(match.score, 98);
    assert.ok(match.clinicCount > 0 && match.specialistCount >= match.clinicCount);
    assert.equal(typeof match.priceFrom, 'number');
    assert.deepEqual(Object.keys(match).sort(), ['clinicCount', 'description', 'priceFrom', 'score', 'specialistCount', 'title', 'treatmentId']);
    assert.deepEqual((await api('/api/recommendations?area=skin&goal=prevent')).body.data, match, 'stable');
  });

  it('reports an honest empty result when nobody can offer the treatment', async () => {
    const result = (await api('/api/recommendations?area=hair&goal=prevent')).body.data;
    assert.equal(result.treatmentId, 'exosome-scalp-therapy');
    assert.equal(result.clinicCount, 0);
    assert.equal(result.specialistCount, 0);
    assert.equal(result.priceFrom, null);
  });

  it('only counts specialists who are actually free this week', async () => {
    const offers = await ClinicService.find({ treatmentId: 'profhilo-bioremodeling', isAvailable: true }).lean();
    const doctorIds = [...new Set(offers.flatMap((offer) => offer.doctorIds))];
    const leaves = await DoctorLeave.insertMany(doctorIds.map((doctorId) => ({ doctorId, startDate: todayKey(), endDate: addDays(todayKey(), 7), reason: 'Training' })));
    try {
      const result = (await api('/api/recommendations?area=skin&goal=prevent')).body.data;
      assert.equal(result.specialistCount, 0, 'everyone is on leave');
      assert.equal(result.clinicCount, 0);
      assert.equal(typeof result.priceFrom, 'number', 'the treatment is still offered');
    } finally {
      await DoctorLeave.deleteMany({ _id: { $in: leaves.map((leave) => leave._id) } });
    }
  });

  it('validates its parameters', async () => {
    assert.equal((await api('/api/recommendations?area=elbows&goal=prevent')).status, 400);
    assert.equal((await api('/api/recommendations?area=skin')).status, 400);
  });
});

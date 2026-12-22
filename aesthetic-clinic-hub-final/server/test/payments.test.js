import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, describe, it } from 'node:test';
import { APPOINTMENT_STATUSES, PAYMENT_METHODS } from '../src/constants/domain.js';
import { Appointment } from '../src/models/index.js';
import { createApiRouter } from '../src/routes/index.js';
import { listRoutes } from '../src/routes/inventory.js';
import { addDays, dayOfWeek, todayKey } from '../src/utils/time.js';
import { signIn, startTestServer } from './helpers.js';

/**
 * Payments stay mocked (Phase 7; GP1 FR-7/PER-5 out of scope). The only
 * payment data is a preference — pay at the clinic or in installments. These
 * tests prove nothing in the API can record a payment, a paid status, a
 * transaction or card data, whatever a client sends.
 */
let ctx;
let api;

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

describe('payments are simulated only', () => {
  it('ignores any payment status, amount, transaction or card data sent with a booking', async () => {
    const cookie = await signIn(api, 'sara@demo.sa');
    const date = nextSunday(70);
    const slots = await api(`/api/availability/slots?clinicId=dermaart&clinicServiceId=cs-dermaart-botox&doctorId=any&date=${date}`);
    const slot = slots.body.data.find((item) => item.status === 'available').slot;
    const result = await api('/api/appointments', {
      method: 'POST',
      cookie,
      body: {
        clinicId: 'dermaart',
        clinicServiceId: 'cs-dermaart-botox',
        doctorId: 'any',
        dateKey: date,
        slot,
        idempotencyKey: `pay-${randomUUID()}`,
        paymentMethod: 'installments',
        paymentStatus: 'paid',
        paid: true,
        amountPaid: 1200,
        transactionId: 'txn_fake_123',
        cardNumber: '4111111111111111',
        cvv: '123',
        status: 'confirmed',
        priceCharged: 1,
      },
    });
    assert.equal(result.status, 201, result.text);
    const stored = await Appointment.findById(result.body.data.id).lean();
    for (const field of ['paymentStatus', 'paid', 'amountPaid', 'transactionId', 'cardNumber', 'cvv']) assert.equal(stored[field], undefined, `${field} is never stored`);
    assert.equal(stored.paymentMethod, 'installments', 'only the preference is kept');
    assert.equal(stored.status, 'pending', 'a client cannot mark its booking confirmed (or paid)');
    assert.equal(stored.priceCharged, 1200, 'the price comes from the clinic listing');
    const text = JSON.stringify(result.body);
    assert.doesNotMatch(text, /paymentStatus|transactionId|cardNumber|"paid"/);
  });

  it('accepts only the two payment preferences', async () => {
    assert.deepEqual(PAYMENT_METHODS, ['clinic', 'installments']);
    const cookie = await signIn(api, 'nouf.b@mail.sa');
    const card = await api('/api/appointments', {
      method: 'POST',
      cookie,
      body: { clinicId: 'dermaart', clinicServiceId: 'cs-dermaart-botox', doctorId: 'any', dateKey: nextSunday(77), slot: '14:00', idempotencyKey: `pay-${randomUUID()}`, paymentMethod: 'card' },
    });
    assert.equal(card.status, 400);
    assert.ok(card.body.errors.paymentMethod);
  });

  it('has no paid status, payment fields or payment routes to reach', async () => {
    assert.ok(!APPOINTMENT_STATUSES.includes('paid'));
    const paths = Object.keys(Appointment.schema.paths).filter((path) => /pay|card|transaction|refund|charge/i.test(path));
    assert.deepEqual(paths.sort(), ['paymentMethod', 'priceCharged'].sort(), 'only the preference and the listed price exist');
    const routes = listRoutes(createApiRouter(ctx.config)).map((route) => route.path);
    assert.deepEqual(routes.filter((path) => /pay|checkout|charge|refund|card/i.test(path)), []);
    const manager = await signIn(api, 'manager@dermaart.sa', { portal: 'clinic' });
    const visit = await Appointment.findOne({ clinicId: 'dermaart', status: 'confirmed' }).lean();
    const paid = await api(`/api/appointments/${visit._id}/status`, { method: 'PATCH', cookie: manager, body: { status: 'paid' } });
    assert.equal(paid.status, 400, 'clinic staff cannot set a "paid" status either');
  });
});

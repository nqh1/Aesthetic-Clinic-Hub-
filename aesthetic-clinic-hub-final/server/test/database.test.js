import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import mongoose from 'mongoose';
import { seedDatabase } from '../seed/seedDatabase.js';
import { connectDatabase } from '../src/db/connection.js';
import { pendingMigrations, runMigrations } from '../src/db/migrations.js';
import { allModels, ensureCollections, ensureIndexes, inspectSchema } from '../src/db/setup.js';
import { verifyDatabase } from '../src/db/verify.js';
import { Appointment, Migration, SlotReservation, User } from '../src/models/index.js';
import { auditReservations, lockId, rebuildReservations, STALE_AFTER_MS } from '../src/services/slotLock.js';
import { addDays, dayOfWeek, todayKey, toScheduledAt } from '../src/utils/time.js';
import { signIn, startTestServer, TEST_PASSWORD } from './helpers.js';

/**
 * Database initialisation, seed, migrations and verification against a real
 * MongoDB ("<db>_test"): what `npm run db:setup`, `npm run seed` and
 * `npm run db:verify` do, and the slot lock's recovery paths.
 */
let ctx;
let api;

function sundayAhead(minAhead) {
  let key = addDays(todayKey(), minAhead);
  while (dayOfWeek(key) !== 0) key = addDays(key, 1);
  return key;
}

before(async () => {
  ctx = await startTestServer();
  api = ctx.api;
});
after(() => ctx?.stop());

describe('database initialisation', () => {
  it('creates every collection and declared index, and re-running changes nothing', async () => {
    const collections = await inspectSchema();
    assert.equal(collections.length, allModels().length);
    assert.ok(collections.every((item) => item.exists && item.missingIndexes.length === 0), JSON.stringify(collections.filter((item) => !item.exists || item.missingIndexes.length)));
    assert.deepEqual(await ensureCollections(), [], 'nothing left to create');
    const report = await ensureIndexes();
    assert.ok(report.every((item) => !item.error && item.extra.length === 0 && item.dropped.length === 0));
    const appointmentIndexes = (await Appointment.listIndexes()).map((index) => index.name);
    for (const expected of ['doctorId_1_scheduledAt_1', 'userId_1_idempotencyKey_1', 'clinicId_1_scheduledAt_1', 'userId_1_scheduledAt_-1', 'doctorId_1_scheduledAt_-1', 'status_1_scheduledAt_-1']) {
      assert.ok(appointmentIndexes.includes(expected), `appointments.${expected}`);
    }
  });

  it('never drops an index it does not know: it reports it instead', async () => {
    await User.collection.createIndex({ jobTitle: 1 }, { name: 'legacy_jobTitle' });
    try {
      const report = await ensureIndexes();
      assert.deepEqual(report.find((item) => item.model === 'User').extra, ['legacy_jobTitle']);
      assert.ok((await User.listIndexes()).some((index) => index.name === 'legacy_jobTitle'), 'still there');
      const verification = await verifyDatabase();
      assert.equal(verification.ok, true, 'an extra index is a warning, not a failure');
      assert.ok(verification.warnings.some((line) => line.includes('legacy_jobTitle')));
    } finally {
      await User.collection.dropIndex('legacy_jobTitle');
    }
  });

  it('records migrations and runs each only once', async () => {
    assert.deepEqual((await pendingMigrations()).map((item) => item.id), []);
    assert.deepEqual(await runMigrations(), []);
    assert.equal(await Migration.countDocuments(), 2);
  });

  it('verifies a freshly seeded database as consistent', async () => {
    const report = await verifyDatabase();
    assert.equal(report.ok, true, report.problems.join('\n'));
    assert.match(report.server.version, /^\d+\.\d+/);
    assert.equal(report.server.database.endsWith('_test'), true);
  });
});

describe('seed', () => {
  it('can run again without duplicating records or resetting passwords', async () => {
    const counts = async () => Object.fromEntries(await Promise.all(allModels().map(async (model) => [model.modelName, await model.countDocuments()])));
    const before = await counts();
    const hash = (await User.findById('usr-sara-al-muqrin').select('+passwordHash').lean()).passwordHash;
    const { problems } = await seedDatabase({ password: 'A-different-password-9', reuseHash: true });
    assert.deepEqual(problems, []);
    assert.deepEqual(await counts(), before);
    assert.equal((await User.findById('usr-sara-al-muqrin').select('+passwordHash').lean()).passwordHash, hash, 'existing accounts keep their password');
    await signIn(api, 'sara@demo.sa', { password: TEST_PASSWORD });
    assert.equal((await verifyDatabase()).ok, true);
  });

  it('keeps records created through the app when it runs again', async () => {
    const sara = await signIn(api, 'sara@demo.sa');
    const day = sundayAhead(84);
    const booking = await api('/api/appointments', { method: 'POST', cookie: sara, body: { clinicId: 'dermaart', clinicServiceId: 'cs-dermaart-botox', doctorId: 'doc-tariq-al-khatib', dateKey: day, slot: '12:15', idempotencyKey: 'seed-keeps-this-1' } });
    assert.equal(booking.status, 201);
    await seedDatabase({ password: TEST_PASSWORD, reuseHash: true });
    assert.ok(await Appointment.exists({ _id: booking.body.data.id }), 'app data survives a re-seed');
    assert.deepEqual(await auditReservations(), [], 'and its time is still reserved');
  });
});

describe('verification and recovery', () => {
  it('reports references to records that do not exist', async () => {
    const template = await Appointment.findOne().lean();
    await Appointment.collection.insertOne({ ...template, _id: 'apt-broken-ref', clinicId: 'no-such-clinic', holdsSlot: false, status: 'cancelled', cancelledAt: new Date(), idempotencyKey: 'broken-ref' });
    try {
      const report = await verifyDatabase();
      assert.equal(report.ok, false);
      assert.ok(report.problems.some((line) => line.includes('apt-broken-ref.clinicId → no-such-clinic')), report.problems.join('\n'));
    } finally {
      await Appointment.collection.deleteOne({ _id: 'apt-broken-ref' });
    }
  });

  it('detects an orphan reservation, and a rebuild repairs it', async () => {
    const start = toScheduledAt(sundayAhead(91), '18:00');
    await SlotReservation.updateOne(
      { _id: lockId('doc-tariq-al-khatib', todayKey(start)) },
      { $push: { intervals: { appointmentId: 'apt-ghost', start, end: new Date(start.getTime() + 30 * 60_000), reservedAt: new Date() } }, $setOnInsert: { doctorId: 'doc-tariq-al-khatib', dateKey: todayKey(start) } },
      { upsert: true },
    );
    assert.ok((await auditReservations()).some((line) => line.includes('orphan reservation for apt-ghost')));
    const { overlaps } = await rebuildReservations();
    assert.deepEqual(overlaps, []);
    assert.deepEqual(await auditReservations(), []);
  });

  it('a stale orphan cannot block a booking, but a claim still in flight does', async () => {
    const sara = await signIn(api, 'sara@demo.sa');
    const day = sundayAhead(98);
    const plant = (slot, ageMs) => {
      const start = toScheduledAt(day, slot);
      return SlotReservation.updateOne(
        { _id: lockId('doc-tariq-al-khatib', day) },
        { $push: { intervals: { appointmentId: `apt-crashed-${slot}`, start, end: new Date(start.getTime() + 30 * 60_000), reservedAt: new Date(Date.now() - ageMs) } }, $setOnInsert: { doctorId: 'doc-tariq-al-khatib', dateKey: day } },
        { upsert: true },
      );
    };
    const bookAt = (slot) => api('/api/appointments', { method: 'POST', cookie: sara, body: { clinicId: 'dermaart', clinicServiceId: 'cs-dermaart-botox', doctorId: 'doc-tariq-al-khatib', dateKey: day, slot, idempotencyKey: `stale-${slot.replace(':', '')}-${Date.now()}` } });
    await plant('13:00', STALE_AFTER_MS + 5_000); // left behind by a crash long ago
    await plant('14:00', 1_000); // another request is between its claim and its insert
    assert.equal((await bookAt('13:00')).status, 201, 'the stale range is pruned');
    assert.equal((await bookAt('14:00')).status, 409, 'an in-flight claim is respected');
    await rebuildReservations();
  });
});

describe('database unavailable', () => {
  it('booking endpoints answer 503 with the standard envelope, then recover', async () => {
    const sara = await signIn(api, 'sara@demo.sa');
    await mongoose.disconnect();
    try {
      const slots = await api(`/api/availability/slots?clinicId=dermaart&clinicServiceId=cs-dermaart-botox&date=${sundayAhead(60)}`);
      assert.equal(slots.status, 503);
      assert.deepEqual(Object.keys(slots.body).sort(), ['code', 'message', 'requestId', 'success']);
      assert.equal(slots.body.requestId, slots.headers.get('x-request-id'));
      assert.equal(slots.body.code, 'DATABASE_UNAVAILABLE');
      const booking = await api('/api/appointments', { method: 'POST', cookie: sara, body: { clinicId: 'dermaart', clinicServiceId: 'cs-dermaart-botox', dateKey: sundayAhead(60), slot: '13:00', idempotencyKey: 'db-down-1' } });
      assert.ok([401, 503].includes(booking.status), `${booking.status}`);
    } finally {
      await connectDatabase(ctx.config.mongo, { autoIndex: false });
    }
    assert.equal((await api('/api/health/db')).status, 200);
  });
});

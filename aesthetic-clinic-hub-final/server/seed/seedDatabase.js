/**
 * Development seed shared by the CLI (seed.js) and the test suite. Loads the
 * frontend seed data (src/data/*.js — the same records as the mock database)
 * and writes it through the Mongoose models, so every document passes schema
 * validation and the unique indexes.
 *
 * Default mode is an UPSERT by id: re-running it never duplicates records,
 * never deletes data created through the app, and never resets the password
 * of an account that already exists. `reset: true` (CLI: --reset) first
 * empties the seeded collections — development databases only.
 */
import { checkReferences } from '../src/db/integrity.js';
import { runMigrations } from '../src/db/migrations.js';
import { ensureCollections, ensureIndexes } from '../src/db/setup.js';
import * as models from '../src/models/index.js';
import { rebuildReservations } from '../src/services/slotLock.js';
import { includedVat } from '../src/utils/money.js';
import { hashPassword } from '../src/utils/password.js';
import { loadFrontendData } from './load-frontend-data.js';

const { User } = models;

const asDate = (value) => (value ? new Date(value) : null);
/** id → _id, keeping every other field. */
const withId = ({ id, ...rest }) => ({ _id: id, ...rest });
/**
 * Records without a createdAt in the seed data get one in file order (1 ms
 * apart), so "order listed" sorts reproduce the mock database's order.
 */
const listedAt = (seededAt, toDocument) => (item, index) => ({ createdAt: new Date(seededAt + index), ...toDocument(item) });

/** Collections the seed writes, in reference order. */
const ORDER = ['User', 'Clinic', 'Specialty', 'Treatment', 'ClinicService', 'Doctor', 'DoctorSchedule', 'DoctorLeave', 'Appointment', 'Review', 'Notification', 'SavedClinic'];

async function buildDocuments(data, { addDays, todayKey }) {
  const seededAt = Date.now();
  const today = todayKey();
  const featuredRank = (id) => {
    const index = data.featuredClinicIds.indexOf(id);
    return index === -1 ? null : index + 1;
  };
  return {
    User: data.users.map((user) => ({ ...withId(user), createdAt: asDate(user.createdAt), lastLoginAt: asDate(user.lastLoginAt) })),
    Clinic: data.clinics.map((clinic) => ({
      ...withId(clinic),
      featuredRank: featuredRank(clinic.id),
      verifiedAt: asDate(clinic.verifiedAt),
      submittedAt: asDate(clinic.submittedAt),
      createdAt: asDate(clinic.createdAt),
    })),
    Specialty: data.specialties.map(withId),
    Treatment: data.treatments.map(listedAt(seededAt, withId)),
    ClinicService: data.clinicServices.map(listedAt(seededAt, (service) => ({ ...withId(service), isArchived: false }))),
    Doctor: data.doctors.map(listedAt(seededAt, withId)),
    DoctorSchedule: data.doctorSchedules.map((row) => ({ _id: `sch-${row.doctorId}--${row.clinicId}`, ...row })),
    DoctorLeave: data.doctorLeaves.map(({ startOffsetDays, endOffsetDays, ...leave }) => ({ ...withId(leave), startDate: addDays(today, startOffsetDays), endDate: addDays(today, endOffsetDays) })),
    Appointment: data.appointments.map((apt) => ({
      ...withId(apt),
      scheduledAt: asDate(apt.scheduledAt),
      createdAt: asDate(apt.createdAt),
      cancelledAt: asDate(apt.cancelledAt),
      vatAmount: includedVat(apt.priceCharged),
    })),
    Review: data.reviews.map((review) => ({ ...withId(review), createdAt: asDate(review.createdAt), reply: review.reply ? { ...review.reply, createdAt: asDate(review.reply.createdAt) } : null })),
    Notification: data.notifications.map((item) => ({ ...withId(item), createdAt: asDate(item.createdAt) })),
    SavedClinic: data.savedClinics.map((row) => ({ ...withId(row), createdAt: asDate(row.createdAt) })),
  };
}

/** Validates every document (schema rules, derived fields) before anything is written. */
async function validated(Model, documents) {
  const out = [];
  for (const raw of documents) {
    const doc = new Model(raw);
    await doc.validate();
    out.push(doc.toObject({ depopulate: true, virtuals: false, transform: false, versionKey: false }));
  }
  return out;
}

/**
 * Seeds the database. Expects an open Mongoose connection.
 * Returns { counts, problems, demoPassword }.
 * `reuseHash` (tests only) hashes the shared password once instead of per account.
 */
export async function seedDatabase({ password, log = () => {}, reuseHash = false, reset = false } = {}) {
  const data = await loadFrontendData();
  const { addDays, todayKey } = await import('@/utils/date');
  const accountPassword = password || data.demoPassword;

  // Same initialisation as `npm run db:setup` (never drops indexes or data).
  await ensureCollections();
  const indexReport = await ensureIndexes();
  const indexErrors = indexReport.filter((item) => item.error);
  if (indexErrors.length) throw new Error(`Could not create indexes: ${indexErrors.map((item) => `${item.model}: ${item.error}`).join('; ')}`);
  await runMigrations({ log });

  if (reset) {
    for (const name of [...ORDER, 'SlotReservation']) await models[name].deleteMany({});
    log('Emptied the seeded collections (--reset).');
  }

  const documents = await buildDocuments(data, { addDays, todayKey });
  const counts = {};
  for (const name of ORDER) {
    const Model = models[name];
    if (name === 'User') {
      counts.User = await upsertUsers(documents.User, { accountPassword, reuseHash });
    } else {
      const rows = await validated(Model, documents[name]);
      if (rows.length) await Model.bulkWrite(rows.map((row) => ({ replaceOne: { filter: { _id: row._id }, replacement: row, upsert: true } })), { ordered: true });
      counts[name] = rows.length;
    }
    log(`${name.padEnd(16)} ${String(counts[name]).padStart(3)} documents`);
  }

  // The slot lock is derived from the active appointments.
  const { overlaps } = await rebuildReservations({ log });
  const problems = [...overlaps, ...(await checkReferences())];
  return { counts, problems, demoPassword: data.demoPassword };
}

/** Accounts: profile fields are refreshed; a password is only set when the account is new. */
async function upsertUsers(users, { accountPassword, reuseHash }) {
  const existing = new Set((await User.find({ _id: { $in: users.map((user) => user._id) } }).select('_id').lean()).map((user) => user._id));
  const sharedHash = reuseHash ? await hashPassword(accountPassword) : null;
  const ops = [];
  for (const user of users) {
    // Validate with a placeholder hash; the stored hash is chosen below.
    const [row] = await validated(User, [{ ...user, passwordHash: 'placeholder' }]);
    const { _id, passwordHash: _placeholder, tokenVersion: _tokenVersion, updatedAt: _updatedAt, ...profile } = row;
    // Every new account gets its own salt, so equal passwords never produce equal hashes.
    const passwordHash = existing.has(user._id) ? null : (sharedHash ?? (await hashPassword(accountPassword)));
    ops.push({
      updateOne: {
        filter: { _id: user._id },
        // isDemo: seeded accounts share a published demo password, so production never signs them in.
        update: { $set: { ...profile, isDemo: true, updatedAt: new Date() }, ...(passwordHash ? { $setOnInsert: { passwordHash, tokenVersion: 0 } } : {}) },
        upsert: true,
      },
    });
  }
  if (ops.length) await User.bulkWrite(ops, { ordered: true, timestamps: false });
  return users.length;
}

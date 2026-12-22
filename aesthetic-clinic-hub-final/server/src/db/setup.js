import mongoose from 'mongoose';
import * as models from '../models/index.js';

/**
 * Database initialisation that is safe to run against existing data:
 * collections are created only when missing, indexes are created (never
 * dropped), and anything unexpected is reported rather than "fixed" by
 * deleting it.
 */

/** Every model, in dependency order (referenced collections first). */
export const MODEL_NAMES = [
  'User',
  'Clinic',
  'Specialty',
  'Treatment',
  'ClinicService',
  'Doctor',
  'DoctorSchedule',
  'DoctorLeave',
  'Appointment',
  'SlotReservation',
  'Review',
  'Notification',
  'SavedClinic',
  'Session',
  'RateLimitCounter',
  'Migration',
];

export const allModels = () => MODEL_NAMES.map((name) => models[name]);

async function existingCollections() {
  return new Set((await mongoose.connection.db.listCollections({}, { nameOnly: true }).toArray()).map((item) => item.name));
}

/** Creates the collections that do not exist yet. Returns the names created. */
export async function ensureCollections() {
  const existing = await existingCollections();
  const created = [];
  for (const model of allModels()) {
    if (!existing.has(model.collection.collectionName)) {
      await model.createCollection();
      created.push(model.collection.collectionName);
    }
  }
  return created;
}

const indexName = (spec) => spec?.options?.name ?? Object.entries(spec?.fields ?? spec ?? {}).map(([key, dir]) => `${key}_${dir}`).join('_');

/**
 * Creates every index declared in the models (existing ones are left alone).
 * Indexes in the database that the models no longer declare are reported,
 * and dropped only when `dropExtra` is set explicitly.
 */
export async function ensureIndexes({ dropExtra = false } = {}) {
  const report = [];
  for (const model of allModels()) {
    try {
      await model.createIndexes();
    } catch (error) {
      // e.g. an index with the same keys but different options: needs a migration, not a silent drop.
      report.push({ model: model.modelName, error: error.message });
      continue;
    }
    const { toDrop } = await model.diffIndexes();
    if (dropExtra) for (const name of toDrop) await model.collection.dropIndex(name);
    const indexes = await model.listIndexes();
    report.push({ model: model.modelName, collection: model.collection.collectionName, count: indexes.length, extra: dropExtra ? [] : toDrop, dropped: dropExtra ? toDrop : [] });
  }
  return report;
}

/** Read-only: which collections and declared indexes are present, missing or unexpected. */
export async function inspectSchema() {
  const existing = await existingCollections();
  const collections = [];
  for (const model of allModels()) {
    const name = model.collection.collectionName;
    if (!existing.has(name)) {
      collections.push({ model: model.modelName, collection: name, exists: false, missingIndexes: model.schema.indexes().map(([fields, options]) => indexName({ fields, options })), extraIndexes: [] });
      continue;
    }
    const { toDrop, toCreate } = await model.diffIndexes();
    collections.push({
      model: model.modelName,
      collection: name,
      exists: true,
      documents: await model.estimatedDocumentCount(),
      indexes: (await model.listIndexes()).length,
      missingIndexes: toCreate.map((spec) => indexName(spec)),
      extraIndexes: toDrop,
    });
  }
  return collections;
}

/** Connection facts for reports (no credentials). */
export async function describeServer() {
  const admin = mongoose.connection.db.admin();
  const [info, hello] = await Promise.all([admin.serverInfo(), mongoose.connection.db.command({ hello: 1 })]);
  return {
    database: mongoose.connection.name,
    version: info.version,
    topology: hello.setName ? `replica set "${hello.setName}"` : hello.msg === 'isdbgrid' ? 'sharded cluster' : 'standalone',
  };
}

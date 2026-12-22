import { appointments } from '@/data/appointments';
import { clinicServices } from '@/data/clinicServices';
import { clinics } from '@/data/clinics';
import { doctorLeaves, doctorSchedules, doctors } from '@/data/doctors';
import { notifications } from '@/data/notifications';
import { reviews } from '@/data/reviews';
import { savedClinics } from '@/data/savedClinics';
import { specialties, treatments } from '@/data/treatments';
import { users } from '@/data/users';
import { addDays, todayKey } from '@/utils/date';

/**
 * In-browser mock database used only while USE_MOCK_API is true (or for the
 * domains not listed in VITE_API_DOMAINS).
 *
 * Seed data is copied into mutable tables and persisted to localStorage so
 * bookings, reviews and admin actions survive a page reload. The store
 * re-seeds each day (so relative "today" dates stay meaningful) or when
 * DB_VERSION changes.
 *
 * Nothing runs when this module is imported: the tables are loaded on first
 * use. A production build (VITE_USE_MOCK_API=false) never uses them, so the
 * bundler leaves the mock data and demo accounts out of it entirely.
 */

const STORAGE_KEY = 'ach.mockdb';
// v5: saved clinics per account, derived ratings, treatment proposals.
const DB_VERSION = 5;

function createSeed() {
  const today = todayKey();
  return {
    users: users.map((user) => ({ ...user })),
    clinics,
    clinicServices,
    doctors,
    doctorSchedules,
    doctorLeaves: doctorLeaves.map(({ startOffsetDays, endOffsetDays, ...leave }) => ({
      ...leave,
      startDate: addDays(today, startOffsetDays),
      endDate: addDays(today, endOffsetDays),
    })),
    specialties,
    treatments,
    appointments,
    reviews,
    notifications,
    savedClinics,
  };
}

function load() {
  const today = todayKey();
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (parsed.version === DB_VERSION && parsed.seededOn === today) return parsed.tables;
    }
  } catch {
    // Corrupt or unavailable storage: fall back to a fresh seed.
  }
  return JSON.parse(JSON.stringify(createSeed()));
}

let tables = null;

/** The live tables, loaded on first use (also installs the console helper below). */
function data() {
  if (!tables) {
    tables = load();
    installResetHelper();
  }
  return tables;
}

function persist() {
  try {
    localStorage.setItem(
      STORAGE_KEY,
      JSON.stringify({ version: DB_VERSION, seededOn: todayKey(), tables }),
    );
  } catch {
    // Storage full or disabled — keep working in memory.
  }
}

export const db = {
  all(table) {
    return data()[table];
  },
  find(table, id) {
    return data()[table].find((row) => row.id === id) ?? null;
  },
  where(table, predicate) {
    return data()[table].filter(predicate);
  },
  insert(table, record) {
    // Every row needs its own id; a missing id would make updates and deletes hit the wrong rows.
    if (!record.id) throw new Error(`mockDb.insert("${table}") requires an id.`);
    const rows = data();
    rows[table] = [record, ...rows[table]];
    persist();
    return record;
  },
  update(table, id, patch) {
    let updated = null;
    const rows = data();
    rows[table] = rows[table].map((row) => {
      if (row.id !== id) return row;
      updated = { ...row, ...patch, updatedAt: new Date().toISOString() };
      return updated;
    });
    persist();
    return updated;
  },
  replaceWhere(table, predicate, rows) {
    const current = data();
    current[table] = [...current[table].filter((row) => !predicate(row)), ...rows];
    persist();
  },
  remove(table, id) {
    const rows = data();
    rows[table] = rows[table].filter((row) => row.id !== id);
    persist();
  },
  reset() {
    tables = JSON.parse(JSON.stringify(createSeed()));
    installResetHelper();
    persist();
  },
};

/** Handy while demoing: run `__resetMockData()` in the browser console (documented in README "Demo data"). */
function installResetHelper() {
  if (typeof window === 'undefined') return;
  window.__resetMockData = () => {
    db.reset();
    window.location.reload();
  };
}

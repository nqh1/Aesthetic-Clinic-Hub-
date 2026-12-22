import { create } from 'zustand';
import { getSavedClinicIds, removeSavedClinic, saveClinic } from '@/services/favoriteService';
import { useAuthStore } from './authStore';

/**
 * Saved clinics (header heart counter, "Save Clinic", Saved Clinics page).
 *
 * - Signed in: the list belongs to the account and is read/written through
 *   favoriteService (GET/PUT/DELETE /me/saved-clinics with the API).
 * - Guest: hearts are kept for this browser tab only (sessionStorage) and are
 *   added to the account on sign in, so nothing leaks to the next person
 *   using the device.
 */

const GUEST_KEY = 'ach.favorites.guest';

function readGuest() {
  try {
    const value = JSON.parse(sessionStorage.getItem(GUEST_KEY) ?? '[]');
    return Array.isArray(value) ? value : [];
  } catch {
    return [];
  }
}

function writeGuest(clinicIds) {
  try {
    if (clinicIds.length) sessionStorage.setItem(GUEST_KEY, JSON.stringify(clinicIds));
    else sessionStorage.removeItem(GUEST_KEY);
  } catch {
    // Storage unavailable — guest hearts last until the page reloads.
  }
}

export const useFavoritesStore = create((set, get) => ({
  /** Owner of `clinicIds`: a user id, or null for a guest. */
  userId: null,
  clinicIds: readGuest(),
  /** 'idle' | 'loading' | 'ready' | 'error' (account list only). */
  status: 'idle',

  isSaved: (clinicId) => get().clinicIds.includes(clinicId),

  /** Switches the list to the signed-in account (or back to guest). */
  setOwner: async (userId) => {
    if (!userId) {
      set({ userId: null, clinicIds: readGuest(), status: 'idle' });
      return;
    }
    if (get().userId === userId && get().status !== 'error') return;
    set({ userId, clinicIds: [], status: 'loading' });
    try {
      // Hearts tapped before signing in are added to the account.
      const guest = readGuest();
      await Promise.all(guest.map((clinicId) => saveClinic(userId, clinicId)));
      writeGuest([]);
      const clinicIds = await getSavedClinicIds(userId);
      if (get().userId === userId) set({ clinicIds, status: 'ready' });
    } catch {
      if (get().userId === userId) set({ status: 'error' });
    }
  },

  /** Toggles a clinic; resolves to the new saved state. Rolls back if the request fails. */
  toggle: async (clinicId) => {
    const { userId, clinicIds } = get();
    const nowSaved = !clinicIds.includes(clinicId);
    const next = nowSaved ? [...clinicIds, clinicId] : clinicIds.filter((id) => id !== clinicId);
    set({ clinicIds: next });
    if (!userId) {
      writeGuest(next);
      return nowSaved;
    }
    try {
      await (nowSaved ? saveClinic(userId, clinicId) : removeSavedClinic(userId, clinicId));
      return nowSaved;
    } catch (error) {
      if (get().userId === userId) set({ clinicIds });
      throw error;
    }
  },

  remove: async (clinicId) => {
    if (get().clinicIds.includes(clinicId)) await get().toggle(clinicId);
  },
}));

// Keep the list in step with the signed-in account (sign in, sign out, session restore).
useAuthStore.subscribe((state, previous) => {
  if (state.user?.id !== previous.user?.id) useFavoritesStore.getState().setOwner(state.user?.id ?? null);
});
useFavoritesStore.getState().setOwner(useAuthStore.getState().user?.id ?? null);

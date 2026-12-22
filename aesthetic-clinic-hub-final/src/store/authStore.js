import { create } from 'zustand';
import { createJSONStorage, persist } from 'zustand/middleware';
import * as authService from '@/services/authService';

/**
 * "Remember me" storage for the mock session. A remembered sign-in is kept in
 * localStorage (survives closing the browser); otherwise it lives in
 * sessionStorage and ends with the browser session. Reads check both, so a
 * reload restores whichever kind of session exists.
 *
 * With the Express API this choice becomes the cookie lifetime (persistent
 * vs. session cookie) and nothing sensitive is kept in JavaScript.
 */
let persistence = 'local';

function safeStorage(kind) {
  try {
    return kind === 'session' ? window.sessionStorage : window.localStorage;
  } catch {
    return null;
  }
}

const hasUser = (raw) => {
  try {
    return Boolean(JSON.parse(raw)?.state?.user);
  } catch {
    return false;
  }
};

const authStorage = {
  getItem: (name) => {
    const remembered = safeStorage('local')?.getItem(name) ?? null;
    if (hasUser(remembered)) {
      persistence = 'local';
      return remembered;
    }
    const sessionOnly = safeStorage('session')?.getItem(name) ?? null;
    if (hasUser(sessionOnly)) {
      persistence = 'session';
      return sessionOnly;
    }
    return null;
  },
  setItem: (name, value) => {
    try {
      // A signed-out state is never stored: in localStorage it would hide another tab's session-only sign-in.
      if (!hasUser(value)) {
        authStorage.removeItem(name);
        return;
      }
      const target = persistence === 'session' ? 'session' : 'local';
      safeStorage(target)?.setItem(name, value);
      safeStorage(target === 'session' ? 'local' : 'session')?.removeItem(name);
    } catch {
      // Storage full or disabled — the session simply won't survive a reload.
    }
  },
  removeItem: (name) => {
    safeStorage('local')?.removeItem(name);
    safeStorage('session')?.removeItem(name);
  },
};

/**
 * Current user + auth actions. Components use the `useAuth()` hook.
 *
 * Mock phase: the signed-in user is persisted (see `authStorage`) so a
 * refresh keeps you signed in. With the Express API the JWT lives in an
 * HTTP-only cookie the browser manages; `restoreSession()` calls GET /auth/me.
 */
export const useAuthStore = create(
  persist(
    (set, get) => ({
      user: null,
      /** 'unknown' until restoreSession() has run, then 'authenticated' | 'guest'. */
      status: 'unknown',

      /** credentials: { identifier, password, portal, remember } */
      login: async ({ remember = true, ...credentials }) => {
        const { user } = await authService.login({ ...credentials, remember });
        persistence = remember ? 'local' : 'session';
        set({ user, status: 'authenticated' });
        return user;
      },

      register: async (data) => {
        const { user } = await authService.register(data);
        persistence = 'local';
        set({ user, status: 'authenticated' });
        return user;
      },

      logout: async () => {
        try {
          await authService.logout();
        } finally {
          set({ user: null, status: 'guest' });
        }
      },

      restoreSession: async () => {
        const current = get().user;
        if (!current) {
          set({ status: 'guest' });
          return;
        }
        try {
          const { user } = await authService.getCurrentUser(current.id);
          set({ user, status: 'authenticated' });
        } catch {
          set({ user: null, status: 'guest' });
        }
      },

      setUser: (user) => set({ user }),
    }),
    {
      name: 'ach.auth',
      storage: createJSONStorage(() => authStorage),
      partialize: (state) => ({ user: state.user }),
      onRehydrateStorage: () => (state) => {
        // Optimistically treat a persisted user as signed in until restoreSession() confirms.
        if (state?.user) state.status = 'authenticated';
      },
    },
  ),
);

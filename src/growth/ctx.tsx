// Session and workspace context shared by every page.
import React, { createContext, useCallback, useContext, useEffect, useState } from 'react';
import { raw, api, setWorkspace, storedWorkspace, resetEvents, useEvents } from './api.ts';

export type Role = 'owner' | 'admin' | 'editor' | 'viewer';
const RANK: Record<Role, number> = { viewer: 1, editor: 2, admin: 3, owner: 4 };

export interface Me {
  user: { id: string; email: string; name: string; email_verified_at: string | null; is_platform_admin: number; settings: Record<string, any> };
  workspaces: { id: string; name: string; slug: string; plan_id: string; role: Role; data_credits: number; action_credits: number }[];
}

interface Ctx {
  me: Me | null;
  loading: boolean;
  refreshMe: () => Promise<void>;
  ws: any | null; // workspace detail incl. role, plan, balances, settings
  refreshWs: () => Promise<void>;
  switchWorkspace: (id: string) => void;
  can: (min: Role) => boolean;
  logout: () => Promise<void>;
}

// Set on explicit sign-out so this tab does not sign straight back in through the SIOS proxy.
const SIGNED_OUT = 'loam.signedOut';
function siosAllowed() {
  try {
    return sessionStorage.getItem(SIGNED_OUT) === null;
  } catch {
    return false;
  }
}
function markSignedOut(on: boolean) {
  try {
    if (on) sessionStorage.setItem(SIGNED_OUT, '1');
    else sessionStorage.removeItem(SIGNED_OUT);
  } catch {
    /* storage unavailable */
  }
}

const AppCtx = createContext<Ctx>(null as any);
export const useApp = () => useContext(AppCtx);

export function AppProvider({ children }: { children: React.ReactNode }) {
  const [me, setMe] = useState<Me | null>(null);
  const [ws, setWs] = useState<any | null>(null);
  const [loading, setLoading] = useState(true);

  const loadWs = useCallback(async () => {
    try {
      setWs(await api.get(''));
    } catch {
      setWs(null);
    }
  }, []);

  const refreshMe = useCallback(async (startup = false) => {
    try {
      const m = await raw.get<Me>('/api/auth/me').catch((e) => {
        if (startup && e.status === 401 && siosAllowed()) return raw.post<Me>('/api/auth/sios');
        throw e;
      });
      markSignedOut(false);
      setMe(m);
      const stored = storedWorkspace();
      const pick = m.workspaces.find((w) => w.id === stored) ?? m.workspaces[0];
      if (pick) {
        setWorkspace(pick.id);
        await loadWs();
      }
    } catch {
      setMe(null);
    } finally {
      setLoading(false);
    }
  }, [loadWs]);

  useEffect(() => {
    refreshMe(true);
    const onUnauth = () => setMe(null);
    window.addEventListener('loam:unauthorized', onUnauth);
    return () => window.removeEventListener('loam:unauthorized', onUnauth);
  }, [refreshMe]);

  // Keep credit balances live.
  useEvents(['credits'], (_t, p) => {
    if (p?.data) setWs((w: any) => (w ? { ...w, balances: { ...w.balances, ...p.data } } : w));
  });

  const switchWorkspace = (id: string) => {
    setWorkspace(id);
    resetEvents();
    setWs(null);
    loadWs();
  };

  const can = (min: Role) => !!ws && RANK[ws.role as Role] >= RANK[min];

  const logout = async () => {
    markSignedOut(true);
    await raw.post('/api/auth/logout').catch(() => {});
    resetEvents();
    setMe(null);
    setWs(null);
  };

  return <AppCtx.Provider value={{ me, loading, refreshMe, ws, refreshWs: loadWs, switchWorkspace, can, logout }}>{children}</AppCtx.Provider>;
}

// Theme: system / light / dark, stored per browser.
export function useTheme() {
  const [theme, setTheme] = useState<string>(() => {
    try {
      return localStorage.getItem('loam.theme') ?? 'system';
    } catch {
      return 'system';
    }
  });
  useEffect(() => {
    if (theme === 'system') document.documentElement.removeAttribute('data-theme');
    else document.documentElement.setAttribute('data-theme', theme);
    try {
      localStorage.setItem('loam.theme', theme);
    } catch {
      /* ignore */
    }
  }, [theme]);
  return [theme, setTheme] as const;
}

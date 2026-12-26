// Outreach session: the /api/outreach/me data the pages expect from useSession(), plus the inbox unread count for the
// sidebar. It loads once a Loam user is signed in and never signs anyone out.
import React, { createContext, useCallback, useContext, useEffect, useState } from 'react';
import { api } from './api.js';
import { useApp } from '../ctx.tsx';
import { Empty, Loading } from '../ui.tsx';

const SessionCtx = createContext({ status: 'loading' });
export const useSession = () => useContext(SessionCtx);

export function OutreachProvider({ children }) {
  const { me } = useApp();
  const [state, setState] = useState({ status: 'loading' });

  const refresh = useCallback(async () => {
    try {
      const session = await api.get('/me');
      const inbox = await api.get('/inbox?limit=1').catch(() => ({ unread: 0 }));
      setState({ status: 'ready', ...session, unread: inbox.unread });
    } catch (error) {
      // A hiccup while already loaded keeps the pages up; only the first load shows "isn't available".
      setState((s) => (s.status === 'ready' ? s : { status: 'off', error }));
    }
  }, []);

  useEffect(() => {
    if (!me) {
      setState({ status: 'loading' });
      return;
    }
    refresh();
    const t = setInterval(refresh, 60_000);
    return () => clearInterval(t);
  }, [me?.user.id, refresh]);

  return <SessionCtx.Provider value={{ ...state, refresh }}>{children}</SessionCtx.Provider>;
}

// Wraps an Outreach page: the pages assume a loaded session, and .outreach scopes their stylesheet.
export function OutreachPage({ children }) {
  const session = useSession();
  if (session.status === 'loading') return <Loading />;
  if (session.status === 'off') {
    return (
      <div className="page">
        <Empty icon="plug" title="Outreach isn't available">{session.error?.status === 503 && session.error.message ? `${session.error.message} ` : "Campaigns, inbox and leads couldn't be loaded. "}Everything else in Growth works as usual.</Empty>
      </div>
    );
  }
  return <div className="outreach">{children}</div>;
}

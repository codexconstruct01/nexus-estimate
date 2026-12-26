// Engage area routes: sequencer (campaigns, senders, inbox, suppressions, test mailbox), signals and account agents.
import React from 'react';
import type { PageRoute } from '../../main.tsx';
import { Signals } from './signals.tsx';
import { AccountAgents, AccountAgentDetail } from './account_agents.tsx';

export const routes: PageRoute[] = [
  { path: '/signals', element: <Signals /> },
  { path: '/account-agents', element: <AccountAgents /> },
  { path: '/account-agents/:id', element: <AccountAgentDetail /> },
];

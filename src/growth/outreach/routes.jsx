// Outreach routes: the UpscaleLeads pages, rendered inside Growth's shell. Each path here is unique across the app.
import React from 'react';
import { OutreachPage } from './session.jsx';
import { Campaigns } from './pages/Campaigns.jsx';
import { CampaignDetail } from './pages/CampaignDetail.jsx';
import { Inbox } from './pages/Inbox.jsx';
import { Leads } from './pages/Leads.jsx';
import { Mailboxes } from './pages/Mailboxes.jsx';
import { Deliverability } from './pages/Deliverability.jsx';
import { Settings } from './pages/Settings.jsx';
export { Portal } from './pages/Portal.jsx';

const page = (element) => <OutreachPage>{element}</OutreachPage>;

export const routes = [
  { path: '/outreach/settings', element: page(<Settings />) },
  { path: '/campaigns', element: page(<Campaigns />) },
  { path: '/campaigns/:id', element: page(<CampaignDetail />) },
  { path: '/inbox', element: page(<Inbox />) },
  { path: '/mailboxes', element: page(<Mailboxes />) },
  { path: '/deliverability', element: page(<Deliverability />) },
  { path: '/leads', element: page(<Leads />) },
];

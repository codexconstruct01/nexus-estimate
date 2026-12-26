// Data & admin area: audiences, records, integrations, reports, billing, activity and the API reference.
import React from 'react';
import type { PageRoute } from '../../main.tsx';
import { AudiencesPage, AudienceDetail } from './audiences.tsx';
import { RecordsPage, RecordProfile } from './records.tsx';
import { IntegrationsPage, ProviderDetail } from './integrations.tsx';
import { ReportsPage } from './reports.tsx';
import { ActivityPage } from './activity.tsx';
import { ApiDocsPage } from './apidocs.tsx';

export const routes: PageRoute[] = [
  { path: '/audiences', element: <AudiencesPage /> },
  { path: '/audiences/:id', element: <AudienceDetail /> },
  { path: '/records/:entity', element: <RecordsPage /> },
  { path: '/records/:entity/:id', element: <RecordProfile /> },
  { path: '/integrations', element: <IntegrationsPage /> },
  { path: '/integrations/:provider', element: <ProviderDetail /> },
  { path: '/reports', element: <ReportsPage /> },
  { path: '/activity', element: <ActivityPage /> },
  { path: '/docs/api', element: <ApiDocsPage /> },
];

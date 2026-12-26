// Growth inside Nexus: the same pages and paths as in Growth, shown in Nexus' own frame. Nexus opens this for every address
// that belongs to Growth (src/growth-pages.ts). Signing in happens by itself on this computer.
import React from 'react';
import { Navigate, Route, Routes } from 'react-router-dom';
import '@xyflow/react/dist/style.css';
import './styles.css';
import './outreach/outreach.css';
import { AppProvider, useApp } from './ctx.tsx';
import { ToastProvider, ConfirmProvider, Loading } from './ui.tsx';
import { routes as tableRoutes } from './pages/tables/routes.tsx';
import { routes as findRoutes } from './pages/find.tsx';
import { routes as settingsRoutes } from './pages/settings.tsx';
import { routes as automationRoutes } from './pages/automation/routes.tsx';
import { routes as engageRoutes } from './pages/engage/routes.tsx';
import { routes as dataRoutes } from './pages/data/routes.tsx';
import { routes as outreachRoutes } from './outreach/routes.jsx';
import { OutreachProvider } from './outreach/session.jsx';

export interface PageRoute {
  path: string;
  element: React.ReactNode;
}
const routes: PageRoute[] = [...tableRoutes, ...findRoutes, ...settingsRoutes, ...automationRoutes, ...engageRoutes, ...dataRoutes, ...outreachRoutes];

function Pages() {
  const { me, loading, refreshMe } = useApp();
  if (loading) return <Loading />;
  if (!me) return <div className="page"><p>Growth did not answer.</p><button className="btn" onClick={() => void refreshMe()}>Try again</button></div>;
  return (
    <Routes>
      {routes.map((r) => <Route key={r.path} path={r.path} element={r.element} />)}
      <Route path="*" element={<Navigate to="/campaigns" replace />} />
    </Routes>
  );
}
export default function Growth() {
  return (
    <div className="growth">
      <AppProvider><ToastProvider><ConfirmProvider><OutreachProvider><Pages /></OutreachProvider></ConfirmProvider></ToastProvider></AppProvider>
    </div>
  );
}

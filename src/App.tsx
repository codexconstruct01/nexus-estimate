import { lazy, Suspense } from 'react';
import { Navigate, Route, Routes, useLocation } from 'react-router-dom';
import Dashboard from './pages/Dashboard';
import ProjectView from './pages/ProjectView';
import Pricing from './pages/Pricing';
import Subs from './pages/Subs';
import Workspace from './takeoff/Workspace';
import ConnectClaude from './pages/ConnectClaude';
import { EmailSetupPage, InboxPage, SuppliersPage } from './desk/Pages';
import Shell from './Shell';
import { ChatPage } from './desk/Chat';
import { CompliancePage, ConnectionsPage, FindWorkPage, GcPage, SupplyPage } from './desk/Office';
import CrmPage from './desk/Crm';
import { isGrowth } from './growth-pages';

// Loaded when first opened: tables, finding companies and campaigns are a large part of their own.
const Growth = lazy(() => import('./growth-entry.jsx'));

export default function App() {
  return (
    <Routes>
      {/* The takeoff workspace is full screen, outside the app shell. */}
      <Route path="/projects/:id/takeoff" element={<Workspace />} />
      <Route path="*" element={<Shell><Pages /></Shell>} />
    </Routes>
  );
}

function Pages() {
  const { pathname } = useLocation();
  if (isGrowth(pathname)) return <Suspense fallback={<div className="empty">Loading…</div>}><Growth /></Suspense>;
  return (
    <Routes>
      <Route path="/" element={<Navigate to="/dashboard" replace />} />
      <Route path="/dashboard" element={<Dashboard />} />
      <Route path="/projects/:id/*" element={<ProjectView />} />
      <Route path="/pricing" element={<Pricing />} />
      <Route path="/subs" element={<Subs />} />
      <Route path="/replies" element={<InboxPage />} />
      <Route path="/suppliers" element={<SuppliersPage />} />
      <Route path="/email-setup" element={<EmailSetupPage />} />
      <Route path="/connect" element={<ConnectClaude />} />
      <Route path="/connections" element={<ConnectionsPage />} />
      <Route path="/find-work" element={<FindWorkPage />} />
      <Route path="/crm" element={<CrmPage />} />
      <Route path="/chat" element={<ChatPage />} />
      <Route path="/gc" element={<GcPage />} />
      <Route path="/compliance" element={<CompliancePage />} />
      <Route path="/supply" element={<SupplyPage />} />
      <Route path="*" element={<div className="empty">Page not found.</div>} />
    </Routes>
  );
}

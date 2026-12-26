import { Link, Navigate, Route, Routes, useNavigate, useParams } from 'react-router-dom';
import { api, type Project } from '../api';
import { useAsync } from '../useAsync';
import EstimateTab from './project/EstimateTab';
import SchedulesTab from './project/SchedulesTab';
import BidsTab from './project/BidsTab';
import QcTab from './project/QcTab';
import ProposalTab from './project/ProposalTab';
import SettingsTab from './project/SettingsTab';
import QuotesTab from '../desk/QuotesTab';
import OverviewTab from '../desk/Overview';
import { ContractsTab, DocumentsTab, PurchasingTab, SiteTab, SubmittalsTab } from '../desk/JobTabs';
import { BillingTab, ChangesTab, CloseoutTab, FieldTab } from '../desk/BuildTabs';
import { ChatTab } from '../desk/Chat';
import { SharingTab } from '../desk/Share';
import { day } from '../desk/desk';
import { Icon } from '../takeoff/icons';
import { PAGES } from '../stages';

export default function ProjectView() {
  const params = useParams();
  const pid = Number(params.id);
  const tab = (params['*'] ?? '').split('/')[0] || 'overview';
  const nav = useNavigate();
  const { data: project, error, reload } = useAsync(() => api<Project>(`/projects/${pid}`), [pid]);
  const all = useAsync(() => api<Project[]>('/projects'), [pid]);
  if (error) return <div className="error">{error}</div>;
  if (!project || project.id !== pid) return <div className="empty">Loading…</div>;
  const page = PAGES[tab];
  return (
    <>
      {tab !== 'overview' && page && <>
        <div className="ctx no-print"><Link to={`/projects/${pid}/overview`}><Icon name="chevL" size={14} />Overview</Link>
          <label>Project <select value={pid} onChange={(e) => nav(`/projects/${e.target.value}/${tab}`)}>{(all.data ?? [project]).map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select></label></div>
        <div className="page-head no-print">
          <div><h1>{page.label}</h1><p>{[project.location, project.bid_due && `bid due ${day(project.bid_due)}`, page.about].filter(Boolean).join(' · ')}</p></div>
          {/* Each page puts its own buttons here (PageActions in desk/ui.tsx). */}
          <div className="page-acts" id="page-acts" />
        </div></>}
      <Routes>
        <Route index element={<Navigate to="overview" replace />} />
        <Route path="overview" element={<OverviewTab key={pid} project={project} />} />
        <Route path="site" element={<SiteTab key={pid} pid={pid} />} />
        <Route path="estimate" element={<EstimateTab key={pid} pid={pid} />} />
        <Route path="schedules" element={<SchedulesTab key={pid} pid={pid} />} />
        <Route path="quotes" element={<QuotesTab key={pid} project={project} />} />
        <Route path="bids" element={<BidsTab key={pid} pid={pid} />} />
        <Route path="qc" element={<QcTab key={pid} pid={pid} />} />
        <Route path="proposal" element={<ProposalTab key={pid} project={project} />} />
        <Route path="contracts" element={<ContractsTab key={pid} project={project} />} />
        <Route path="submittals" element={<SubmittalsTab key={pid} pid={pid} />} />
        <Route path="purchasing" element={<PurchasingTab key={pid} project={project} />} />
        <Route path="documents" element={<DocumentsTab key={pid} pid={pid} />} />
        <Route path="field" element={<FieldTab key={pid} pid={pid} />} />
        <Route path="changes" element={<ChangesTab key={pid} pid={pid} />} />
        <Route path="billing" element={<BillingTab key={pid} project={project} />} />
        <Route path="closeout" element={<CloseoutTab key={pid} project={project} />} />
        <Route path="chat" element={<ChatTab key={pid} project={project} />} />
        <Route path="sharing" element={<SharingTab key={pid} project={project} />} />
        <Route path="settings" element={<SettingsTab key={pid} project={project} onSaved={reload} />} />
      </Routes>
    </>
  );
}

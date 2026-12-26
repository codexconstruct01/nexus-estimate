import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Link, NavLink, useLocation, useNavigate } from 'react-router-dom';
import { api, STATUS_LABEL, type Project } from './api';
import { desk, type Company } from './desk/desk';
import { myName } from './desk/Chat';
import { Icon, Logo, type IconName } from './takeoff/icons';
import { TracerBanner, useAiStatus } from './Tracer';
import { PAGES, STAGES, stageOf } from './stages';
import { GROWTH, GROWTH_MORE } from './growth-pages';

export interface Attention { project_id: number | null; project: string; level: 'red' | 'amber' | 'grey'; title: string; to: string }
interface NavInfo { counts: Record<string, number>; unread: number; attention: Attention[] }

type Item = [to: string, label: string, icon: IconName];
const TOP: Item[] = [['/dashboard', 'Dashboard', 'dash'], ['/find-work', 'Find work', 'search'], ['/crm', 'Clients', 'people'], ['/replies', 'Supplier replies', 'callout'], ['/chat', 'Team chat', 'callout']];
const COMPANY: Item[] = [['/suppliers', 'Suppliers', 'cart'], ['/subs', 'Subcontractors', 'people'], ['/compliance', 'Compliance', 'check'], ['/pricing', 'Pricing library', 'price'], ['/email-setup', 'Company details', 'file'], ['/connections', 'Connections', 'plug'], ['/connect', 'Connect Claude', 'tracer']];
/** The same data seen from another chair. Each desk shows first what that role works with; every page stays reachable by search. */
const DESKS: Record<string, { label: string; top: Item[]; company: Item[]; stages: string[] | null }> = {
  sub: { label: 'Subcontractor', top: TOP, company: COMPANY, stages: null },
  gc: { label: 'General contractor', top: [['/gc', 'General contractor desk', 'dash'], ['/find-work', 'Find work', 'search'], ['/crm', 'Clients', 'people'], ['/chat', 'Team chat', 'callout']], company: [['/subs', 'Subcontractors', 'people'], ['/compliance', 'Compliance', 'check'], ['/suppliers', 'Suppliers', 'cart'], ['/email-setup', 'Company details', 'file'], ['/connections', 'Connections', 'plug']], stages: ['takeoff', 'estimate', 'bids', 'qc', 'proposal', 'contracts', 'submittals', 'documents', 'field', 'changes', 'billing', 'closeout', 'chat', 'sharing'] },
  supplier: { label: 'Supplier', top: [['/supply', 'Supplier desk', 'dash'], ['/supply?tab=deliveries', 'Deliveries', 'cart'], ['/supply?tab=notices', 'Notices', 'flag'], ['/supply?tab=customers', 'Customers', 'people'], ['/crm', 'Clients', 'people'], ['/chat', 'Team chat', 'callout']], company: [['/pricing', 'Pricing library', 'price'], ['/email-setup', 'Company details', 'file'], ['/connections', 'Connections', 'plug']], stages: [] },
};
const EVERY: Item[] = [...new Map([...TOP, ...COMPANY, ...DESKS.gc.top, ...DESKS.supplier.top, ...GROWTH, ...GROWTH_MORE].map((x) => [x[0], x] as const)).values()];
const initials = (s: string) => s.split(/\s+/).filter((w) => /^[\p{L}\p{N}]/u.test(w)).slice(0, 2).map((w) => w[0].toUpperCase()).join('') || 'N';

/** Sidebar, top bar and search around every page except the full-screen takeoff. */
export default function Shell({ children }: { children: ReactNode }) {
  const ai = useAiStatus();
  const loc = useLocation();
  const [projects, setProjects] = useState<Project[]>([]);
  const [info, setInfo] = useState<NavInfo | null>(null);
  const [co, setCo] = useState<Company | null>(null);
  const [find, setFind] = useState<'' | 'all' | 'projects'>('');
  const [bell, setBell] = useState(false);
  const [drawer, setDrawer] = useState(false);
  const [role, setRole] = useState(() => { const r = localStorage.getItem('ne.desk') ?? 'sub'; return r in DESKS ? r : 'sub'; });
  const seat = DESKS[role]; const go = useNavigate();

  const match = /^\/projects\/(\d+)(?:\/([\w-]+))?/.exec(loc.pathname);
  const here = match ? Number(match[1]) : 0;
  // Outside a project the sidebar keeps the steps of the one you had open last.
  useEffect(() => { if (here) localStorage.setItem('ne.project', String(here)); }, [here]);
  const pid = here || Number(localStorage.getItem('ne.project')) || 0;
  const project = projects.find((p) => p.id === pid) ?? (here ? undefined : projects[0]);

  // The desk may be off; the sidebar then simply shows no counts.
  const load = useCallback(() => {
    void api<Project[]>('/projects').then(setProjects).catch(() => {});
    void desk<NavInfo>(`/nav?project_id=${pid}&me=${encodeURIComponent(myName())}`).then(setInfo).catch(() => setInfo(null));
    void desk<Company>('/company').then(setCo).catch(() => {});
  }, [pid]);
  useEffect(() => { load(); const t = setInterval(load, 60_000); return () => clearInterval(t); }, [load, loc.pathname]);
  useEffect(() => { setBell(false); setDrawer(false); window.scrollTo(0, 0); }, [loc.pathname]);
  useEffect(() => {
    const key = (e: KeyboardEvent) => { if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); setFind((f) => (f ? '' : 'all')); } if (e.key === 'Escape') setBell(false); };
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  }, []);

  const tab = match?.[2] ?? 'overview';
  const stage = match ? stageOf(tab) : '';
  const title = match ? PAGES[tab]?.label ?? 'Project' : (EVERY.find(([to]) => to === loc.pathname) ?? EVERY.find(([to]) => loc.pathname.startsWith(`${to}/`)))?.[1] ?? 'Nexus Estimate';
  const link = (to: string, label: string, icon: IconName, n?: number) => (
    <NavLink key={to} to={to} className={({ isActive }) => `nav-link${isActive && (!to.startsWith('/supply') || to === `${loc.pathname}${/tab=(?!quotes)/.test(loc.search) ? loc.search : ''}`) ? ' active' : ''}`}><Icon name={icon} size={16} />{label}
      {to === '/connect' && ai.items.some((s) => s.state === 'working') ? <span className="nav-live" title="Tracer is marking" /> : n ? <span className="n">{n}</span> : null}</NavLink>);
  const name = co?.sender || 'Your name';

  return (
    <div className={`shell${drawer ? ' open' : ''}`}>
      <div className="scrim" onClick={() => setDrawer(false)} />
      <aside className="sidebar no-print" aria-label="Main navigation">
        <Link to="/dashboard" className="brand"><span className="brand-mark"><Logo size={15} /></span>Nexus Estimate</Link>
        <label className="side-desk">Desk<select value={role} onChange={(e) => { const r = e.target.value; localStorage.setItem('ne.desk', r); setRole(r); go(DESKS[r].top[0][0]); }}>{Object.entries(DESKS).map(([k, d]) => <option key={k} value={k}>{d.label}</option>)}</select></label>
        {project && seat.stages?.length !== 0 && <button className="side-switch" onClick={() => setFind('projects')} aria-label={`Project: ${project.name}. Switch project`} title={project.name}><i>{initials(project.name)}</i><span><b>{project.name}</b><small>{STATUS_LABEL[project.status] ?? project.status}</small></span><Icon name="sort" size={15} /></button>}
        <nav className="side-nav">
          {seat.top.map(([to, label, icon]) => link(to, label, icon, to === '/replies' ? info?.unread : to === '/crm' ? info?.counts.crm : to === '/chat' ? info?.counts.chat : undefined))}
          <div className="side-grp">Find and win work</div>
          {GROWTH.map(([to, label, icon]) => link(to, label, icon))}
          {project && seat.stages?.length !== 0 && <>
            {link(`/projects/${project.id}/overview`, 'Project overview', 'list')}
            {STAGES.map((s) => ({ ...s, pages: s.pages.filter((p) => !seat.stages || seat.stages.includes(p)) })).filter((s) => s.pages.length).map((s, i) => <div key={s.name} style={{ display: 'contents' }}><div className="side-grp">{s.name === 'Together' ? s.name : `${i + 1} · ${s.name}`}</div>{s.pages.map((p) => link(`/projects/${project.id}/${p}`, PAGES[p].label, PAGES[p].icon, info?.counts[p]))}</div>)}</>}
          <div className="side-grp">Company</div>
          {seat.company.map(([to, label, icon]) => link(to, label, icon))}
        </nav>
        <Link to="/email-setup" className="side-org"><span className="avatar">{co?.sender ? initials(co.sender) : 'N'}</span><span><b>{name}</b><small>{co?.name || 'Add your company'}</small></span></Link>
      </aside>
      <div style={{ minWidth: 0 }}>
        <header className="topbar no-print">
          <button className="icon-btn menu-btn" aria-label="Open menu" onClick={() => setDrawer(true)}><Icon name="list" /></button>
          <div className="crumb">{match && project ? <><Link to={`/projects/${project.id}/overview`}>{project.name}</Link>{stage && <> / {stage}</>} / <b>{title}</b></> : <b>{title}</b>}</div>
          <button className="find" onClick={() => setFind('all')} aria-label="Search projects and pages"><Icon name="search" size={15} /><span>Search projects and pages</span><kbd>Ctrl K</kbd></button>
          <Link to="/replies" className="icon-btn" aria-label={`Supplier replies, ${info?.unread ?? 0} unread`}><Icon name="callout" />{!!info?.unread && <i className="dt" />}</Link>
          <div style={{ position: 'relative' }}>
            <button className="icon-btn" aria-label={`Needs attention, ${info?.attention.length ?? 0}`} aria-expanded={bell} onClick={() => setBell(!bell)}><Icon name="bell" />{!!info?.attention.length && <i className="dt" />}</button>
            {bell && <div className="pop"><AttentionList items={info?.attention ?? []} /></div>}
          </div>
          <Link to="/email-setup" className="avatar" aria-label="Your company" title={name}>{co?.sender ? initials(co.sender) : 'N'}</Link>
        </header>
        <main className="main"><TracerBanner statuses={ai} />{children}</main>
      </div>
      {find && <Palette projects={projects} current={project?.id ?? 0} only={find === 'projects'} onClose={() => setFind('')} />}
    </div>
  );
}

export function AttentionList({ items, limit }: { items: Attention[]; limit?: number }) {
  const [all, setAll] = useState(false);
  if (!items.length) return <div className="empty">Nothing needs you right now.</div>;
  const shown = limit && !all ? items.slice(0, limit) : items;
  return <>{shown.map((a, i) => <Link key={i} to={a.to} className="att"><i className={a.level} /><span><b>{a.title}</b><span>{a.project || 'All projects'}</span></span></Link>)}
    {shown.length < items.length && <button className="att" style={{ width: '100%', border: 0, background: 'none', font: 'inherit', cursor: 'pointer', color: 'var(--accent)' }} onClick={() => setAll(true)}>Show all {items.length}</button>}</>;
}

function Palette({ projects, current, only, onClose }: { projects: Project[]; current: number; only: boolean; onClose: () => void }) {
  const nav = useNavigate();
  const loc = useLocation();
  const [q, setQ] = useState('');
  const [at, setAt] = useState(0);
  const list = useRef<HTMLUListElement>(null);
  const back = useRef(document.activeElement as HTMLElement | null);
  useEffect(() => { const el = back.current; return () => el?.focus?.(); }, []);
  const hits = useMemo(() => {
    const words = q.toLowerCase().split(/\s+/).filter(Boolean);
    const ok = (s: string) => words.every((w) => s.toLowerCase().includes(w));
    // Switching projects keeps you on the same page, so two bids can be compared step by step.
    const tab = /^\/projects\/\d+\/([\w-]+)/.exec(loc.pathname)?.[1] ?? 'overview';
    const P = projects.filter((p) => ok(`${p.name} ${p.client} ${p.location}`)).map((p) => ({ group: 'Projects', label: p.name, side: p.id === current ? 'Open now' : STATUS_LABEL[p.status] ?? '', icon: 'file' as IconName, to: `/projects/${p.id}/${only ? tab : 'overview'}` }));
    if (only) return P;
    const name = projects.find((p) => p.id === current)?.name ?? '';
    const steps = current ? ['overview', ...STAGES.flatMap((s) => s.pages), 'settings'].filter((k) => ok(`${PAGES[k].label} ${name}`)).map((k) => ({ group: 'Steps of this project', label: PAGES[k].label, side: '', icon: PAGES[k].icon, to: `/projects/${current}/${k}` })) : [];
    const pages = EVERY.filter(([, l]) => ok(l)).map(([to, label, icon]) => ({ group: 'Pages', label, side: '', icon, to }));
    return words.length ? [...P, ...steps, ...pages] : [...P.slice(0, 6), ...steps, ...pages];
  }, [q, projects, current, only, loc.pathname]);
  const go = (to: string) => { onClose(); nav(to); };
  useEffect(() => { list.current?.querySelector('[aria-selected=true]')?.scrollIntoView({ block: 'nearest' }); }, [at]);
  return (
    <div className="palette" role="dialog" aria-modal="true" aria-label={only ? 'Switch project' : 'Search'} onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div>
        <input autoFocus role="combobox" aria-expanded="true" aria-controls="pal" aria-activedescendant={hits.length ? `pal-${at}` : undefined} aria-label={only ? 'Find a project' : 'Search projects and pages'} placeholder={only ? 'Find a project' : 'Search projects and pages'} value={q} onChange={(e) => { setQ(e.target.value); setAt(0); }}
          onKeyDown={(e) => { if (e.key === 'Escape') onClose(); else if (e.key === 'Tab') e.preventDefault(); else if (e.key === 'ArrowDown') { e.preventDefault(); setAt((a) => Math.min(hits.length - 1, a + 1)); } else if (e.key === 'ArrowUp') { e.preventDefault(); setAt((a) => Math.max(0, a - 1)); } else if (e.key === 'Enter' && hits[at]) go(hits[at].to); }} />
        <ul id="pal" role="listbox" ref={list}>{hits.map((h, i) => [h.group !== hits[i - 1]?.group && <li key={`g${h.group}`} className="gl" role="presentation">{h.group}</li>,
          <li key={h.to + i} id={`pal-${i}`} role="option" aria-selected={i === at} onMouseMove={() => setAt(i)} onClick={() => go(h.to)}><Icon name={h.icon} size={16} />{h.label}<small>{h.side}</small></li>])}
          {!hits.length && <li className="empty" role="presentation">Nothing matches.</li>}</ul>
      </div>
    </div>
  );
}

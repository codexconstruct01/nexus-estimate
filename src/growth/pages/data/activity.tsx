// Activity: the workspace audit feed (paged) and the current user's notifications (mark read, follow links).
import React, { useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { api, useApi, useEvents, fmtDate, ago } from '../../api.ts';
import { Button, Input, Tabs, Badge, Card, Empty, ErrorBox, Loading, JsonView, useToast } from '../../ui.tsx';
import { PageHead } from './shared.tsx';

const PAGE = 50;

// Where an audit target lives in the app (list pages for areas without a stable detail route).
const TARGET_LINK: Record<string, (id: string) => string> = {
  table: (id) => `/tables/${id}`,
  workflow: (id) => `/workflows/${id}`,
  audience: (id) => `/audiences/${id}`,
  company: (id) => `/records/companies/${id}`,
  person: (id) => `/records/people/${id}`,
  companies: () => '/records/companies',
  people: () => '/records/people',
  credential: () => '/integrations',
  custom_provider: (id) => `/integrations/${id}`,
  agent: () => '/agents',
  account_agent_program: () => '/account-agents',
  campaign: () => '/campaigns',
  api_key: () => '/settings?tab=api',
  invitation: () => '/settings?tab=members',
  membership: () => '/settings?tab=members',
  workspace: () => '/settings',
};

const humanize = (s: string) => s.replace(/[._]/g, ' ');

export function ActivityPage() {
  const [params, setParams] = useSearchParams();
  const tab = params.get('tab') === 'notifications' ? 'notifications' : 'activity';
  const notes = useApi<any>('/notifications');
  useEvents(['notifications'], () => notes.reload());
  return (
    <div className="page">
      <PageHead title="Activity" sub="Everything that happened in this workspace, and notifications addressed to you." />
      <Tabs value={tab} onChange={(t) => setParams(t === 'activity' ? {} : { tab: t })} tabs={[{ id: 'activity', label: 'Workspace activity' }, { id: 'notifications', label: <>Notifications{notes.data?.unread ? <> <Badge tone="err">{notes.data.unread}</Badge></> : null}</> }]} />
      {tab === 'activity' ? <Feed /> : <Notifications notes={notes} />}
    </div>
  );
}

function Feed() {
  const [offset, setOffset] = useState(0);
  const [q, setQ] = useState('');
  const [open, setOpen] = useState<string | null>(null);
  const feed = useApi<any[]>(`/activity?limit=${PAGE}&offset=${offset}`);
  const ql = q.trim().toLowerCase();
  const items = (feed.data ?? []).filter((a) => !ql || `${a.action} ${a.actor_name ?? ''} ${a.actor_email ?? ''} ${a.target_type ?? ''}`.toLowerCase().includes(ql));
  return (
    <Card pad={false}>
      <div className="row wrap between" style={{ padding: 10, borderBottom: '1px solid var(--border)' }}>
        <div style={{ width: 280, maxWidth: '100%' }}><Input sm placeholder="Filter this page by action or person" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Filter activity" /></div>
        <Button size="sm" variant="ghost" icon="refresh" onClick={feed.reload}>Refresh</Button>
      </div>
      {feed.error ? <div style={{ padding: 12 }}><ErrorBox error={feed.error} onRetry={feed.reload} /></div> : !feed.data ? <Loading /> : !feed.data.length ? (
        <Empty icon="history" title={offset ? 'No older activity' : 'No activity yet'}>Changes to tables, workflows, audiences, connections, billing and members are recorded here.</Empty>
      ) : (
        <>
          {items.map((a) => {
            const link = a.target_type && TARGET_LINK[a.target_type]?.(a.target_id);
            const hasData = a.data && Object.keys(a.data).length > 0;
            return (
              <div key={a.id} className="list-item" style={{ alignItems: 'flex-start' }}>
                <span className={`dot ${/failed|deleted|revoked|removed/.test(a.action) ? 'err' : /created|added|published|imported/.test(a.action) ? 'ok' : 'info'}`} style={{ marginTop: 6 }} />
                <div className="grow" style={{ minWidth: 0 }}>
                  <div className="small">
                    <b>{a.actor_name || a.actor_email || a.actor_type}</b> <span className="muted">{humanize(a.action)}</span>
                    {a.target_type && <> {link ? <Link to={link}>{humanize(a.target_type)}</Link> : <span className="faint">{humanize(a.target_type)}</span>}</>}
                  </div>
                  {hasData && (
                    <button type="button" className="tiny faint" style={{ all: 'unset', cursor: 'pointer', fontSize: 11, color: 'var(--text-3)', overflowWrap: 'anywhere' }} onClick={() => setOpen(open === a.id ? null : a.id)}>
                      {open === a.id ? 'Hide details' : Object.entries(a.data).slice(0, 4).map(([k, v]) => `${k}: ${typeof v === 'object' ? JSON.stringify(v) : v}`).join(' · ').slice(0, 160)}
                    </button>
                  )}
                  {open === a.id && <JsonView value={a.data} max={4000} />}
                </div>
                <span className="tiny faint nowrap" title={fmtDate(a.created_at)}>{ago(a.created_at)}</span>
              </div>
            );
          })}
          {!items.length && <div className="faint small" style={{ padding: 16 }}>Nothing on this page matches.</div>}
          <div className="row" style={{ justifyContent: 'flex-end', padding: 8 }}>
            <span className="small muted">{offset + 1}–{offset + feed.data.length}</span>
            <Button size="sm" iconOnly icon="chevLeft" disabled={offset === 0} onClick={() => setOffset(Math.max(0, offset - PAGE))} aria-label="Newer" />
            <Button size="sm" iconOnly icon="chevRight" disabled={feed.data.length < PAGE} onClick={() => setOffset(offset + PAGE)} aria-label="Older" />
          </div>
        </>
      )}
    </Card>
  );
}

function Notifications({ notes }: { notes: any }) {
  const nav = useNavigate();
  const toast = useToast();
  const mark = async (ids: string[] | 'all') => {
    try {
      await api.post('/notifications/read', { ids });
      notes.reload();
    } catch (e: any) {
      toast(e.message, 'err');
    }
  };
  if (notes.error) return <ErrorBox error={notes.error} onRetry={notes.reload} />;
  if (!notes.data) return <Loading />;
  return (
    <Card pad={false} title={`${notes.data.unread} unread`} actions={<Button size="sm" disabled={!notes.data.unread} onClick={() => mark('all')}>Mark all read</Button>}>
      {!notes.data.items.length ? <Empty icon="bell" title="You're all caught up">Run completions, sync failures, approvals, billing changes and signals you subscribe to appear here.</Empty> : notes.data.items.map((n: any) => (
        <div key={n.id} className={`list-item ${n.link ? 'click' : ''}`} onClick={() => { if (!n.read) mark([n.id]); if (n.link) nav(n.link); }} style={{ alignItems: 'flex-start' }}>
          <span className={`dot ${n.read ? '' : 'info'}`} style={{ marginTop: 6 }} />
          <div className="grow">
            <div className={n.read ? '' : 'bold'}>{n.title}</div>
            {n.body && <div className="small muted" style={{ overflowWrap: 'anywhere' }}>{n.body}</div>}
            <div className="tiny faint">{ago(n.created_at)} · {humanize(n.kind)}{n.user_id ? '' : ' · everyone'}</div>
          </div>
          {!n.read && <Button size="sm" variant="ghost" onClick={(e) => { e.stopPropagation(); mark([n.id]); }}>Mark read</Button>}
        </div>
      ))}
    </Card>
  );
}

// Shared bits for the Engage area: sequencer sub-navigation, picker option builders, a throttled reload hook,
// deliverability scoring and pasted-list parsing.
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { api } from '../../api.ts';
import { Tabs, Badge, Spinner, Icon } from '../../ui.tsx';

const SEQ_TABS = [
  { id: '/sequencer', label: 'Campaigns' },
  { id: '/sequencer/senders', label: 'Senders' },
  { id: '/sequencer/inbox', label: 'Inbox' },
  { id: '/sequencer/suppressions', label: 'Suppression list' },
  { id: '/sequencer/test-mailbox', label: 'Test mailbox' },
];

// Page heading plus the sequencer's sub-navigation tabs.
export function SequencerHead({ title, sub, actions }: { title: React.ReactNode; sub?: React.ReactNode; actions?: React.ReactNode }) {
  const loc = useLocation();
  const nav = useNavigate();
  const cur = [...SEQ_TABS].reverse().find((t) => loc.pathname.startsWith(t.id))?.id ?? '/sequencer';
  return (
    <>
      <div className="page-head">
        <div>
          <h1>{title}</h1>
          {sub && <div className="sub">{sub}</div>}
        </div>
        {actions && <div className="row wrap">{actions}</div>}
      </div>
      <Tabs tabs={SEQ_TABS} value={cur} onChange={(id) => nav(id)} />
    </>
  );
}

export function BackLink({ to, children }: { to: string; children: React.ReactNode }) {
  return (
    <Link to={to} style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
      <Icon name="chevLeft" size={14} />
      {children}
    </Link>
  );
}

// Flattens GET /tree into select options ("Workbook / Table").
export function tableOptions(tree: any): { value: string; label: string }[] {
  return (tree?.workbooks ?? []).flatMap((w: any) => (w.tables ?? []).map((t: any) => ({ value: t.id, label: `${w.name} / ${t.name}` })));
}

export const TIMEZONES: string[] = (() => {
  try {
    const list = (Intl as any).supportedValuesOf('timeZone') as string[];
    return list.includes('UTC') ? list : ['UTC', ...list];
  } catch {
    return ['UTC'];
  }
})();

export function isTimezone(tz: string) {
  if (!tz) return false;
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

export const WEEKDAYS =['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

export function splitValues(text: string) {
  return text.split(/[\s,;]+/).map((s) => s.trim()).filter(Boolean);
}

// Calls fn at most once per window (coalesces bursts of realtime events into one reload).
export function useCoalesced(fn: () => void, ms = 1500) {
  const t = useRef<any>(null);
  const ref = useRef(fn);
  ref.current = fn;
  useEffect(() => () => clearTimeout(t.current), []);
  return useCallback(() => {
    if (t.current) return;
    t.current = setTimeout(() => {
      t.current = null;
      ref.current();
    }, ms);
  }, [ms]);
}

export function ScoreBadge({ score }: { score: number | null | undefined }) {
  if (score === null || score === undefined) return <Badge>—</Badge>;
  return (
    <Badge tone={score >= 80 ? 'ok' : score >= 60 ? 'warn' : 'err'} title="Deliverability score (0–100)">
      {score}/100
    </Badge>
  );
}

// Live deliverability score for a subject/body pair (debounced POST /sequencer/deliverability).
export function useDeliverability(subject: string, body: string) {
  const [res, setRes] = useState<{ score: number; issues: { level: string; message: string }[] } | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (!body.trim()) {
      setRes(null);
      return;
    }
    let live = true;
    setLoading(true);
    const t = setTimeout(() => {
      api
        .post('/sequencer/deliverability', { subject, body })
        .then((r) => live && (setRes(r), setError(null)))
        .catch((e) => live && setError(e.message))
        .finally(() => live && setLoading(false));
    }, 600);
    return () => {
      live = false;
      clearTimeout(t);
    };
  }, [subject, body]);
  return { res, loading, error };
}

export function DeliverabilityPanel({ subject, body }: { subject: string; body: string }) {
  const { res, loading, error } = useDeliverability(subject, body);
  if (!body.trim()) return <div className="tiny faint">Write a body to see the deliverability score.</div>;
  return (
    <div className="col" style={{ gap: 4 }}>
      <div className="row small">
        <span className="muted">Deliverability</span>
        {res ? <ScoreBadge score={res.score} /> : null}
        {loading && <Spinner />}
        {error && <span className="tiny" style={{ color: 'var(--err)' }}>{error}</span>}
      </div>
      {res?.issues.map((i, n) => (
        <div key={n} className="tiny" style={{ color: i.level === 'error' ? 'var(--err)' : 'var(--warn)' }}>
          {i.level === 'error' ? '✗' : '!'} {i.message}
        </div>
      ))}
      {res && !res.issues.length && <div className="tiny" style={{ color: 'var(--ok)' }}>No issues found.</div>}
    </div>
  );
}

function splitCsvLine(line: string, delim: string) {
  const out: string[] = [];
  let cur = '';
  let q = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (q) {
      if (ch === '"' && line[i + 1] === '"') {
        cur += '"';
        i++;
      } else if (ch === '"') q = false;
      else cur += ch;
    } else if (ch === '"') q = true;
    else if (ch === delim) {
      out.push(cur.trim());
      cur = '';
    } else cur += ch;
  }
  out.push(cur.trim());
  return out;
}

// Pasted contacts: CSV/TSV with a header row that includes "email" (other columns become merge fields),
// or any text containing email addresses.
export function parseContacts(text: string): { email: string; merge?: Record<string, string> }[] {
  const lines = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  if (!lines.length) return [];
  const delim = lines[0].includes('\t') ? '\t' : ',';
  const head = splitCsvLine(lines[0], delim).map((h) => h.toLowerCase());
  const ei = head.findIndex((h) => h === 'email' || h === 'email address' || h === 'e-mail');
  if (head.length > 1 && ei >= 0) {
    const keys = head.map((h) => h.replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, ''));
    return lines
      .slice(1)
      .map((l) => {
        const cells = splitCsvLine(l, delim);
        const merge: Record<string, string> = {};
        keys.forEach((k, i) => {
          if (k && i !== ei && cells[i]) merge[k] = cells[i];
        });
        return { email: (cells[ei] ?? '').trim(), merge };
      })
      .filter((c) => c.email);
  }
  return [...new Set(text.match(/[^\s,;<>"'()]+@[^\s,;<>"'()]+/g) ?? [])].map((email) => ({ email }));
}

export const INTERVALS = [
  { value: '15', label: 'Every 15 minutes' },
  { value: '60', label: 'Hourly' },
  { value: '360', label: 'Every 6 hours' },
  { value: '720', label: 'Every 12 hours' },
  { value: '1440', label: 'Daily' },
  { value: '10080', label: 'Weekly' },
  { value: '43200', label: 'Every 30 days' },
];

export function intervalLabel(min: number) {
  return INTERVALS.find((i) => Number(i.value) === Number(min))?.label ?? (min % 1440 === 0 ? `Every ${min / 1440} days` : min % 60 === 0 ? `Every ${min / 60} hours` : `Every ${min} minutes`);
}

export function recordLink(entityType: string | null | undefined, id: string | null | undefined) {
  if (!id) return null;
  return entityType === 'person' ? `/records/people/${id}` : `/records/companies/${id}`;
}

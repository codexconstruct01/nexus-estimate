// Takes rows of a table into the rest of Nexus: the supplier list, the clients, or an email campaign.
import React, { useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Button, Callout, ErrorBox, Field, Modal, Seg, Select } from '../../ui.tsx';

type Kind = 'suppliers' | 'clients' | 'campaign';
const FIELDS: Record<Kind, [string, string][]> = {
  suppliers: [['company', 'Company'], ['email', 'Email'], ['trade', 'What they supply'], ['first_name', 'First name'], ['last_name', 'Last name'], ['title', 'Job title'], ['phone', 'Phone'], ['location', 'Location'], ['website', 'Website']],
  clients: [['name', 'Name'], ['company', 'Company'], ['email', 'Email'], ['phone', 'Phone'], ['address', 'Address']],
  campaign: [['email', 'Email'], ['first_name', 'First name'], ['last_name', 'Last name'], ['company', 'Company'], ['title', 'Job title'], ['phone', 'Phone'], ['website', 'Website'], ['location', 'Location']],
};
const NAMES: Record<string, RegExp> = { company: /^(company|company name|name of company|organi[sz]ation|business|account)$/i, email: /^(e-?mail|work e-?mail|contact e-?mail|e-?mail address|emails?)$/i, trade: /^(supplies|trade|what they supply|industry|category)$/i, first_name: /^first ?name$/i, last_name: /^(last ?name|surname)$/i, title: /^(job ?title|title|role|position)$/i, phone: /^(phone|telephone|phone number|contact phone|mobile|phones?)$/i, location: /^(location|city|headquarters|hq)$/i, website: /^(website|domain|url|company domain|web)$/i, name: /^(name|full ?name|contact|contact name)$/i, address: /^(address|street address|postal address)$/i };
const call = async (path: string, body?: unknown) => {
  const r = await fetch(`/api/desk/growth${path}`, body ? { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) } : undefined);
  const d = await r.json().catch(() => null); if (!r.ok) throw new Error(d?.error ?? 'It did not work. Try again.'); return d;
};

export function UseRows({ tableId, columns, rowIds, onClose }: { tableId: string; columns: { id: string; name: string }[]; rowIds: string[]; onClose: () => void }) {
  const nav = useNavigate();
  const [kind, setKind] = useState<Kind>('suppliers');
  const guess = useMemo(() => Object.fromEntries(Object.entries(NAMES).map(([k, re]) => [k, columns.find((c) => re.test(c.name.trim()))?.id ?? ''])), [columns]);
  const [map, setMap] = useState<Record<string, string>>(guess);
  const [camps, setCamps] = useState<{ id: number; name: string }[]>([]);
  const [camp, setCamp] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [done, setDone] = useState<{ added: number; merged: number; problems: string[]; to: string } | null>(null);
  useEffect(() => { call('/campaigns').then(setCamps).catch(() => {}); }, []);
  const go = async () => {
    setBusy(true); setError('');
    try { setDone(await call('/from-table', { kind, table_id: tableId, row_ids: rowIds, map: Object.fromEntries(FIELDS[kind].map(([k]) => [k, map[k]]).filter(([, v]) => v)), campaign_id: camp || null })); } catch (e) { setError((e as Error).message); } finally { setBusy(false); }
  };
  return (
    <Modal title={`Use ${rowIds.length} row${rowIds.length === 1 ? '' : 's'}`} onClose={onClose}
      footer={done ? <><Button onClick={onClose}>Stay here</Button><Button variant="primary" onClick={() => nav(done.to)}>Open</Button></> : <><Button onClick={onClose}>Cancel</Button><Button variant="primary" loading={busy} disabled={!map.email && kind !== 'clients'} onClick={() => void go()}>{kind === 'campaign' ? 'Add to campaign' : 'Add'}</Button></>}>
      {error && <ErrorBox error={new Error(error)} />}
      {done ? <><p>{done.added} added{done.merged ? `, ${done.merged} were already there and had their gaps filled` : ''}.</p>{done.problems.length > 0 && <Callout tone="warn">{done.problems.length} left out:<ul>{done.problems.slice(0, 12).map((p) => <li key={p}>{p}</li>)}</ul></Callout>}</>
        : <>
          <Field label="Put them in"><Seg value={kind} onChange={(v: string) => setKind(v as Kind)} options={[{ value: 'suppliers', label: 'Suppliers' }, { value: 'clients', label: 'Clients' }, { value: 'campaign', label: 'Email campaign' }]} /></Field>
          {kind === 'campaign' && <Field label="Campaign"><Select value={camp} onChange={(e) => setCamp(e.target.value)} options={[{ value: '', label: 'A new campaign' }, ...camps.map((c) => ({ value: String(c.id), label: c.name }))]} /></Field>}
          {FIELDS[kind].map(([k, l]) => <Field key={k} label={l}><Select value={map[k] ?? ''} onChange={(e) => setMap({ ...map, [k]: e.target.value })} options={[{ value: '', label: 'Not in this table' }, ...columns.map((c) => ({ value: c.id, label: c.name }))]} /></Field>)}
        </>}
    </Modal>
  );
}

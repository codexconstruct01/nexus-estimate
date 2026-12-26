import React, { useState } from 'react';
import { api } from '../api.js';
import { useApi, useAction, Card, Field, HealthMeter, Icon } from '../ui.jsx';

export function Deliverability() {
  const { data: boxes } = useApi('/mailboxes');
  const [domain, setDomain] = useState('');
  const [result, setResult] = useState(null);
  const [copy, setCopy] = useState({ subject: '', body: '' });
  const [spam, setSpam] = useState(null);
  const [run, busy] = useAction();
  const domains = [...new Set((boxes || []).filter(b => b.provider !== 'sandbox').map(b => b.email.split('@')[1]))];

  const check = async d => { setDomain(d); setResult(await run(() => api.post('/tools/domain-check', { domain: d }))); };
  return (
    <div className="page">
      <div className="page-head"><div><h1>Deliverability</h1><p className="sub">Check domain authentication, mailbox health and copy before you send.</p></div></div>
      <div className="grid g2" style={{ alignItems: 'start' }}>
        <div className="col">
          <Card title="Domain authentication (SPF, DKIM, DMARC, MX)">
            <form className="row" style={{ flexWrap: 'nowrap' }} onSubmit={e => { e.preventDefault(); check(domain); }}>
              <input value={domain} onChange={e => setDomain(e.target.value)} placeholder="yourdomain.com" aria-label="Domain" />
              <button className="btn primary" disabled={busy || !domain}>{busy ? 'Checking…' : 'Check'}</button>
            </form>
            {domains.length > 0 && <div className="chips" style={{ marginTop: 10 }}>{domains.map(d => <button key={d} className="chip" onClick={() => check(d)}>{d}</button>)}</div>}
            {result && (
              <div className="col" style={{ marginTop: 16 }}>
                <div className="row"><h3>{result.domain}</h3><div className="spacer" /><span className={`badge ${result.score === 100 ? 'good' : result.score >= 75 ? 'warn' : 'bad'}`}>{result.score}% configured</span></div>
                {result.checks.map(c => (
                  <div key={c.name} className="row" style={{ alignItems: 'flex-start', flexWrap: 'nowrap' }}>
                    <span className={`badge ${c.ok ? (c.warn ? 'warn' : 'good') : 'bad'}`} style={{ minWidth: 90, justifyContent: 'center' }}>{c.ok ? (c.warn ? '⚠' : '✓') : '✗'} {c.name}</span>
                    <code style={{ wordBreak: 'break-all', fontSize: 12 }}>{c.detail}</code>
                  </div>
                ))}
              </div>
            )}
          </Card>
          <Card title="Mailbox inbox placement" pad={false}>
            <div className="table-wrap"><table><thead><tr><th>Mailbox</th><th>Warm-up</th><th>Inbox placement (14d)</th></tr></thead>
              <tbody>{(boxes || []).map(b => <tr key={b.id}><td>{b.email}</td><td>{b.warmup_enabled ? <span className="badge brand">On</span> : <span className="badge">Off</span>}</td><td><HealthMeter value={b.health} /></td></tr>)}</tbody></table></div>
            <div className="card-body small muted">Placement is measured on warm-up emails exchanged with other mailboxes in the network: the share that landed in the inbox rather than spam.</div>
          </Card>
        </div>
        <Card title="Spam word & copy checker">
          <div className="col">
            <Field label="Subject"><input value={copy.subject} onChange={e => setCopy({ ...copy, subject: e.target.value })} /></Field>
            <Field label="Body"><textarea rows={10} value={copy.body} onChange={e => setCopy({ ...copy, body: e.target.value })} /></Field>
            <div><button className="btn primary" onClick={async () => setSpam(await run(() => api.post('/tools/spam-check', copy)))}><Icon name="shield" />Check copy</button></div>
            {spam && (
              <div className="col">
                <div className="row"><b>Score {spam.score}/100</b><span className="muted small">{spam.words} words · {spam.links} links</span></div>
                {spam.issues.length ? <ul style={{ margin: 0, paddingLeft: 18 }}>{spam.issues.map(i => <li key={i}>{i}</li>)}</ul> : <div className="alert">Looks clean.</div>}
              </div>
            )}
            <div className="small muted">
              <b>Checklist:</b> warm up new mailboxes 2-3 weeks; stay under 50 cold emails/mailbox/day; use a separate sending domain; keep bounce rate under 3%; avoid images and multiple links in first emails; send plain text when possible.
            </div>
          </div>
        </Card>
      </div>
    </div>
  );
}

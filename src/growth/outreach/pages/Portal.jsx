import React from 'react';
import { useParams } from 'react-router-dom';
import { useApi, Card, Stat, StatusBadge, fmt, pct, Empty } from '../ui.jsx';

// Public, read-only campaign results for an agency's client.
export function Portal() {
  const { token } = useParams();
  const { data, error } = useApi(`/portal/${token}`);
  if (error) return <div className="page"><Empty title="Portal not found">Ask your agency for an up-to-date link.</Empty></div>;
  if (!data) return <div className="empty">Loading…</div>;
  const sum = k => data.campaigns.reduce((s, c) => s + c[k], 0);
  const sent = sum('sent');
  const rate = k => (sent ? pct((sum(k) / sent) * 100) : '-');
  return (
    <div style={{ minHeight: '100vh' }}>
      <header className="topbar" style={{ borderTop: `4px solid ${data.brand.color}` }}>
        {data.brand.logo && <img src={data.brand.logo} alt="" style={{ height: 28 }} />}
        <h2>{data.brand.name}</h2><div className="spacer" /><span className="text-2">Results for {data.client.name}</span>
      </header>
      <div className="page" style={{ margin: '0 auto' }}>
        <div className="grid g4" style={{ marginBottom: 16 }}>
          <Stat label="Emails sent" value={fmt(sent)} />
          <Stat label="Open rate" value={rate('open')} />
          <Stat label="Reply rate" value={rate('reply')} />
          <Stat label="Bounce rate" value={rate('bounce')} />
        </div>
        <Card title="Campaigns" pad={false}>
          {!data.campaigns.length ? <Empty title="No campaigns yet" /> : (
            <div className="table-wrap"><table><thead><tr><th>Campaign</th><th>Status</th><th className="right">Sent</th><th className="right">Opens</th><th className="right">Clicks</th><th className="right">Replies</th><th className="right">Bounces</th></tr></thead><tbody>
              {data.campaigns.map(c => <tr key={c.id}><td>{c.name}</td><td><StatusBadge status={c.status} /></td><td className="right num">{fmt(c.sent)}</td><td className="right num">{fmt(c.open)}</td><td className="right num">{fmt(c.click)}</td><td className="right num">{fmt(c.reply)}</td><td className="right num">{fmt(c.bounce)}</td></tr>)}
            </tbody></table></div>
          )}
        </Card>
      </div>
    </div>
  );
}

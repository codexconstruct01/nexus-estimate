import { useEffect, useState } from 'react';
import { api, money, TRADES, type Invitation, type Leveling, type Sub } from '../../api';
import { useAsync } from '../../useAsync';

const STATUS_FLOW = ['draft', 'sent', 'opened', 'responded', 'leveled', 'awarded', 'declined'];
const STATUS_BADGE: Record<string, string> = { responded: 'accent', leveled: 'accent', awarded: 'ok', declined: 'danger', opened: 'warn' };

export default function BidsTab({ pid }: { pid: number }) {
  const trades = useAsync(() => api<string[]>(`/projects/${pid}/bid-trades`), [pid]);
  const invites = useAsync(() => api<Invitation[]>(`/projects/${pid}/invitations`), [pid]);
  const [trade, setTrade] = useState('');
  const [inviting, setInviting] = useState(false);
  const [bidFor, setBidFor] = useState<Invitation | null>(null);

  useEffect(() => { if (!trade && trades.data?.length) setTrade(trades.data[0]); }, [trades.data, trade]);
  const level = useAsync(() => (trade ? api<Leveling>(`/projects/${pid}/leveling?trade=${encodeURIComponent(trade)}`) : Promise.resolve(null)), [pid, trade]);

  const refresh = () => { void trades.reload(); void invites.reload(); void level.reload(); };
  const tradeInvites = (invites.data ?? []).filter((i) => i.trade === trade);

  return (
    <>
      <div className="row" style={{ marginBottom: 12 }}>
        <span className="muted">Trade</span>
        {(trades.data ?? []).map((t) => <button key={t} className={`btn sm${t === trade ? ' on' : ''}`} onClick={() => setTrade(t)}>{t}</button>)}
        <span className="spacer" />
        <button className="btn primary" onClick={() => setInviting(true)}>+ Invite subs</button>
      </div>

      {inviting && <InvitePanel pid={pid} defaultTrade={trade || 'Electrical'} onClose={() => setInviting(false)} onDone={(t) => { setInviting(false); setTrade(t); refresh(); }} />}

      {!trade && !inviting && <div className="card empty">Invite subcontractors for a trade to start collecting and leveling bids.</div>}

      {trade && (
        <div className="grid" style={{ gridTemplateColumns: 'minmax(0, 1fr)', gap: 16 }}>
          <div className="card">
            <div className="pane-head"><h3>{trade} — invited subs</h3><span className="muted small">{tradeInvites.filter((i) => ['responded', 'leveled', 'awarded'].includes(i.status)).length}/{tradeInvites.length} responded</span></div>
            <div className="table-wrap">
              <table className="tbl">
                <thead><tr><th>Company</th><th>Status</th><th className="num">Follow-ups</th><th>Last update</th><th /></tr></thead>
                <tbody>
                  {tradeInvites.map((i) => (
                    <tr key={i.id}>
                      <td><b>{i.company}</b><div className="small muted">{i.email}</div></td>
                      <td>
                        <select value={i.status} onChange={async (e) => { await api(`/invitations/${i.id}`, { method: 'PATCH', json: { status: e.target.value } }); void invites.reload(); }}>
                          {STATUS_FLOW.map((s) => <option key={s}>{s}</option>)}
                        </select>{' '}
                        <span className={`badge ${STATUS_BADGE[i.status] ?? ''}`}>{i.status}</span>
                      </td>
                      <td className="num">{i.followups}</td>
                      <td className="small muted">{i.updated_at}</td>
                      <td className="num row" style={{ justifyContent: 'flex-end' }}>
                        {i.email && <a className="btn sm" href={`mailto:${i.email}?subject=${encodeURIComponent(`Invitation to bid — ${trade}`)}`}
                          onClick={() => void api(`/invitations/${i.id}`, { method: 'PATCH', json: i.status === 'draft' ? { status: 'sent' } : { followup: true } }).then(() => invites.reload())}>
                          {i.status === 'draft' ? 'Send ITB' : 'Follow up'}</a>}
                        <button className="btn sm" onClick={() => setBidFor(i)}>Enter bid</button>
                        <button className="btn sm danger" onClick={async () => { await api(`/invitations/${i.id}`, { method: 'DELETE' }); refresh(); }}>Remove</button>
                      </td>
                    </tr>
                  ))}
                  {tradeInvites.length === 0 && <tr><td colSpan={5} className="empty">No subs invited for {trade}.</td></tr>}
                </tbody>
              </table>
            </div>
          </div>

          {bidFor && <BidEntry pid={pid} invite={bidFor} scopes={level.data?.rows.map((r) => r.scope) ?? []} onClose={() => setBidFor(null)} onSaved={() => { setBidFor(null); refresh(); }} />}

          <LevelingMatrix data={level.data} onAward={async (bidId) => { level.setData(await api<Leveling>(`/bids/${bidId}/award`, { method: 'POST' })); void invites.reload(); }}
            onDelete={async (bidId) => { await api(`/bids/${bidId}`, { method: 'DELETE' }); refresh(); }} />
        </div>
      )}
    </>
  );
}

function InvitePanel({ pid, defaultTrade, onClose, onDone }: { pid: number; defaultTrade: string; onClose: () => void; onDone: (trade: string) => void }) {
  const [trade, setTrade] = useState(defaultTrade);
  const subs = useAsync(() => api<Sub[]>(`/subs?trade=${encodeURIComponent(trade)}`), [trade]);
  const [picked, setPicked] = useState<Set<number>>(new Set());
  return (
    <div className="card card-pad" style={{ marginBottom: 16 }}>
      <div className="row" style={{ marginBottom: 10 }}>
        <h3>Invite subcontractors</h3>
        <select value={trade} onChange={(e) => { setTrade(e.target.value); setPicked(new Set()); }}>{TRADES.map((t) => <option key={t}>{t}</option>)}</select>
        <span className="spacer" /><button className="btn sm" onClick={onClose}>Cancel</button>
      </div>
      {subs.data?.length === 0 && <div className="muted small">No {trade} subs in your directory yet — add them on the Subcontractors page.</div>}
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(260px, 1fr))', gap: 8 }}>
        {subs.data?.map((s) => (
          <label key={s.id} className="card" style={{ padding: 10, display: 'flex', gap: 8, cursor: 'pointer', borderColor: picked.has(s.id) ? 'var(--accent)' : undefined }}>
            <input type="checkbox" checked={picked.has(s.id)} onChange={() => setPicked((p) => { const n = new Set(p); if (n.has(s.id)) n.delete(s.id); else n.add(s.id); return n; })} />
            <div><b>{s.company}</b><div className="small muted">{'★'.repeat(s.rating)}{'☆'.repeat(5 - s.rating)} · {s.city} {s.state} · {s.bid_count} bids, {s.award_count} awards</div></div>
          </label>
        ))}
      </div>
      <div className="row" style={{ marginTop: 12 }}>
        <button className="btn primary" disabled={!picked.size} onClick={async () => {
          await api(`/projects/${pid}/invitations`, { method: 'POST', json: { trade, sub_ids: [...picked] } }); onDone(trade);
        }}>Invite {picked.size || ''} sub{picked.size === 1 ? '' : 's'}</button>
      </div>
    </div>
  );
}

function BidEntry({ pid, invite, scopes, onClose, onSaved }: { pid: number; invite: Invitation; scopes: string[]; onClose: () => void; onSaved: () => void }) {
  const [items, setItems] = useState<{ scope: string; amount: string; excluded: boolean }[]>(
    (scopes.length ? scopes : ['Base scope']).map((s) => ({ scope: s, amount: '', excluded: false })));
  const [exclusions, setExclusions] = useState('');
  const total = items.reduce((t, i) => t + (i.excluded ? 0 : Number(i.amount) || 0), 0);
  return (
    <div className="card card-pad">
      <div className="row" style={{ marginBottom: 10 }}><h3>Bid from {invite.company}</h3><span className="spacer" /><button className="btn sm" onClick={onClose}>Cancel</button></div>
      <table className="tbl">
        <thead><tr><th>Scope item</th><th className="num">Amount</th><th>Excluded</th><th /></tr></thead>
        <tbody>
          {items.map((it, idx) => (
            <tr key={idx}>
              <td><input className="cell" value={it.scope} onChange={(e) => setItems(items.map((x, j) => (j === idx ? { ...x, scope: e.target.value } : x)))} /></td>
              <td className="num"><input className="cell num" type="number" disabled={it.excluded} value={it.amount} onChange={(e) => setItems(items.map((x, j) => (j === idx ? { ...x, amount: e.target.value } : x)))} /></td>
              <td><input type="checkbox" checked={it.excluded} onChange={(e) => setItems(items.map((x, j) => (j === idx ? { ...x, excluded: e.target.checked } : x)))} /></td>
              <td><button className="btn icon sm" onClick={() => setItems(items.filter((_, j) => j !== idx))}>×</button></td>
            </tr>
          ))}
        </tbody>
      </table>
      <div className="row" style={{ marginTop: 8 }}>
        <button className="btn sm" onClick={() => setItems([...items, { scope: '', amount: '', excluded: false }])}>+ Scope item</button>
        <input placeholder="Exclusions / qualifications" value={exclusions} onChange={(e) => setExclusions(e.target.value)} style={{ flex: 1 }} />
        <b>{money(total)}</b>
        <button className="btn primary" disabled={!items.some((i) => i.scope.trim())} onClick={async () => {
          await api(`/projects/${pid}/bids`, { method: 'POST', json: {
            sub_id: invite.sub_id, trade: invite.trade, exclusions,
            items: items.filter((i) => i.scope.trim()).map((i) => ({ scope: i.scope.trim(), amount: i.excluded ? null : Number(i.amount) || 0 })),
          } });
          onSaved();
        }}>Save bid</button>
      </div>
    </div>
  );
}

function LevelingMatrix({ data, onAward, onDelete }: { data: Leveling | null; onAward: (id: number) => Promise<void>; onDelete: (id: number) => Promise<void> }) {
  if (!data) return null;
  if (!data.columns.length) return <div className="card empty">No bids received yet for {data.trade}.</div>;
  const lowAdj = Math.min(...data.columns.map((c) => c.adjusted));
  return (
    <div className="card">
      <div className="pane-head"><h3>{data.trade} — bid leveling</h3><span className="muted small">Gaps are plugged with the average of the other bidders to compare apples to apples.</span></div>
      <div className="table-wrap">
        <table className="tbl">
          <thead><tr><th>Scope item</th>{data.columns.map((c) => <th key={c.bid_id} className="num">{c.company}{c.awarded && ' ✓'}</th>)}<th className="num">Plug (avg)</th></tr></thead>
          <tbody>
            {data.rows.map((r) => {
              const priced = r.cells.filter((x): x is number => x !== null);
              const low = priced.length > 1 ? Math.min(...priced) : null;
              return (
                <tr key={r.scope}><td>{r.scope}</td>
                  {r.cells.map((c, i) => <td key={i} className={`num ${c === null ? 'gap-cell' : c === low ? 'low-cell' : ''}`}>{c === null ? 'Not included' : money(c)}</td>)}
                  <td className="num muted">{money(r.plug)}</td></tr>
              );
            })}
            <tr className="group"><td>Bid as submitted</td>{data.columns.map((c) => <td key={c.bid_id} className="num">{money(c.base)}</td>)}<td /></tr>
            <tr className="group"><td>Leveled total (with plugs)</td>{data.columns.map((c) => <td key={c.bid_id} className={`num ${c.adjusted === lowAdj ? 'low-cell' : ''}`}>{money(c.adjusted)}</td>)}<td /></tr>
            <tr><td className="muted">Exclusions</td>{data.columns.map((c) => <td key={c.bid_id} className="small muted">{c.exclusions || '—'}</td>)}<td /></tr>
            <tr><td className="muted">Scope gaps</td>{data.columns.map((c) => <td key={c.bid_id}>{c.gaps.length ? <span className="badge danger">{c.gaps.length} gap{c.gaps.length > 1 ? 's' : ''}</span> : <span className="badge ok">complete</span>}</td>)}<td /></tr>
            <tr><td />{data.columns.map((c) => (
              <td key={c.bid_id} className="num">
                <div className="row" style={{ justifyContent: 'flex-end' }}>
                  {c.bid_id === data.recommended_bid_id && !c.awarded && <span className="badge accent">Recommended</span>}
                  <button className={`btn sm ${c.awarded ? 'on' : 'primary'}`} onClick={() => void onAward(c.bid_id)}>{c.awarded ? 'Awarded' : 'Award'}</button>
                  <button className="btn icon sm" title="Delete bid" onClick={() => void onDelete(c.bid_id)}>×</button>
                </div>
              </td>))}<td /></tr>
          </tbody>
        </table>
      </div>
      <div className="small muted" style={{ padding: '8px 12px' }}>Awarding a bid adds its leveled number to the estimate as a subcontract line.</div>
    </div>
  );
}

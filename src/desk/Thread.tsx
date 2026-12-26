import { useState } from 'react';
import { useAsync } from '../useAsync';
import { CATEGORY, desk, patch, post, vendorState, when, type InboxRow, type Thread as ThreadData } from './desk';
import { useAction } from './ui';

const ANSWERS: [label: string, text: string, attach: boolean][] = [
  ['Send the material list', 'Thanks for the reply. Our material list is attached as a spreadsheet with a column for your unit prices.', true],
  ['Approve an equal', 'Thanks. Please quote the equal you suggest as an alternate, with its data sheet, and list the specified product too if you can.', false],
  ['Thank them for the quote', "Thank you, we have your quote. I'll come back to you after our bid date.", false],
];

/** One supplier's whole conversation on one package, with a reply box. */
export function Thread({ vendorId, onChanged }: { vendorId: number; onChanged: () => void }) {
  const t = useAsync(async () => {
    const d = await desk<ThreadData>(`/vendors/${vendorId}/thread`);
    if (d.vendor.unread) { await post(`/vendors/${vendorId}/read`); onChanged(); }
    return d;
  }, [vendorId]);
  const [text, setText] = useState('');
  const [attach, setAttach] = useState(false);
  const [logging, setLogging] = useState(false);
  const act = useAction();
  if (t.error) return <div className="error">{t.error}</div>;
  if (!t.data) return <div className="empty">Loading…</div>;
  const { vendor: v, messages } = t.data;
  const [label, badge] = vendorState(v);
  const test = messages.some((m) => m.test);
  const mailed = messages.some((m) => m.kind === 'email');
  const done = () => { void t.reload(); onChanged(); };

  return (
    <div>
      <div className="row" style={{ marginBottom: 10 }}>
        <div style={{ flex: 1, minWidth: 200 }}><h2>{v.company}</h2><div className="small muted">{[[v.first_name, v.last_name].filter(Boolean).join(' '), v.title, v.email, v.phone].filter(Boolean).join(' · ')}</div>
          <div className="small muted">{v.package}{v.reason && ` · ${v.reason}`}</div></div>
        <span className={`badge ${badge}`}>{label}</span>
        {['queued', 'in_progress'].includes(v.status) && <button className="btn sm" disabled={act.busy} onClick={() => void act.run(async () => { await post(`/vendors/${v.id}/stop`); done(); })}>Stop follow-ups</button>}
        {['stopped', 'error', 'declined', 'replied'].includes(v.status) && <button className="btn sm" disabled={act.busy} onClick={() => void act.run(async () => { await post(`/vendors/${v.id}/resume`); done(); })}>Resume follow-ups</button>}
      </div>
      {act.view}
      {test && <div className="dk-warn">Test run. None of these emails left this computer.</div>}
      {messages.map((m) => (
        <div key={m.id} className={`dk-mail ${m.direction}`}>
          <div className="dk-mail-head">
            <div className="row"><span style={{ flex: 1 }}>{m.direction === 'in' ? `${m.kind === 'note' ? 'Noted by you, from ' : ''}${v.company}` : `You${m.step ? ` · email ${m.step}` : ' · reply'}`}</span><span>{when(m.sent_at)}</span>
              {m.direction === 'in' && <select aria-label="What kind of reply this is" value={m.category ?? 'other'} style={{ padding: '2px 4px', fontSize: 12 }}
                onChange={(e) => void act.run(async () => { await patch(`/messages/${m.id}`, { category: e.target.value }); done(); })}>
                {Object.entries(CATEGORY).map(([k, [l]]) => <option key={k} value={k}>{l}</option>)}</select>}
            </div>
            {m.subject && <b>{m.subject}</b>}
          </div>
          <div className="dk-mail-body">{m.body}</div>
          {m.files.length > 0 && <div className="dk-files">{m.files.map((f) => <a key={f.id} className="btn sm" href={`/api/desk/files/${f.id}`}>{f.name} ({Math.max(1, Math.round(f.size / 1024))} KB)</a>)}</div>}
        </div>
      ))}
      {!messages.length && <div className="card empty">Nothing sent to this supplier yet.</div>}
      {v.status === 'in_progress' && v.next_send_at && <p className="small muted">The next follow-up goes out on {when(v.next_send_at)} or at the next sending hours, unless they reply first.</p>}

      {mailed && v.supplier_status !== 'do not contact' && (
        <div className="card card-pad" style={{ display: 'grid', gap: 8 }}>
          <div className="row">{ANSWERS.map(([l, a, f]) => <button key={l} className="btn sm" onClick={() => { setText(`Hi ${v.first_name || 'there'},\n\n${a}\n\nThanks,`); setAttach(f); }}>{l}</button>)}</div>
          <textarea rows={6} aria-label="Reply" placeholder="Write a reply. Your signature is added." value={text} onChange={(e) => setText(e.target.value)} />
          <div className="row"><label className="row small"><input type="checkbox" checked={attach} onChange={(e) => setAttach(e.target.checked)} />Attach the material list</label><span className="spacer" />
            <button className="btn primary" disabled={act.busy || !text.trim()} onClick={() => void act.run(async () => {
              const r = await post<{ test: boolean }>(`/vendors/${v.id}/reply`, { body: text, attach_list: attach });
              setText(''); setAttach(false); done(); return r.test ? 'Saved on the test thread. Nothing was sent.' : `Sent to ${v.email}.`;
            })}>{test ? 'Reply (test)' : `Send to ${v.email}`}</button></div>
        </div>
      )}
      <div className="row" style={{ marginTop: 10 }}>
        <button className="btn sm" onClick={() => setLogging(!logging)}>{test ? 'Add a practice reply' : 'Log an answer from a call'}</button>
      </div>
      {logging && <LogReply practice={test} onCancel={() => setLogging(false)} onSave={(body) => void act.run(async () => { await post(`/vendors/${v.id}/log`, body); setLogging(false); done(); })} />}
    </div>
  );
}

const PRACTICE = ["Thanks for sending this. We'll have a quote to you by Friday.", 'Attached is our quote Q-1042, priced per the list.', 'Can you send the fixture schedule?', "We're going to pass on this one.", 'I am out of the office until Monday.'];
function LogReply({ practice, onSave, onCancel }: { practice: boolean; onSave: (b: { text: string; category?: string; practice: boolean }) => void; onCancel: () => void }) {
  const [text, setText] = useState('');
  const [category, setCategory] = useState('');
  return (
    <div className="card card-pad" style={{ marginTop: 8, display: 'grid', gap: 8 }}>
      {practice && <div className="row">{PRACTICE.map((p) => <button key={p} className="btn sm" style={{ whiteSpace: 'normal', textAlign: 'left' }} onClick={() => setText(p)}>{p}</button>)}</div>}
      <textarea rows={3} aria-label="What they said" placeholder="What they said" value={text} onChange={(e) => setText(e.target.value)} />
      <div className="row"><select aria-label="Kind of answer" value={category} onChange={(e) => setCategory(e.target.value)}><option value="">Sort it automatically</option>{Object.entries(CATEGORY).map(([k, [l]]) => <option key={k} value={k}>{l}</option>)}</select>
        <span className="spacer" /><button className="btn" onClick={onCancel}>Cancel</button><button className="btn primary" disabled={!text.trim()} onClick={() => onSave({ text, category: category || undefined, practice })}>Save</button></div>
    </div>
  );
}

/** Every reply, newest first. Used for one project and, without a project, for all of them. */
export function Replies({ pid }: { pid?: number }) {
  const box = useAsync(() => desk<{ threads: InboxRow[] }>(`/inbox${pid ? `?project_id=${pid}` : ''}`), [pid]);
  const [filter, setFilter] = useState('');
  const [picked, setPicked] = useState<number | null>(null);
  const threads = box.data?.threads ?? [];
  const shown = threads.filter((t) => !filter || t.category === filter);
  const current = shown.find((t) => t.id === picked) ?? shown[0];
  if (box.error) return <div className="error">{box.error}</div>;
  if (!box.data) return <div className="empty">Loading…</div>;
  if (!threads.length) return <div className="card empty">No replies yet. They appear here when suppliers answer, already sorted into quotes, questions and no-bids.</div>;
  return (
    <>
      <div className="dk-seg">
        <button className={`btn sm${filter ? '' : ' on'}`} onClick={() => setFilter('')}>All <span>{threads.length}</span></button>
        {Object.entries(CATEGORY).map(([k, [l]]) => { const n = threads.filter((t) => t.category === k).length; return n > 0 && <button key={k} className={`btn sm${filter === k ? ' on' : ''}`} onClick={() => setFilter(k)}>{l} <span>{n}</span></button>; })}
      </div>
      <div className="dk-inbox">
        <div className="card dk-list">
          {shown.map((t) => (
            <button key={t.id} aria-current={t.id === current?.id || undefined} onClick={() => setPicked(t.id)}>
              <div className="row" style={{ flexWrap: 'nowrap' }}>{t.unread > 0 && <span className="dk-unread" role="img" aria-label="Unread" />}<b style={{ flex: 1, minWidth: 0 }}>{t.company}</b><span className="small muted" style={{ flex: 'none' }}>{when(t.replied_at)}</span></div>
              <span className="small muted">{t.package}{!pid && ` · ${t.project}`}</span>
              <p>{t.snippet}</p>
              <div className="row">{t.category && <span className={`badge ${CATEGORY[t.category]?.[1] ?? ''}`}>{CATEGORY[t.category]?.[0]}</span>}{t.test > 0 && <span className="badge">Test</span>}</div>
            </button>
          ))}
        </div>
        {current && <Thread key={current.id} vendorId={current.id} onChanged={() => void box.reload()} />}
      </div>
    </>
  );
}

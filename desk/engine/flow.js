// The workflow canvas: a quote campaign drawn as steps and branches instead of a straight list of emails.
// The stop rules, sending hours and mailbox limits still apply; the canvas only decides what comes next for a supplier.
import { one, run, insert, json, bad } from '../db.js';
import { announce } from '../lib/chat.js';

export const PORTS = { start: ['next'], email: ['next'], wait: ['next'], cond: ['yes', 'no'], split: ['a', 'b'], task: ['next'], chat: ['next'], end: [] };
export const CHECKS = ['opened', 'clicked', 'replied', 'out_of_office', 'quotes_n', 'bid_near', 'quoted_before'];
const MAX_NODES = 60;

/** The straight campaign as a drawing, so the canvas starts with what is already set up. */
export function flowFromSteps(steps) {
  const nodes = [{ id: 'start', type: 'start', x: 240, y: 0, d: {} }]; const edges = []; let last = 'start'; let y = 0;
  const add = (id, type, d) => { y += 120; nodes.push({ id, type, x: 240, y, d }); edges.push({ from: last, port: 'next', to: id }); last = id; };
  steps.forEach((s, i) => { if (i) add(`wait${i}`, 'wait', { days: s.delay_days }); add(`email${i + 1}`, 'email', { step: i }); });
  add('end', 'end', {});
  return { nodes, edges };
}

/** Keeps known fields only and says in plain words what is wrong. Throws when the drawing cannot run. */
export function cleanFlow(g, stepCount) {
  const nodes = (g?.nodes || []).map((n) => {
    if (!Object.hasOwn(PORTS, n.type)) throw bad('Unknown kind of step');
    const d = n.d || {}; const int = (v, lo, hi, def) => Math.min(hi, Math.max(lo, Math.round(Number(v)) || def));
    const keep = { start: {}, end: {}, email: { step: Number(d.step) }, wait: { days: int(d.days, 1, 60, 2) }, split: { pct: int(d.pct, 1, 99, 50) }, task: { title: String(d.title || '').trim().slice(0, 200) }, chat: { text: String(d.text || '').trim().slice(0, 500) },
      cond: { check: CHECKS.includes(d.check) ? d.check : 'opened', n: int(d.n, 1, 60, 3) } }[n.type];
    return { id: String(n.id).slice(0, 40), type: n.type, x: Math.round(Number(n.x) || 0), y: Math.round(Number(n.y) || 0), d: keep };
  });
  if (nodes.length > MAX_NODES) throw bad(`Keep the workflow under ${MAX_NODES} steps`);
  const by = new Map(nodes.map((n) => [n.id, n]));
  if (by.size !== nodes.length) throw bad('Two steps have the same id');
  const starts = nodes.filter((n) => n.type === 'start');
  if (starts.length !== 1) throw bad('The workflow needs one start');
  const edges = [];
  for (const e of g.edges || []) {
    if (!by.has(e.from) || !by.has(e.to)) continue;
    if (!PORTS[by.get(e.from).type].includes(e.port)) throw bad('A line starts at a step that has no such exit');
    if (by.get(e.to).type === 'start') throw bad('Nothing can lead back to the start');
    if (edges.some((x) => x.from === e.from && x.port === e.port)) throw bad('Each exit can lead to one step only');
    edges.push({ from: e.from, port: e.port, to: e.to });
  }
  const used = new Set();
  for (const n of nodes) {
    if (n.type === 'email') {
      if (!Number.isInteger(n.d.step) || n.d.step < 0 || n.d.step >= stepCount) throw bad('An email step points to an email that does not exist. Choose one');
      if (used.has(n.d.step)) throw bad(`Email ${n.d.step + 1} is on the canvas twice. Each email can be used once`);
      used.add(n.d.step);
    }
    if (n.type === 'task' && !n.d.title) throw bad('A to-do step has no text');
    if (n.type === 'chat' && !n.d.text) throw bad('A team chat step has no text');
  }
  // Every path: no loops, and at least one wait between two emails, so nobody gets two at once.
  const next = (id, port) => edges.find((e) => e.from === id && e.port === port)?.to;
  let emails = 0; const done = new Set();
  const walk = (id, path, mailed) => {
    if (!id) return;
    if (path.has(id)) throw bad('The workflow goes round in a circle. Remove the line that leads back');
    const n = by.get(id); const key = `${id}|${mailed}`;
    if (n.type === 'email') { if (mailed) throw bad(`Put a wait before email ${n.d.step + 1}, or a supplier gets two emails at once`); emails++; mailed = true; }
    if (n.type === 'wait') mailed = false;
    if (done.has(key)) return;
    const p = new Set(path).add(id);
    for (const port of PORTS[n.type]) walk(next(id, port), p, mailed);
    done.add(key);
  };
  walk(starts[0].id, new Set(), false);
  if (!emails) throw bad('No email is connected to the start');
  return { nodes, edges };
}

export const nextOf = (g, id, port = 'next') => g.edges.find((e) => e.from === id && e.port === port)?.to ?? null;
export const flowOf = (c) => (c.flow_on ? json(c.flow, null) : null);

function check(d, v, c, project, now) {
  const has = (sql) => !!one(`SELECT 1 x FROM messages WHERE vendor_id = ? AND ${sql}`, v.id);
  switch (d.check) {
    case 'opened': return has("direction = 'out' AND (opened_at IS NOT NULL OR clicked_at IS NOT NULL)");
    case 'clicked': return has("direction = 'out' AND clicked_at IS NOT NULL");
    case 'replied': return has("direction = 'in' AND COALESCE(category, '') != 'out_of_office'");
    case 'out_of_office': return has("direction = 'in' AND category = 'out_of_office'");
    case 'quotes_n': return one('SELECT COUNT(*) n FROM quotes WHERE package_id = ?', v.package_id).n >= d.n;
    case 'bid_near': return !!project.bid_due && (Date.parse(project.bid_due) - now) / 86_400_000 <= d.n;
    case 'quoted_before': return !!one('SELECT 1 x FROM quotes WHERE supplier_id = ?', v.supplier_id);
    default: return false;
  }
}
/** The same supplier always takes the same side, and the sides fill up evenly. */
export const sideOf = (vendorId, pct) => ((Math.imul(vendorId, 2654435761) >>> 0) % 100 < pct ? 'a' : 'b');

/**
 * Moves one supplier on until an email is sent, a wait begins or the path ends. Where it stands is saved after each step, so
 * a crash never repeats one. `send(step index, next node)` sends and saves by itself and returns the same words as sendStep.
 */
export async function advance(c, vendorId, project, now, send, { skipWaits = false } = {}) {
  const g = flowOf(c);
  for (let i = 0; i < MAX_NODES + 1; i++) {
    const v = one('SELECT * FROM vendors WHERE id = ?', vendorId);
    if (!['queued', 'in_progress'].includes(v.status)) return 'stopped';
    const id = v.node ?? nextOf(g, g.nodes.find((n) => n.type === 'start').id);
    const n = g.nodes.find((x) => x.id === id);
    const go = (to, at = null) => run('UPDATE vendors SET node = ?, next_send_at = ? WHERE id = ?', to ?? '', at, v.id);
    if (!n || n.type === 'end') { run("UPDATE vendors SET status = 'completed', next_send_at = NULL, node = '' WHERE id = ?", v.id); return 'completed'; }
    if (n.type === 'email') { const r = await send(n.d.step, nextOf(g, n.id)); if (r !== 'sent') return r; if (!skipWaits) continue; return 'sent'; }
    if (n.type === 'wait') { if (skipWaits) { go(nextOf(g, n.id)); continue; } go(nextOf(g, n.id), new Date(now + n.d.days * 86_400_000).toISOString()); return 'waiting'; }
    if (n.type === 'task' || n.type === 'chat') {
      const s = one('SELECT s.company, p.name package FROM vendors v JOIN suppliers s ON s.id = v.supplier_id JOIN packages p ON p.id = v.package_id WHERE v.id = ?', v.id);
      go(nextOf(g, n.id), v.next_send_at);
      if (n.type === 'task') insert('tasks', { project_id: c.project_id, vendor_id: v.id, kind: `flow:${n.id}`, title: `${s.company}, ${s.package}: ${n.d.title}` });
      else if (!skipWaits) announce(c.project_id, `${s.company}, ${s.package}: ${n.d.text}`);
      continue;
    }
    go(nextOf(g, n.id, n.type === 'split' ? sideOf(v.id, n.d.pct) : check(n.d, v, c, project, now) ? 'yes' : 'no'), v.next_send_at);
  }
  return 'waiting';
}
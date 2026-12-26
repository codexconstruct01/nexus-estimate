// Electronic signatures, part of Nexus. From NexusERP Sign (SIOS Team/nexuserp/server/src/apps/sign.ts): signers in order, a log
// in which every entry holds the check code of the one before, and a signed PDF with a certificate page. Kept in desk.db.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { PDFDocument, StandardFonts, rgb } from 'pdf-lib';
import { one, all, run, insert, json, nowIso, bad, tx, FILES_DIR } from '../db.js';
import { safe } from './pdf.js';

export const sha256 = (d) => crypto.createHash('sha256').update(d).digest('hex');
const fileBytes = (id) => fs.readFileSync(path.join(FILES_DIR, one('SELECT stored_name s FROM files WHERE id = ?', id).s));
const signers = (id) => all('SELECT * FROM sign_signers WHERE request_id = ? ORDER BY ord', id);
const hashOf = (prev, e) => sha256(prev + JSON.stringify([e.event, e.actor, e.ip, e.agent, e.at, e.detail]));
function log(requestId, event, actor, { ip = '', agent = '' } = {}, detail = '') {
  const r = one('SELECT doc_hash FROM sign_requests WHERE id = ?', requestId); const prev = one('SELECT hash FROM sign_log WHERE request_id = ? ORDER BY id DESC LIMIT 1', requestId)?.hash ?? r.doc_hash; const e = { event, actor, ip, agent: agent.slice(0, 200), at: nowIso(), detail };
  insert('sign_log', { request_id: requestId, ...e, prev, hash: hashOf(prev, e) });
}
/** True only when no log entry, the original and the signed file were changed since. */
export function verify(id) {
  const r = one('SELECT * FROM sign_requests WHERE id = ?', id); let prev = r.doc_hash; if (sha256(fileBytes(r.file_id)) !== prev) return false;
  for (const e of all('SELECT * FROM sign_log WHERE request_id = ? ORDER BY id', id)) { if (e.prev !== prev || hashOf(prev, e) !== e.hash) return false; prev = e.hash; } return !r.signed_file_id || sha256(fileBytes(r.signed_file_id)) === r.signed_hash;
}

/** `people`: [{ role, name, email, us }] in the order they sign. `fields`: where each role signs (lib/pdf.js signatures). */
export function createRequest({ subject, file_id, fields, people, by }) {
  return tx(() => {
    const id = insert('sign_requests', { subject, file_id, fields: JSON.stringify(fields), doc_hash: sha256(fileBytes(file_id)), created_at: nowIso() });
    people.forEach((p, i) => insert('sign_signers', { request_id: id, ord: i, role: p.role, name: p.name, email: p.email, us: !!p.us, token: crypto.randomBytes(24).toString('base64url'), state: i ? 'waiting' : 'sent' }));
    log(id, 'created', by || 'Nexus', {}, people.map((p) => `${p.name} <${p.email}>`).join(', ')); return id;
  });
}
export const requestOf = (id) => ({ ...one('SELECT * FROM sign_requests WHERE id = ?', id), signers: signers(id) });
export function byToken(t) { const s = /^[\w-]{20,60}$/.test(t) ? one('SELECT * FROM sign_signers WHERE token = ?', t) : null; if (!s) return null; const r = requestOf(s.request_id); return { r, me: r.signers.find((x) => x.id === s.id) }; }
export function opened(x, meta) { if (!one("SELECT 1 x FROM sign_log WHERE request_id = ? AND event = 'opened' AND actor = ?", x.r.id, `${x.me.name} <${x.me.email}>`)) log(x.r.id, 'opened', `${x.me.name} <${x.me.email}>`, meta); }

const PNG = /^data:image\/png;base64,([A-Za-z0-9+/=]+)$/;
/** Takes one signature. The last one finishes the document. Returns true when everybody has signed. */
export async function sign(x, { name, title, signature, date }, meta) {
  if (x.r.state !== 'sent') throw bad('This document can no longer be signed'); if (x.me.state === 'signed') throw bad('You have already signed'); if (x.me.state !== 'sent') throw bad('It is not your turn yet');
  const img = PNG.exec(signature || ''); if (!img) throw bad('Draw or type your signature first'); try { await (await PDFDocument.create()).embedPng(Buffer.from(img[1], 'base64')); } catch { throw bad('The signature could not be read. Draw it again'); }
  const values = JSON.stringify({ name, text: title, date, signature }); const at = nowIso();
  tx(() => {
    // Two clicks at once: only one of them counts.
    if (!run("UPDATE sign_signers SET state = 'signed', values_json = ?, signed_at = ?, ip = ? WHERE id = ? AND state = 'sent'", values, at, meta.ip || '', x.me.id).changes) throw bad('You have already signed');
    log(x.r.id, 'signed', `${x.me.name} <${x.me.email}>`, meta, `signed as ${name}, ${title}; ${sha256(values)}`); run("UPDATE sign_signers SET state = 'sent' WHERE request_id = ? AND ord = ?", x.r.id, x.me.ord + 1);
  });
  return finish(x.r.id);
}
export function refuse(x, reason, meta) { if (x.r.state !== 'sent' || x.me.state === 'signed') throw bad('This document can no longer be declined'); tx(() => { run("UPDATE sign_signers SET state = 'refused', reason = ? WHERE id = ?", reason || 'No reason given', x.me.id); run("UPDATE sign_requests SET state = 'refused' WHERE id = ?", x.r.id); log(x.r.id, 'declined', `${x.me.name} <${x.me.email}>`, meta, reason); }); }
export function cancel(id, by) { if (run("UPDATE sign_requests SET state = 'withdrawn' WHERE id = ? AND state = 'sent'", id).changes) log(id, 'withdrawn', by || 'Nexus'); }

const busy = new Set();
/** Writes the signed PDF once every signature is there. Safe to call again after an interruption. */
export async function finish(id) {
  const r = requestOf(id); if (r.state === 'signed') return true; if (r.state !== 'sent' || r.signers.some((s) => s.state !== 'signed') || busy.has(id)) return false; busy.add(id);
  try {
    const pdf = await PDFDocument.load(fileBytes(r.file_id)); const font = await pdf.embedFont(StandardFonts.Helvetica); const bold = await pdf.embedFont(StandardFonts.HelveticaBold); const pages = pdf.getPages(); const fields = json(r.fields, []);
    for (const s of r.signers) {
      const v = json(s.values_json, {}); for (const f of fields.filter((z) => z.role === s.role)) {
        const p = pages[f.page - 1]; if (!p) continue; const { width: W, height: H } = p.getSize(); const x = f.pos_x * W; const w = f.width * W; const hh = f.height * H; const y = H - f.pos_y * H - hh;
        if (f.type === 'signature') { const i = await pdf.embedPng(Buffer.from(PNG.exec(v.signature)[1], 'base64')); const k = Math.min(w / i.width, hh / i.height); p.drawImage(i, { x, y: y + (hh - i.height * k) / 2, width: i.width * k, height: i.height * k }); continue; }
        const t = safe(f.type === 'date' ? new Date(`${v.date}T00:00:00Z`).toLocaleDateString('en-US', { timeZone: 'UTC', year: 'numeric', month: 'long', day: 'numeric' }) : v[f.type]); let size = Math.min(12, hh * 0.7); while (size > 5 && font.widthOfTextAtSize(t, size) > w) size -= 0.5; p.drawText(t, { x: x + 2, y: y + hh * 0.25, size, font, color: rgb(0.05, 0.1, 0.35) });
      }
    }
    let c = pdf.addPage([612, 792]); let y = 730; const line = (t, size = 9, f = font, x = 50) => { for (let rest = safe(t); rest;) { let n = rest.length; while (n > 1 && f.widthOfTextAtSize(rest.slice(0, n), size) > 562 - x) n--; if (y < 50) { c = pdf.addPage([612, 792]); y = 740; } c.drawText(rest.slice(0, n), { x, y, size, font: f, color: rgb(0.12, 0.14, 0.2) }); y -= size + 5; rest = rest.slice(n); } };
    c.drawRectangle({ x: 0, y: 756, width: 612, height: 36, color: rgb(0.05, 0.35, 0.31) }); c.drawText('Certificate of completion', { x: 50, y: 768, size: 15, font: bold, color: rgb(1, 1, 1) });
    line(r.subject, 12, bold); line(`Check code of the original document (SHA-256): ${r.doc_hash}`, 8); y -= 8; line('Signed by', 11, bold); for (const s of r.signers) { const v = json(s.values_json, {}); line(`${v.name}, ${v.text}, for ${s.role}`, 10, bold); line(`${s.email}. Signed ${new Date(s.signed_at).toUTCString()}. Internet address ${s.ip || 'not known'}`, 9, font, 62); }
    y -= 8; line('What happened', 11, bold); for (const l of all('SELECT * FROM sign_log WHERE request_id = ? ORDER BY id', id)) { line(`${l.at}  ${l.event}  ${l.actor}${l.ip ? `  (${l.ip})` : ''}`); line(l.hash, 7, font, 62); } y -= 6; line('Each code is worked out from the entry and the code before it, so a later change to any entry shows.', 8);
    const bytes = Buffer.from(await pdf.save()); const stored = crypto.randomUUID(); fs.writeFileSync(path.join(FILES_DIR, stored), bytes);
    const src = one('SELECT project_id, name FROM files WHERE id = ?', r.file_id);
    tx(() => { const f = insert('files', { project_id: src.project_id, name: src.name.replace(/\.pdf$/i, '') + ' signed.pdf', stored_name: stored, size: bytes.length }); run("UPDATE sign_requests SET state = 'signed', signed_file_id = ?, signed_hash = ?, completed_at = ? WHERE id = ?", f, sha256(bytes), nowIso(), id); log(id, 'completed', 'Nexus', {}, sha256(bytes)); }); return true;
  } finally { busy.delete(id); }
}
export const documentOf = (r, signed) => fileBytes(signed ? r.signed_file_id : r.file_id);

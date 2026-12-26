// Purchase orders, subcontracts, pay applications and reports as PDF files (pdf-lib). Plain business paper, letter size.
import { PDFDocument, StandardFonts, rgb } from 'pdf-lib';
import { getSetting } from '../db.js';

const W = 612; const H = 792; const M = 54;
// The built-in PDF fonts know Western characters only; anything else becomes a close match or "?", never an error.
export const safe = (t) => String(t ?? '').replace(/[\u2013\u2014\u2212]/g, '-').replace(/[\u2018\u2019\u2032]/g, "'").replace(/[\u201c\u201d\u2033]/g, '"').replace(/\u2026/g, '...').replace(/\u2022/g, '-').replace(/\u00d7/g, 'x').replace(/\t/g, '  ').replace(/[^\n\x20-\x7e\u00a0-\u00ff]/g, '?');
export const usd = (n) => { const v = Math.round((Number(n) || 0) * 100) / 100; return `${v < 0 ? '-' : ''}$${Math.abs(v).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`; };
export const longDate = (d) => (/^\d{4}-\d\d-\d\d$/.test(d || '') ? new Date(`${d}T12:00:00Z`).toLocaleDateString('en-US', { timeZone: 'UTC', year: 'numeric', month: 'long', day: 'numeric' }) : '');

/** `base` is an existing PDF to add a signature page to; it gets no letterhead and its own pages stay untouched. */
export async function newDoc({ title, number, project, to, contact, date, base }) {
  const pdf = base ? await PDFDocument.load(base) : await PDFDocument.create();
  const font = await pdf.embedFont(StandardFonts.Helvetica); const bold = await pdf.embedFont(StandardFonts.HelveticaBold);
  const co = getSetting('company', {});
  let page = base ? null : pdf.addPage([W, H]); let y = H - M; const ink = rgb(0.07, 0.07, 0.09); const grey = rgb(0.42, 0.45, 0.5);
  const wrap = (text, f, size, width) => safe(text).split('\n').flatMap((para) => {
    const out = []; let line = '';
    for (let word of para.split(' ')) {
      while (f.widthOfTextAtSize(word, size) > width) { let n = word.length; while (n > 1 && f.widthOfTextAtSize(word.slice(0, n), size) > width) n--; if (line) { out.push(line); line = ''; } out.push(word.slice(0, n)); word = word.slice(n); }
      const next = line ? `${line} ${word}` : word;
      if (f.widthOfTextAtSize(next, size) > width) { out.push(line); line = word; } else line = next;
    }
    return [...out, line];
  });
  const room = (h) => { if (y - h < M + 16) { page = pdf.addPage([W, H]); y = H - M; return true; } return false; };
  const put = (t, x, size, f = font, color = ink, right = false) => page.drawText(safe(t), { x: right ? x - f.widthOfTextAtSize(safe(t), size) : x, y, size, font: f, color });
  const d = {
    pdf,
    gap(n = 10) { y -= n; return d; },
    text(t, { size = 10, b = false, muted = false } = {}) { for (const l of wrap(t, b ? bold : font, size, W - 2 * M)) { room(size + 4); y -= size; put(l, M, size, b ? bold : font, muted ? grey : ink); y -= 4; } return d; },
    heading(t) { room(60); y -= 8; return d.text(t, { size: 12, b: true }); },
    /** cols: [label, width share, 'num' or '']. */
    table(cols, rows, totals = []) {
      const total = cols.reduce((t, c) => t + c[1], 0); const widths = cols.map((c) => (c[1] / total) * (W - 2 * M)); const size = cols.length > 6 ? 7.5 : 9;
      const xs = widths.map((_, i) => M + widths.slice(0, i).reduce((a, b) => a + b, 0));
      const row = (cells, f, line = 0.5) => {
        const lines = cells.map((c, i) => wrap(c, f, size, widths[i] - 8)); const h = Math.max(...lines.map((l) => l.length)) * (size + 3) + 7;
        if (room(h) && f !== bold && cols.some((c) => c[0])) row(cols.map((c) => c[0]), bold, 1);
        const top = y;
        lines.forEach((ls, i) => { y = top - size - 2; for (const l of ls) { put(l, cols[i][2] === 'num' ? xs[i] + widths[i] - 4 : xs[i] + 4, size, f, ink, cols[i][2] === 'num'); y -= size + 3; } });
        y = top - h; page.drawLine({ start: { x: M, y }, end: { x: W - M, y }, thickness: line, color: line > 0.5 ? ink : rgb(0.82, 0.84, 0.87) });
      };
      if (cols.some((c) => c[0])) row(cols.map((c) => c[0]), bold, 1);
      for (const r of rows) row(r, font); for (const r of totals) row(r, bold, 0.5); y -= 8; return d;
    },
    pairs(rows) { return d.table([['', 3, ''], ['', 1.3, 'num']], rows); },
    /** Signature lines at the same place on their own last page, so the e-sign fields always fit. Returns where they are. */
    signatures(parties) {
      page = pdf.addPage([W, H]); y = H - M; d.text('Signatures', { size: 14, b: true }); d.gap(4); d.text(`${title} ${number}, ${project}`, { muted: true });
      const n = pdf.getPageCount(); const fields = [];
      parties.forEach((p, i) => {
        const top = H - 190 - i * 210; y = top + 62; put(p.label, M, 11, bold); y -= 15; put(p.name || '', M, 10, font, grey);
        const at = (x, w, yy, h) => ({ page: n, pos_x: x / W, pos_y: (H - yy - h) / H, width: w / W, height: h / H });
        for (const [type, label, x, w, yy, h] of [['signature', 'Signature', M, 260, top - 34, 46], ['date', 'Date', M + 290, 140, top - 34, 24], ['name', 'Full name', M, 260, top - 92, 24], ['text', 'Title', M + 290, 140, top - 92, 24]]) {
          page.drawLine({ start: { x, y: yy - 2 }, end: { x: x + w, y: yy - 2 }, thickness: 0.8, color: ink }); page.drawText(label, { x, y: yy - 13, size: 8, font, color: grey });
          fields.push({ role: p.role, type, required: true, placeholder: label, ...at(x, w, yy, h) });
        }
      });
      return fields;
    },
    async bytes() { if (base) return Buffer.from(await pdf.save()); const all = pdf.getPages(); all.forEach((p, i) => p.drawText(safe(`${title} ${number}  -  page ${i + 1} of ${all.length}`), { x: M, y: 30, size: 8, font, color: grey })); return Buffer.from(await pdf.save()); },
  };
  if (base) return d;
  y -= 20; put(title, M, 20, bold); put(co.name || '', W - M, 12, bold, ink, true); y -= 16; put(number, M, 11, font, grey);
  for (const l of [co.address, co.phone].filter(Boolean)) { put(l, W - M, 9, font, grey, true); y -= 12; }
  y -= 10; page.drawLine({ start: { x: M, y }, end: { x: W - M, y }, thickness: 1.5, color: ink }); y -= 8;
  if (to) d.text(`To: ${to}${contact ? `  (${contact})` : ''}`);
  d.text(`Project: ${project}`); d.text(`Date: ${longDate(date) || new Date().toLocaleDateString('en-US', { year: 'numeric', month: 'long', day: 'numeric' })}`); d.gap(8);
  return d;
}
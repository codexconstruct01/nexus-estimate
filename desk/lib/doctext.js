// The words of a contract file with their page numbers, and the check that a quote really is in the document.
import fs from 'node:fs';
import { createRequire } from 'node:module';
import { bad } from '../db.js';
import { decode } from './web.js';

const need = createRequire(import.meta.url);
export async function readPages(file, name) {
  const bytes = fs.readFileSync(file);
  if (/\.docx$/i.test(name)) {
    const zip = await need('jszip').loadAsync(bytes).catch(() => { throw bad('This Word file could not be opened'); });
    const xml = await zip.file('word/document.xml')?.async('string'); if (!xml) throw bad('This Word file has no text');
    // Word files have no fixed pages, so the text is one piece and clauses are the reference.
    return [xml.replace(/<w:tab\/>/g, ' ').replace(/<\/w:p>/g, '\n').replace(/<w:br[^>]*\/>/g, '\n').replace(/<[^>]+>/g, '')].map((t) => decode(t).trim());
  }
  if (/\.txt$/i.test(name)) return bytes.toString('utf8').split('\f');
  if (!/\.pdf$/i.test(name)) throw bad('Use a PDF, Word (.docx) or text file');
  const { getDocument } = await import('pdfjs-dist/legacy/build/pdf.mjs');
  let doc; try { doc = await getDocument({ data: new Uint8Array(bytes), useSystemFonts: true, verbosity: 0 }).promise; } catch { throw bad('This PDF is locked or damaged'); }
  const pages = [];
  for (let n = 1; n <= doc.numPages; n++) { const c = await (await doc.getPage(n)).getTextContent(); pages.push(c.items.map((i) => i.str + (i.hasEOL ? '\n' : '')).join('').replace(/[ \t]+/g, ' ')); }
  await doc.destroy();
  if (pages.join('').replace(/\s/g, '').length < 40 * pages.length) throw bad('This PDF is a scan without readable text. Ask for the original file, or run text recognition (OCR) on it first');
  return pages;
}
const flat = (s) => String(s).toLowerCase().replace(/[\u2018\u2019]/g, "'").replace(/[\u201c\u201d]/g, '"').replace(/[\u2010-\u2015]/g, '-').replace(/-\s*\n\s*/g, '').replace(/[^a-z0-9%$]+/g, '');
/** The page a quote stands on, or null. Spaces, line breaks and punctuation do not count; every letter and number does. */
export function findQuote(pages, quote) {
  const q = flat(quote); if (q.length < 12) return null; const each = pages.map(flat); const i = each.findIndex((p) => p.includes(q)); if (i >= 0) return i + 1;
  for (let n = 0; n + 1 < each.length; n++) if ((each[n] + each[n + 1]).includes(q)) return n + 1; return null;
}

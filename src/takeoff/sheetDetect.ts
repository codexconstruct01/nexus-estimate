/**
 * Reads sheet numbers and sheet titles from the title block of each page's text layer.
 * Everything here is heuristic: when a page gives no confident answer the fields stay empty.
 */
import type { Drawing } from '../api';
import { isPdf, openPage } from './pdfSource';
import { buildLines, parseScaleText } from './scaleDetect';
import type { TextLine } from './scaleDetect';

export interface DetectedSheet { page: number; sheet_number: string; title: string }

const DISCIPLINES = 'AD|AS|EP|FA|FP|ID|MP|PL|A|C|D|E|F|G|I|L|M|P|Q|R|S|T|X';
/** A-101, A101, A1.01, S-2.1, M-001, E3.2, FP-101, C-1, A-501B */
const SHEET_RE = new RegExp(`^(?:${DISCIPLINES})[-.]?\\d{1,4}(?:[.-]\\d{1,3})?[A-Z]?$`);

const LABEL_ONLY = /^(SHEET|DRAWING|DWG|PROJECT|JOB|DATE|SCALE|DRAWN|CHECKED|APPROVED|REVIEWED|DESIGNED|ISSUED?|REVISIONS?|REV|DESCRIPTION|NO|NUMBER|TITLE|KEY PLAN|SEAL|STAMP|OWNER|CLIENT|CONTENTS?)\b(\s+(NO|NUMBER|NUM|TITLE|NAME|BY|DATE|FOR|OF|#))*\s*[.:#]*\s*\d*$/;
const LABEL_PREFIX = /^(PROJECT|JOB|DRAWN|CHECKED|APPROVED|REVIEWED|DESIGNED|DATE|SCALE|ISSUED?|REV|REVISION|SHEET|DRAWING|DWG|PLOT|FILE)\b[^:]{0,14}(:|\bNO\b|\bBY\b|#)/;
const TITLE_LABEL = /^(?:SHEET|DRAWING)\s+(?:TITLE|NAME)\s*:\s*(.+)$/;
const FIRM = /\b(ARCHITECTS?|ARCHITECTURE|ENGINEERS?|ENGINEERING|CONSULTANTS?|CONSULTING|ASSOCIATES|PARTNERS|GROUP|STUDIO|INC|LLC|LLP|PLLC|LTD|CORP|COPYRIGHT|PHONE|TEL|FAX|WWW|SUITE|STREET|AVENUE|BLVD|BOULEVARD|P\.?O\.? BOX|NOT FOR CONSTRUCTION|PRELIMINARY|PERMIT SET|BID SET|CONSTRUCTION DOCUMENTS?)\b|@|\.COM\b|©/;
const DATE = /\b\d{1,2}[/.-]\d{1,2}[/.-]\d{2,4}\b|\b(JAN|FEB|MAR|APR|MAY|JUN|JUL|AUG|SEP|OCT|NOV|DEC)[A-Z]*\.?\s+\d{1,2},?\s+\d{4}\b|\b(19|20)\d{2}[/.-]\d{1,2}[/.-]\d{1,2}\b/;
const TITLE_WORDS = /\b(PLANS?|ELEVATIONS?|SECTIONS?|DETAILS?|SCHEDULES?|NOTES|LEGENDS?|DIAGRAMS?|COVER|INDEX|FLOOR|ROOF|FOUNDATION|FRAMING|SITE|DEMOLITION|CEILING|FINISH(ES)?|INTERIOR|EXTERIOR|WALL|STAIRS?|ENLARGED|LAYOUT|RISERS?|SPECIFICATIONS|GENERAL|LIFE SAFETY|CODE|PARTITION|TYPES|LIGHTING|POWER|PLUMBING|MECHANICAL|ELECTRICAL|STRUCTURAL|GRADING|UTILITY|LANDSCAPE|BASEMENT|LEVEL|ASSEMBLIES|ABBREVIATIONS|SYMBOLS)\b/;

const tidy = (s: string) => s.replace(/[‐-―−]/g, '-').replace(/\s+/g, ' ');
const centre = (l: TextLine) => ({ x: l.x + l.w / 2, y: l.y + l.h / 2 });

interface NumberHit { text: string; line: TextLine }

function findSheetNumber(lines: TextLine[], W: number, H: number): NumberHit | null {
  const hits: NumberHit[] = [];
  for (const line of lines) {
    const upper = line.text.toUpperCase().trim();
    const joined = upper.replace(/\s+/g, '');
    if (joined.length <= 10 && SHEET_RE.test(joined)) { hits.push({ text: joined, line }); continue; }
    for (const token of upper.split(' ')) {
      const t = token.replace(/^[:#(]+|[.,;:)]+$/g, '');
      if (SHEET_RE.test(t)) { hits.push({ text: t, line }); break; }
    }
  }
  if (!hits.length) return null;
  // Title block corner first, then the right edge, then the bottom strip.
  const tiers: ((x: number, y: number) => boolean)[] = [
    (x, y) => x > 0.7 * W && y > 0.6 * H,
    (x) => x > 0.85 * W,
    (x, y) => y > 0.88 * H && x > 0.4 * W,
  ];
  for (const inTier of tiers) {
    const pool = hits.filter((h) => { const c = centre(h.line); return inTier(c.x, c.y); });
    if (!pool.length) continue;
    const cornerDist = (h: NumberHit) => { const c = centre(h.line); return Math.hypot(W - c.x, H - c.y); };
    pool.sort((a, b) => (Math.abs(b.line.size - a.line.size) > 0.05 * a.line.size ? b.line.size - a.line.size : cornerDist(a) - cornerDist(b)));
    return pool[0];
  }
  return null;
}

/** Cleans a candidate title, or returns '' when the text is clearly something else. */
function asTitle(raw: string, sheetNumber: string): string {
  let t = raw.trim().replace(/\s+/g, ' ');
  const labelled = t.toUpperCase().match(TITLE_LABEL);
  if (labelled) t = t.slice(t.length - labelled[1].length).trim();
  const upper = t.toUpperCase();
  if (t.length < 3 || t.length > 60) return '';
  if (upper === sheetNumber || SHEET_RE.test(upper.replace(/\s+/g, ''))) return '';
  const compact = t.replace(/\s/g, '');
  const letters = (compact.match(/[A-Za-z]/g) ?? []).length;
  const digits = (compact.match(/\d/g) ?? []).length;
  if (letters < 0.6 * compact.length || digits > 0.3 * compact.length) return '';
  if (!/[A-Za-z]{3,}/.test(t)) return '';
  const caps = (compact.match(/[A-Z]/g) ?? []).length;
  if (caps < 0.7 * letters) return '';
  if (LABEL_ONLY.test(upper) || LABEL_PREFIX.test(upper) || FIRM.test(upper) || DATE.test(upper)) return '';
  if (/\bN\.?T\.?S\b|NOT TO SCALE/.test(upper) || parseScaleText(t)) return '';
  return t;
}

interface TitleCandidate { text: string; score: number }

function titleCandidates(lines: TextLine[], hit: NumberHit, W: number, H: number): TitleCandidate[] {
  const span = Math.max(W, H);
  const at = centre(hit.line);
  const block = lines
    .filter((l) => !l.vertical && l !== hit.line)
    .filter((l) => { const c = centre(l); return (c.x > 0.6 * W || c.y > 0.8 * H) && Math.hypot(c.x - at.x, c.y - at.y) < 0.3 * span; })
    .sort((a, b) => a.y - b.y);
  const used = new Set<TextLine>();
  const out: TitleCandidate[] = [];
  for (const first of block) {
    if (used.has(first)) continue;
    let text = asTitle(tidy(first.text), hit.text);
    if (!text) continue;
    used.add(first);
    // Titles often wrap onto a second or third line of the same size directly underneath.
    let last = first; const group = [first];
    while (group.length < 3) {
      const next = block.find((l) => !used.has(l) && l.y > last.y
        && l.y - (last.y + last.h) < 0.9 * last.size
        && Math.abs(l.size - last.size) < 0.08 * last.size
        && (Math.abs(l.x - last.x) < last.size || Math.abs(centre(l).x - centre(last).x) < 2 * last.size));
      if (!next) break;
      const more = asTitle(tidy(next.text), hit.text);
      if (!more || text.length + more.length + 1 > 60) break;
      text = `${text} ${more}`; used.add(next); group.push(next); last = next;
    }
    const cx = group.reduce((t, l) => t + centre(l).x, 0) / group.length;
    const cy = group.reduce((t, l) => t + centre(l).y, 0) / group.length;
    const near = 1 / (1 + Math.hypot(cx - at.x, cy - at.y) / (0.12 * span));
    out.push({ text, score: first.size * near * (TITLE_WORDS.test(text.toUpperCase()) ? 1.8 : 1) });
  }
  return out.sort((a, b) => b.score - a.score).slice(0, 6);
}

const pause = () => new Promise<void>((resolve) => { setTimeout(resolve, 0); });

/**
 * Detects the sheet number and title of every page, one page at a time. Only pages where something was found
 * are returned. Aborting through `signal` stops after the current page and returns what was found so far.
 */
export async function detectSheetNames(
  drawing: Pick<Drawing, 'id' | 'mime'>,
  pageCount: number,
  onProgress?: (done: number) => void,
  signal?: AbortSignal,
): Promise<DetectedSheet[]> {
  if (!isPdf(drawing)) return [];
  const perPage: { page: number; sheet_number: string; titles: TitleCandidate[] }[] = [];
  for (let page = 1; page <= pageCount; page++) {
    if (signal?.aborted) break;
    try {
      const handle = await openPage(drawing, page);
      const items = await handle.text();
      if (items.length) {
        const lines = buildLines(items, tidy);
        const hit = findSheetNumber(lines, handle.width, handle.height);
        if (hit) perPage.push({ page, sheet_number: hit.text, titles: titleCandidates(lines, hit, handle.width, handle.height) });
      }
    } catch {
      // A page that cannot be read is simply left unnamed.
    }
    onProgress?.(page);
    await pause();
  }
  // Text repeated in most title blocks is the project or firm name, not a sheet title.
  const seen = new Map<string, number>();
  for (const p of perPage) for (const text of new Set(p.titles.map((t) => t.text.toUpperCase()))) seen.set(text, (seen.get(text) ?? 0) + 1);
  const repeated = (text: string) => perPage.length >= 4 && (seen.get(text.toUpperCase()) ?? 0) > 0.5 * perPage.length;
  return perPage.map((p) => ({
    page: p.page,
    sheet_number: p.sheet_number,
    title: p.titles.find((t) => !repeated(t.text))?.text ?? '',
  }));
}

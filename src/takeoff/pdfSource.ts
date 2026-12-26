/**
 * One cached document per drawing, shared by the canvas, page thumbnails, scale detection and text search.
 * Page units everywhere in the takeoff are pdf.js viewport units at scale 1 (PDF points, origin top-left,
 * y down, page rotation applied). Image drawings use their pixel size as page units.
 */
import * as pdfjs from 'pdfjs-dist';
import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
import type { Drawing } from '../api';

pdfjs.GlobalWorkerOptions.workerSrc = workerUrl;

export interface TextItem { str: string; x: number; y: number; w: number; h: number }
export interface PageHandle {
  width: number;
  height: number;
  /**
   * Draws the page region [x, y, x + w, y + h] (page units) into `canvas` at `scale` canvas pixels per page unit.
   * The canvas is resized to fit. Resolves false when cancelled by a newer render on the same canvas.
   */
  render(canvas: HTMLCanvasElement, scale: number, region?: { x: number; y: number; w: number; h: number }): Promise<boolean>;
  /** Text runs with their boxes in page units (empty for images). */
  text(): Promise<TextItem[]>;
}

const docs = new Map<number, Promise<pdfjs.PDFDocumentProxy>>();
const images = new Map<number, Promise<HTMLImageElement>>();
const texts = new Map<string, Promise<TextItem[]>>();
const activeRenders = new WeakMap<HTMLCanvasElement, { cancel(): void }>();

export function getPdf(drawingId: number) {
  let p = docs.get(drawingId);
  if (!p) {
    p = pdfjs.getDocument({ url: `/api/drawings/${drawingId}/file`, disableAutoFetch: false }).promise;
    p.catch(() => docs.delete(drawingId));
    docs.set(drawingId, p);
  }
  return p;
}
function getImage(drawingId: number) {
  let p = images.get(drawingId);
  if (!p) {
    const im = new Image();
    im.src = `/api/drawings/${drawingId}/file`;
    p = im.decode().then(() => im);
    p.catch(() => images.delete(drawingId));
    images.set(drawingId, p);
  }
  return p;
}
/** Frees a drawing's cached document (after delete). */
export function releaseDrawing(drawingId: number) {
  void docs.get(drawingId)?.then((d) => d.destroy()).catch(() => undefined);
  docs.delete(drawingId); images.delete(drawingId);
  for (const k of [...texts.keys()]) if (k.startsWith(`${drawingId}:`)) texts.delete(k);
}

export const isPdf = (d: Pick<Drawing, 'mime'>) => d.mime === 'application/pdf';

export async function pageCount(d: Pick<Drawing, 'id' | 'mime'>) {
  return isPdf(d) ? (await getPdf(d.id)).numPages : 1;
}

function sizeCanvas(canvas: HTMLCanvasElement, w: number, h: number) {
  const W = Math.max(1, Math.ceil(w)); const H = Math.max(1, Math.ceil(h));
  if (canvas.width !== W) canvas.width = W;
  if (canvas.height !== H) canvas.height = H;
}

export async function openPage(d: Pick<Drawing, 'id' | 'mime'>, pageNo: number): Promise<PageHandle> {
  if (!isPdf(d)) {
    const im = await getImage(d.id);
    return {
      width: im.naturalWidth,
      height: im.naturalHeight,
      async render(canvas, scale, region) {
        const r = region ?? { x: 0, y: 0, w: im.naturalWidth, h: im.naturalHeight };
        sizeCanvas(canvas, r.w * scale, r.h * scale);
        const ctx = canvas.getContext('2d')!;
        ctx.setTransform(1, 0, 0, 1, 0, 0);
        ctx.clearRect(0, 0, canvas.width, canvas.height);
        ctx.imageSmoothingQuality = 'high';
        ctx.drawImage(im, r.x, r.y, r.w, r.h, 0, 0, r.w * scale, r.h * scale);
        return true;
      },
      async text() { return []; },
    };
  }
  const doc = await getPdf(d.id);
  const page = await doc.getPage(pageNo);
  const vp1 = page.getViewport({ scale: 1 });
  return {
    width: vp1.width,
    height: vp1.height,
    async render(canvas, scale, region) {
      activeRenders.get(canvas)?.cancel();
      const r = region ?? { x: 0, y: 0, w: vp1.width, h: vp1.height };
      sizeCanvas(canvas, r.w * scale, r.h * scale);
      const viewport = page.getViewport({ scale });
      const task = page.render({
        canvasContext: canvas.getContext('2d')!,
        viewport,
        transform: [1, 0, 0, 1, -r.x * scale, -r.y * scale],
        background: 'rgb(255,255,255)',
      });
      activeRenders.set(canvas, task);
      try { await task.promise; return true; } catch (e) {
        if ((e as Error)?.name === 'RenderingCancelledException') return false;
        throw e;
      } finally { if (activeRenders.get(canvas) === task) activeRenders.delete(canvas); }
    },
    text() {
      const key = `${d.id}:${pageNo}`;
      let p = texts.get(key);
      if (!p) {
        p = page.getTextContent().then((tc) => tc.items.flatMap((it) => {
          if (!('str' in it) || !it.str.trim()) return [];
          const t = pdfjs.Util.transform(vp1.transform, it.transform);
          const h = Math.hypot(t[2], t[3]) || Math.abs(it.height) || 8;
          const w = (it.width || 0) * vp1.scale;
          // Horizontal text: baseline at t[5]; vertical text is approximated by its rotated box.
          const vertical = Math.abs(t[1]) > Math.abs(t[0]);
          return [vertical
            ? { str: it.str, x: t[4] - h, y: t[5] - w, w: h, h: w }
            : { str: it.str, x: t[4], y: t[5] - h, w, h }];
        }));
        p.catch(() => texts.delete(key));
        texts.set(key, p);
      }
      return p;
    },
  };
}

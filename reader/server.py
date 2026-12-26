"""Schedule reader service: http://127.0.0.1:5175/api/schedules/... (the web app reaches it through Vite's proxy).

Runs next to the API server and uses the same data/nexus.db. Saved schedules are in the table `schedules`.
Started by `npm run dev`; needs the Python environment .venv-docling (see reader/README.md).
"""
import json
import os
import re
import sqlite3
import sys
import threading
import traceback
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, urlparse

sys.path.insert(0, str(Path(__file__).parent))
import cv2  # noqa: E402
import pymupdf  # noqa: E402

import engine  # noqa: E402

ROOT = Path(__file__).resolve().parent.parent
DATA = Path(os.environ.get("NEXUS_DATA_DIR") or ROOT / "data").resolve()
PORT = int(os.environ.get("READER_PORT", "5175"))
STATUSES = {"match", "differs", "ocr", "unsure", "blank", "ok"}
work = threading.Lock()  # MuPDF and the OCR models take one job at a time


class Problem(Exception):
    def __init__(self, message: str, status: int = 400):
        super().__init__(message)
        self.status = status


def db() -> sqlite3.Connection:
    c = sqlite3.connect(DATA / "nexus.db", timeout=10)
    c.row_factory = sqlite3.Row
    c.execute("PRAGMA foreign_keys = ON")
    return c


def setup():
    c = db()
    with c:
        c.execute(
            """CREATE TABLE IF NOT EXISTS schedules (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  drawing_id INTEGER NOT NULL REFERENCES drawings(id) ON DELETE CASCADE,
  page INTEGER NOT NULL,
  box TEXT NOT NULL,
  title TEXT NOT NULL DEFAULT '',
  method TEXT NOT NULL DEFAULT 'grid',
  columns TEXT NOT NULL DEFAULT '[]',
  rows TEXT NOT NULL DEFAULT '[]',
  notes TEXT NOT NULL DEFAULT '',
  cut TEXT NOT NULL DEFAULT '[]',
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
)"""
        )
        if not any(r["name"] == "cut" for r in c.execute("PRAGMA table_info(schedules)")):
            c.execute("ALTER TABLE schedules ADD COLUMN cut TEXT NOT NULL DEFAULT '[]'")
    c.close()


def drawing(did: int) -> sqlite3.Row:
    c = db()
    try:
        d = c.execute("SELECT * FROM drawings WHERE id = ?", (did,)).fetchone()
    finally:
        c.close()
    if not d:
        raise Problem("Drawing not found", 404)
    return d


def file_of(d: sqlite3.Row) -> str:
    f = DATA / "uploads" / Path(d["stored_name"]).name
    if not f.exists():
        raise Problem("The drawing's file is missing from data/uploads", 404)
    return str(f)


def open_cells(rows) -> int:
    """Cells a person still has to look at."""
    return sum(1 for r in rows for c in r if c["s"] in ("differs", "ocr", "unsure"))


def out(row: sqlite3.Row, full: bool = True) -> dict:
    d = dict(row)
    d["box"], rows = json.loads(d["box"]), json.loads(d["rows"])
    d["columns"], d["cut"] = json.loads(d["columns"]), json.loads(d["cut"])
    d["row_count"], d["open_cells"] = len(rows), open_cells(rows)
    if full:
        d["rows"] = rows
    else:
        del d["rows"], d["columns"], d["notes"]
    return d


def clean_rows(rows, width: int) -> list:
    if not isinstance(rows, list) or len(rows) > 2000:
        raise Problem("rows must be a list")
    res = []
    for r in rows:
        if not isinstance(r, list) or len(r) != width:
            raise Problem("Every row needs one cell per column")
        line = []
        for c in r:
            if not isinstance(c, dict) or c.get("s") not in STATUSES:
                raise Problem("Bad cell")
            line.append({
                "v": str(c.get("v", ""))[:4000], "s": c["s"], "alt": [str(a)[:4000] for a in (c.get("alt") or [])][:6],
                "cs": int(c.get("cs", 1)), "rs": int(c.get("rs", 1)), "g": int(c.get("g", 0)), "box": c.get("box"),
            })
        res.append(line)
    return res


class Handler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def log_message(self, *_):
        pass

    def send(self, status: int, body, kind="application/json; charset=utf-8", cache=False):
        data = body if isinstance(body, bytes) else json.dumps(body, ensure_ascii=False).encode()
        self.send_response(status)
        self.send_header("Content-Type", kind)
        self.send_header("Content-Length", str(len(data)))
        self.send_header("Cache-Control", "private, max-age=3600" if cache else "no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.end_headers()
        self.wfile.write(data)

    def body(self) -> dict:
        # A JSON content type keeps other web sites from posting here without a CORS check.
        if "application/json" not in (self.headers.get("Content-Type") or ""):
            raise Problem("Send JSON", 415)
        n = int(self.headers.get("Content-Length") or 0)
        if n > 20_000_000:
            raise Problem("Too large", 413)
        b = json.loads(self.rfile.read(n) or b"{}")
        if not isinstance(b, dict):
            raise Problem("Send a JSON object")
        return b

    def run_route(self):
        # Only this computer's own names: stops a web page from reaching the service through a trick domain.
        host = (self.headers.get("Host") or "").rsplit(":", 1)[0]
        if host not in ("127.0.0.1", "localhost"):
            raise Problem("Not allowed", 403)
        u = urlparse(self.path)
        q = {k: v[0] for k, v in parse_qs(u.query).items()}
        for method, pat, fn in ROUTES:
            m = re.fullmatch(pat, u.path)
            if m and method == self.command:
                return fn(self, q, *map(int, m.groups()))
        raise Problem("Not found", 404)

    def handle_any(self):
        try:
            self.run_route()
        except Problem as e:
            self.send(e.status, {"error": str(e)})
        except (ValueError, KeyError, TypeError) as e:
            self.send(400, {"error": str(e) or "Bad request"})
        except ConnectionError:
            pass
        except Exception as e:  # noqa: BLE001 - reported to the app, details in the console
            traceback.print_exc()
            self.send(500, {"error": f"Reading failed: {e}"})

    do_GET = do_POST = do_PATCH = do_DELETE = handle_any


def r_status(h, _q):
    h.send(200, {"ok": True, "gpu": any(r.on_gpu for r in engine._readers.values()) if engine._readers else None})


def r_image(h, q, did, page):
    """JPEG of a sheet, or of one region of it (?box=x0,y0,x1,y1&w=pixels)."""
    f = file_of(drawing(did))
    with work:
        _doc, p = engine.open_page(f, page)
        rect = p.rect
        if q.get("box"):
            rect = pymupdf.Rect([float(v) for v in q["box"].split(",")]) & p.rect
            if rect.is_empty:
                raise Problem("Empty region")
        z = min(6.0, max(50, min(4000, int(q.get("w", 1600)))) / rect.width)
        pix = p.get_pixmap(matrix=pymupdf.Matrix(z, z), clip=rect, alpha=False)
        data = pix.tobytes("jpeg", jpg_quality=85)
    h.send(200, data, "image/jpeg", cache=True)


def r_find(h, _q, did, page):
    f = file_of(drawing(did))
    with work:
        _doc, p = engine.open_page(f, page)
        size = [p.rect.width, p.rect.height]
        h_tables = engine.find_tables(f, page)
    h.send(200, {"size": size, "tables": h_tables})


_pages: dict[str, dict] = {}  # stored files never change, so one scan per file is enough


def r_pages(h, _q, did):
    """Pages that mention a schedule in their text, best first by name."""
    f = file_of(drawing(did))
    if f in _pages:
        return h.send(200, _pages[f])
    res = []
    with work:
        doc = pymupdf.open(f)
        for i, p in enumerate(doc, 1):
            t = p.get_text()
            hits = re.findall(r"^[ \t]*((?:[A-Z0-9&/.\-]+[ \t]+){1,5}SCHEDULES?)[ \t]*:?[ \t]*$", t, re.M)
            if hits:
                res.append({"page": i, "titles": list(dict.fromkeys(" ".join(x.split()) for x in hits))[:8]})
        n = len(doc)
    _pages[f] = {"count": n, "pages": res}
    h.send(200, _pages[f])


def r_read(h, _q):
    b = h.body()
    d = drawing(int(b["drawing_id"]))
    f, page, box = file_of(d), int(b["page"]), [float(v) for v in b["box"]]
    if len(box) != 4:
        raise Problem("box needs 4 numbers")
    with work:
        r = engine.read_region(f, page, box, docling=docling_grid)
    c = db()
    try:
        with c:
            cur = c.execute(
                "INSERT INTO schedules (project_id, drawing_id, page, box, title, method, columns, rows, notes, cut) VALUES (?,?,?,?,?,?,?,?,?,?)",
                (d["project_id"], d["id"], page, json.dumps(box), r["title"][:200], r["method"], json.dumps(r["columns"]), json.dumps(r["rows"]), r["notes"], json.dumps(r.get("cut", []))),
            )
        h.send(200, out(c.execute("SELECT * FROM schedules WHERE id = ?", (cur.lastrowid,)).fetchone()))
    finally:
        c.close()


def one(c, sid):
    s = c.execute("SELECT * FROM schedules WHERE id = ?", (sid,)).fetchone()
    if not s:
        raise Problem("Schedule not found", 404)
    return s


def r_list(h, _q, pid):
    c = db()
    try:
        h.send(200, [out(r, full=False) for r in c.execute("SELECT * FROM schedules WHERE project_id = ? ORDER BY id DESC", (pid,))])
    finally:
        c.close()


def r_get(h, _q, sid):
    c = db()
    try:
        h.send(200, out(one(c, sid)))
    finally:
        c.close()


def r_patch(h, _q, sid):
    b = h.body()
    c = db()
    try:
        s = one(c, sid)
        cols = [str(x)[:300] for x in b.get("columns", json.loads(s["columns"]))]
        rows = clean_rows(b.get("rows", json.loads(s["rows"])), len(cols))
        with c:
            if b.get("cut_ok"):  # a person has compared the first and last rows with the sheet
                c.execute("UPDATE schedules SET cut = '[]' WHERE id = ?", (sid,))
            c.execute(
                "UPDATE schedules SET title = ?, columns = ?, rows = ?, updated_at = datetime('now') WHERE id = ?",
                (str(b.get("title", s["title"]))[:200], json.dumps(cols), json.dumps(rows), sid),
            )
        h.send(200, out(one(c, sid)))
    finally:
        c.close()


def r_delete(h, _q, sid):
    c = db()
    try:
        with c:
            c.execute("DELETE FROM schedules WHERE id = ?", (sid,))
        h.send(200, {"ok": True})
    finally:
        c.close()


ROUTES = [
    ("GET", r"/api/schedules/status", r_status),
    ("GET", r"/api/schedules/image/(\d+)/(\d+)", r_image),
    ("GET", r"/api/schedules/find/(\d+)/(\d+)", r_find),
    ("GET", r"/api/schedules/pages/(\d+)", r_pages),
    ("POST", r"/api/schedules/read", r_read),
    ("GET", r"/api/schedules/project/(\d+)", r_list),
    ("GET", r"/api/schedules/(\d+)", r_get),
    ("PATCH", r"/api/schedules/(\d+)", r_patch),
    ("DELETE", r"/api/schedules/(\d+)", r_delete),
]

_docling = None


def docling_grid(grey, z):
    """Table cells found by Docling in a picture without ruled lines: ((cells, rows, columns) or None, notes)."""
    global _docling
    if _docling is None:
        from docling.datamodel.base_models import InputFormat
        from docling.datamodel.pipeline_options import PdfPipelineOptions
        from docling.document_converter import DocumentConverter, ImageFormatOption

        o = PdfPipelineOptions()
        o.do_ocr = o.do_table_structure = True
        _docling = DocumentConverter(allowed_formats=[InputFormat.IMAGE], format_options={InputFormat.IMAGE: ImageFormatOption(pipeline_options=o)})
    from io import BytesIO

    from docling.datamodel.base_models import DocumentStream

    k = min(1.0, 200 / 72 / z)
    img = cv2.resize(grey, None, fx=k, fy=k, interpolation=cv2.INTER_AREA) if k < 1 else grey
    d = _docling.convert(DocumentStream(name="region.png", stream=BytesIO(cv2.imencode(".png", img)[1].tobytes()))).document
    notes = "\n".join(t.text for t in d.texts if t.text.strip())
    if not d.tables:
        return None, notes
    t = max(d.tables, key=lambda x: x.data.num_rows * x.data.num_cols)
    size = d.pages[1].size
    fx, fy = grey.shape[1] / size.width, grey.shape[0] / size.height
    cells = []
    for c in t.data.table_cells:
        if c.bbox is None:
            continue
        b = c.bbox.to_top_left_origin(size.height)
        pad = 1.2 * z
        cells.append(engine.Cell(
            c.start_row_offset_idx, c.start_col_offset_idx, c.end_row_offset_idx - c.start_row_offset_idx,
            c.end_col_offset_idx - c.start_col_offset_idx,
            (b.l * fx - pad, b.t * fy - pad, b.r * fx + pad, b.b * fy + pad)))
    cells.sort(key=lambda c: (c.r, c.c))
    return ((cells, t.data.num_rows, t.data.num_cols) if cells else None), notes


if __name__ == "__main__":
    setup()
    print(f"Schedule reader on http://127.0.0.1:{PORT}", flush=True)
    ThreadingHTTPServer(("127.0.0.1", PORT), Handler).serve_forever()

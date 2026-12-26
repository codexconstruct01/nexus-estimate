#!/usr/bin/env python3
"""
Tracer - the AI takeoff assistant of Nexus Estimate. An MCP server that lets Claude read drawing sheets and do
takeoff marking in Nexus Estimate; while it works, the app shows a "Tracer is marking" banner.

It speaks the Model Context Protocol (JSON-RPC 2.0, one message per line) on stdin / stdout and works
through the Nexus Estimate API, so every mark it makes shows up in the app (and in its undo history)
exactly like a mark drawn by hand. Sheets are rendered and read with PyMuPDF.

Coordinates ("page units") are the app's own: PDF points (1/72 inch of paper) on the sheet as shown,
origin top-left, x to the right, y down. view_sheet draws a grid labelled in these units.

Settings (environment variables):
  NEXUS_API       API address, default http://127.0.0.1:5174
  NEXUS_DATA_DIR  data folder holding uploads/, default ../data next to this file
  NEXUS_AUTHOR    name recorded on marks and in the activity log, default "Rai Aoun"
  TRACER_NAME     assistant name shown in the app's banner and the activity log, default "Tracer"

Author: Rai Aoun
"""
from __future__ import annotations

import base64
import io
import json
import math
import mimetypes
import os
import re
import sys
import tempfile
import time
import traceback
import urllib.error
import urllib.request
import uuid
from pathlib import Path

import pymupdf
from PIL import Image, ImageDraw, ImageFont

VERSION = "1.1.0"
API = os.environ.get("NEXUS_API", "http://127.0.0.1:5174").rstrip("/")
DATA_DIR = Path(os.environ.get("NEXUS_DATA_DIR") or Path(__file__).resolve().parent.parent / "data")
AUTHOR = os.environ.get("NEXUS_AUTHOR", "Rai Aoun")
AGENT = os.environ.get("TRACER_NAME", "Tracer")
CACHE_DIR = Path(tempfile.gettempdir()) / "nexus-mcp-cache"
_http = urllib.request.build_opener(urllib.request.ProxyHandler({}))


class ToolError(Exception):
    """A problem the caller can fix (bad input, missing scale, app not running)."""


def log(*a):
    print(*a, file=sys.stderr, flush=True)


# ---------------------------------------------------------------- API access
def api(method: str, path: str, body=None, raw: bool = False, data: bytes | None = None, ctype: str | None = None, timeout=300):
    headers = {}
    if body is not None:
        data = json.dumps(body).encode()
        headers["Content-Type"] = "application/json"
    elif ctype:
        headers["Content-Type"] = ctype
    req = urllib.request.Request(API + path, data=data, method=method, headers=headers)
    try:
        with _http.open(req, timeout=timeout) as r:
            out = r.read()
    except urllib.error.HTTPError as e:
        msg = e.read().decode("utf-8", "replace")
        try:
            msg = json.loads(msg).get("error", msg)
        except Exception:
            pass
        raise ToolError(f"Nexus API said {e.code}: {msg}") from None
    except urllib.error.URLError as e:
        raise ToolError(f"Cannot reach Nexus Estimate at {API} ({e.reason}). Start the app first: npm run dev "
                        f" in the nexus-estimate folder.") from None
    if raw:
        return out
    return json.loads(out) if out else None


# ---------------------------------------------------------------- units
def parse_length(v, what="length") -> float:
    """Feet from a number (feet) or text like 12'-6", 9' 1 1/8", 150", 3.5 ft."""
    if isinstance(v, (int, float)):
        return float(v)
    s = str(v).strip().lower().replace("’", "'").replace("”", '"').replace("''", '"')
    s = re.sub(r"\s*(ft|feet|foot)\b", "'", s)
    s = re.sub(r"\s*(in|inch|inches)\b", '"', s)
    bad = ToolError(f"Cannot read the {what} {v!r}; use feet (12.5) or feet-inches (12'-6\")")
    if "'" not in s and '"' not in s:
        try:
            return float(s)  # bare number = feet
        except ValueError:
            raise bad from None
    m = re.fullmatch(r"(?:(\d+(?:\.\d+)?)\s*')?\s*-?\s*(\d+(?:\.\d+)?)?\s*(?:(\d+)/(\d+))?\s*\"?", s)
    if not m or not any(m.groups()):
        raise bad
    ft = float(m.group(1) or 0)
    inch = float(m.group(2) or 0) + (float(m.group(3)) / float(m.group(4)) if m.group(3) else 0)
    return ft + inch / 12


def ft_in(ft: float) -> str:
    sign = "-" if ft < 0 else ""
    ft = abs(ft)
    whole = int(ft)
    inch = round((ft - whole) * 12 * 8) / 8
    if inch >= 12:
        whole, inch = whole + 1, 0
    frac = "" if inch == int(inch) else {0.125: " 1/8", 0.25: " 1/4", 0.375: " 3/8", 0.5: " 1/2", 0.625: " 5/8", 0.75: " 3/4", 0.875: " 7/8"}[round(inch - int(inch), 3)]
    return f"{sign}{whole}'-{int(inch)}{frac}\""


def parse_scale(text: str) -> tuple[float, str]:
    """Feet per page unit from 1/8" = 1'-0", 3/16"=1', 1" = 20', 1:100 (metric ratios assume the plan is in the same unit)."""
    s = str(text).strip().replace("’", "'").replace("”", '"').replace("''", '"')
    m = re.fullmatch(r"1\s*:\s*(\d+(?:\.\d+)?)", s)
    if m:
        return float(m.group(1)) / 72 / 12, f"1:{m.group(1)}"
    m = re.fullmatch(r"(\d+(?:\.\d+)?|\d+\s+\d+/\d+|\d+/\d+)\s*\"?\s*=\s*(.+)", s)
    if not m:
        raise ToolError(f"Cannot read the scale {text!r}. Examples: 1/8\" = 1'-0\", 3/16\"=1', 1\" = 20', 1:100")
    a = m.group(1).strip()
    if " " in a:
        w, f = a.split()
        n, d = f.split("/")
        paper_in = float(w) + float(n) / float(d)
    elif "/" in a:
        n, d = a.split("/")
        paper_in = float(n) / float(d)
    else:
        paper_in = float(a)
    real_ft = parse_length(m.group(2).strip(), "scale")
    if paper_in <= 0 or real_ft <= 0:
        raise ToolError("Scale values must be above zero")
    return real_ft / (paper_in * 72), f"{a}\" = {ft_in(real_ft)}"


# ---------------------------------------------------------------- geometry
def P(p) -> tuple[float, float]:
    if isinstance(p, dict):
        return float(p["x"]), float(p["y"])
    return float(p[0]), float(p[1])


def poly_len(pts, sx=1.0, sy=1.0):
    return sum(math.hypot((pts[i][0] - pts[i - 1][0]) * sx, (pts[i][1] - pts[i - 1][1]) * sy) for i in range(1, len(pts)))


def poly_area(pts):
    return abs(sum(pts[i][0] * pts[(i + 1) % len(pts)][1] - pts[(i + 1) % len(pts)][0] * pts[i][1] for i in range(len(pts)))) / 2


def in_rect(p, r):
    return min(r[0], r[2]) <= p[0] <= max(r[0], r[2]) and min(r[1], r[3]) <= p[1] <= max(r[1], r[3])


def proj(p, a, b):
    dx, dy = b[0] - a[0], b[1] - a[1]
    l2 = dx * dx + dy * dy
    t = max(0.0, min(1.0, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / l2)) if l2 else 0.0
    q = (a[0] + t * dx, a[1] + t * dy)
    return q, math.hypot(p[0] - q[0], p[1] - q[1])


# ---------------------------------------------------------------- sheets
class Sheet:
    """One drawing file (PDF or image) with per-page caches of words and line segments."""

    def __init__(self, row: dict):
        self.row = row
        self.path = self._local_file(row)
        self.is_pdf = row.get("mime", "").endswith("pdf") or self.path.suffix.lower() == ".pdf"
        self.doc = pymupdf.open(str(self.path)) if self.is_pdf else None
        self.img = None if self.is_pdf else Image.open(self.path).convert("RGB")
        self._segs: dict[int, tuple] = {}

    @staticmethod
    def _local_file(row) -> Path:
        p = DATA_DIR / "uploads" / row["stored_name"]
        if p.exists():
            return p
        CACHE_DIR.mkdir(parents=True, exist_ok=True)
        c = CACHE_DIR / f"{row['id']}-{row['stored_name']}"
        if not c.exists():
            c.write_bytes(api("GET", f"/api/drawings/{row['id']}/file", raw=True))
        return c

    @property
    def pages(self) -> int:
        return len(self.doc) if self.is_pdf else 1

    def page(self, n: int):
        if not 1 <= n <= self.pages:
            raise ToolError(f"Page {n} is outside this drawing (1-{self.pages})")
        return self.doc[n - 1] if self.is_pdf else None

    def size(self, n: int) -> tuple[float, float]:
        if not self.is_pdf:
            return float(self.img.width), float(self.img.height)
        r = self.page(n).rect
        return r.width, r.height

    def render(self, n: int, region, zoom: float) -> Image.Image:
        if not self.is_pdf:
            x0, y0, x1, y1 = region
            crop = self.img.crop((int(x0), int(y0), int(math.ceil(x1)), int(math.ceil(y1))))
            return crop.resize((max(1, round((x1 - x0) * zoom)), max(1, round((y1 - y0) * zoom))), Image.LANCZOS)
        pm = self.page(n).get_pixmap(matrix=pymupdf.Matrix(zoom, zoom), clip=pymupdf.Rect(region), alpha=False)
        return Image.frombytes("RGB", (pm.width, pm.height), pm.samples)

    def segments(self, n: int):
        """Straight line segments of the sheet's linework, with a bucket index for snapping."""
        if n not in self._segs:
            segs = []
            if self.is_pdf:
                pg = self.page(n)
                m = pg.rotation_matrix
                for d in pg.get_drawings():
                    for it in d["items"]:
                        k = it[0]
                        if k == "l":
                            pts = [it[1], it[2]]
                            pairs = [(0, 1)]
                        elif k == "re":
                            r = it[1]
                            pts = [r.tl, r.tr, r.br, r.bl]
                            pairs = [(0, 1), (1, 2), (2, 3), (3, 0)]
                        elif k == "qu":
                            q = it[1]
                            pts = [q.ul, q.ur, q.lr, q.ll]
                            pairs = [(0, 1), (1, 2), (2, 3), (3, 0)]
                        else:
                            continue
                        tp = [tuple(pymupdf.Point(p) * m) for p in pts]
                        for a, b in pairs:
                            if tp[a] != tp[b]:
                                segs.append((tp[a], tp[b]))
            B = 24.0
            idx: dict[tuple[int, int], list[int]] = {}
            for i, (a, b) in enumerate(segs):
                for bx in range(int(min(a[0], b[0]) // B), int(max(a[0], b[0]) // B) + 1):
                    for by in range(int(min(a[1], b[1]) // B), int(max(a[1], b[1]) // B) + 1):
                        idx.setdefault((bx, by), []).append(i)
            self._segs[n] = (segs, idx, B)
        return self._segs[n]

    def snap(self, n: int, p, tol: float):
        """Nearest line end / corner within tol, else nearest point on a line within tol."""
        segs, idx, B = self.segments(n)
        cand = set()
        for bx in range(int((p[0] - tol) // B), int((p[0] + tol) // B) + 1):
            for by in range(int((p[1] - tol) // B), int((p[1] + tol) // B) + 1):
                cand.update(idx.get((bx, by), ()))
        best_end, de = None, tol
        best_on, do = None, tol
        for i in cand:
            a, b = segs[i]
            for e in (a, b):
                d = math.hypot(e[0] - p[0], e[1] - p[1])
                if d <= de:
                    best_end, de = e, d
            q, d = proj(p, a, b)
            if d <= do:
                best_on, do = q, d
        if best_end is not None:
            return best_end, de
        if best_on is not None:
            return best_on, do
        return p, None


_sheets: dict[int, Sheet] = {}
_drawing_rows: dict[int, dict] = {}


def drawing_row(did: int) -> dict:
    if did not in _drawing_rows:
        for pr in api("GET", "/api/projects"):
            for d in api("GET", f"/api/projects/{pr['id']}/drawings"):
                _drawing_rows[int(d["id"])] = d
    if did not in _drawing_rows:
        raise ToolError(f"No drawing with id {did}. Use list_sheets to see a project's drawings.")
    return _drawing_rows[did]


def sheet(did: int) -> Sheet:
    did = int(did)
    if did not in _sheets:
        _sheets[did] = Sheet(drawing_row(did))
    return _sheets[did]


def page_data(pid: int, did: int, page: int) -> dict:
    return api("GET", f"/api/projects/{pid}/page-data?drawing_id={did}&page={page}")


def scale_at(pd: dict, p):
    for v in pd.get("viewports") or []:
        if in_rect(p, v["rect"]):
            return v["ft_per_unit"], v.get("ft_per_unit_y") or v["ft_per_unit"], v.get("label") or "viewport"
    s = pd.get("scale")
    if s:
        return s["ft_per_unit"], s.get("ft_per_unit_y") or s["ft_per_unit"], s.get("label") or ""
    return None


def sheet_names(pid: int) -> dict:
    out = {}
    for n in api("GET", f"/api/projects/{pid}/pages")["names"]:
        out[(int(n["drawing_id"]), int(n["page"]))] = (n.get("sheet_number") or "", n.get("title") or "")
    return out


def labels(pid: int) -> dict[int, dict]:
    return {int(c["id"]): c for c in api("GET", f"/api/projects/{pid}/conditions")}


# ---------------------------------------------------------------- sheet number / title detection (same rules as the app)
DISCIPLINES = "AD|AS|EP|FA|FP|ID|MP|PL|A|C|D|E|F|G|I|L|M|P|Q|R|S|T|X"
SHEET_RE = re.compile(rf"^(?:{DISCIPLINES})[-.]?\d{{1,4}}(?:[.-]\d{{1,3}})?[A-Z]?$")
LABEL_ONLY = re.compile(r"^(SHEET|DRAWING|DWG|PROJECT|JOB|DATE|SCALE|DRAWN|CHECKED|APPROVED|REVIEWED|DESIGNED|ISSUED?|REVISIONS?|REV|DESCRIPTION|NO|NUMBER|TITLE|KEY PLAN|SEAL|STAMP|OWNER|CLIENT|CONTENTS?)\b(\s+(NO|NUMBER|NUM|TITLE|NAME|BY|DATE|FOR|OF|#))*\s*[.:#]*\s*\d*$")
LABEL_PREFIX = re.compile(r"^(PROJECT|JOB|DRAWN|CHECKED|APPROVED|REVIEWED|DESIGNED|DATE|SCALE|ISSUED?|REV|REVISION|SHEET|DRAWING|DWG|PLOT|FILE)\b[^:]{0,14}(:|\bNO\b|\bBY\b|#)")
TITLE_LABEL = re.compile(r"^(?:SHEET|DRAWING)\s+(?:TITLE|NAME)\s*:\s*(.+)$")
FIRM = re.compile(r"\b(ARCHITECTS?|ARCHITECTURE|ENGINEERS?|ENGINEERING|CONSULTANTS?|CONSULTING|ASSOCIATES|PARTNERS|GROUP|STUDIO|INC|LLC|LLP|PLLC|LTD|CORP|COPYRIGHT|PHONE|TEL|FAX|WWW|SUITE|STREET|AVENUE|BLVD|BOULEVARD|P\.?O\.? BOX|NOT FOR CONSTRUCTION|PRELIMINARY|PERMIT SET|BID SET|CONSTRUCTION DOCUMENTS?)\b|@|\.COM\b|©")
DATE_RE = re.compile(r"\b\d{1,2}[/.-]\d{1,2}[/.-]\d{2,4}\b|\b(JAN|FEB|MAR|APR|MAY|JUN|JUL|AUG|SEP|OCT|NOV|DEC)[A-Z]*\.?\s+\d{1,2},?\s+\d{4}\b|\b(19|20)\d{2}[/.-]\d{1,2}[/.-]\d{1,2}\b")
TITLE_WORDS = re.compile(r"\b(PLANS?|ELEVATIONS?|SECTIONS?|DETAILS?|SCHEDULES?|NOTES|LEGENDS?|DIAGRAMS?|COVER|INDEX|FLOOR|ROOF|FOUNDATION|FRAMING|SITE|DEMOLITION|CEILING|FINISH(ES)?|INTERIOR|EXTERIOR|WALL|STAIRS?|ENLARGED|LAYOUT|RISERS?|SPECIFICATIONS|GENERAL|LIFE SAFETY|CODE|PARTITION|TYPES|LIGHTING|POWER|PLUMBING|MECHANICAL|ELECTRICAL|STRUCTURAL|GRADING|UTILITY|LANDSCAPE|BASEMENT|LEVEL|ASSEMBLIES|ABBREVIATIONS|SYMBOLS)\b")
SCALE_TEXT = re.compile(r"\d\s*\"?\s*=\s*\d|\b1\s*:\s*\d")


def text_lines(sh: Sheet, n: int) -> list[dict]:
    """Text lines of a page in page units: {text, x0, y0, x1, y1, size, vertical}."""
    if not sh.is_pdf:
        return []
    pg = sh.page(n)
    m = pg.rotation_matrix
    out = []
    for b in pg.get_text("dict")["blocks"]:
        for ln in b.get("lines", []):
            text = " ".join(s["text"].strip() for s in ln["spans"] if s["text"].strip())
            text = re.sub(r"[‐-―−]", "-", re.sub(r"\s+", " ", text)).strip()
            if not text:
                continue
            r = pymupdf.Rect(ln["bbox"]) * m
            d = pymupdf.Point(ln["dir"]) * pymupdf.Matrix(m.a, m.b, m.c, m.d, 0, 0)
            out.append({"text": text, "x0": r.x0, "y0": r.y0, "x1": r.x1, "y1": r.y1, "vertical": abs(d.y) > abs(d.x),
                        "size": max((s["size"] for s in ln["spans"]), default=r.height)})
    return out


def _centre(l):
    return (l["x0"] + l["x1"]) / 2, (l["y0"] + l["y1"]) / 2


def find_sheet_number(lines, W, H):
    hits = []
    for l in lines:
        up = l["text"].upper().strip()
        joined = re.sub(r"\s+", "", up)
        if len(joined) <= 10 and SHEET_RE.match(joined):
            hits.append((joined, l))
            continue
        for tok in up.split(" "):
            t = re.sub(r"[.,;:)]+$", "", re.sub(r"^[:#(]+", "", tok))
            if SHEET_RE.match(t):
                hits.append((t, l))
                break
    tiers = [lambda x, y: x > 0.7 * W and y > 0.6 * H, lambda x, y: x > 0.85 * W, lambda x, y: y > 0.88 * H and x > 0.4 * W]
    for tier in tiers:
        pool = [h for h in hits if tier(*_centre(h[1]))]
        if pool:
            # Biggest text wins; sizes within 5% are a tie broken by the distance to the sheet's corner.
            big = max(h[1]["size"] for h in pool)
            top = [h for h in pool if h[1]["size"] >= 0.95 * big]
            return min(top, key=lambda h: math.hypot(W - _centre(h[1])[0], H - _centre(h[1])[1]))
    return None


def as_title(raw: str, num: str) -> str:
    t = re.sub(r"\s+", " ", raw.strip())
    lab = TITLE_LABEL.match(t.upper())
    if lab:
        t = t[len(t) - len(lab.group(1)):].strip()
    up = t.upper()
    if len(t) < 3 or len(t) > 60 or up == num or SHEET_RE.match(re.sub(r"\s+", "", up)):
        return ""
    compact = re.sub(r"\s", "", t)
    letters = len(re.findall(r"[A-Za-z]", compact))
    digits = len(re.findall(r"\d", compact))
    if letters < 0.6 * len(compact) or digits > 0.3 * len(compact) or not re.search(r"[A-Za-z]{3,}", t):
        return ""
    if LABEL_ONLY.match(up) or LABEL_PREFIX.match(up) or FIRM.search(up) or DATE_RE.search(up):
        return ""
    if re.search(r"\bN\.?T\.?S\b|NOT TO SCALE", up) or SCALE_TEXT.search(up):
        return ""
    return t


def title_candidates(lines, hit, W, H):
    span = max(W, H)
    ax, ay = _centre(hit[1])
    block = sorted([l for l in lines if not l["vertical"] and l is not hit[1]
                    and ((_centre(l)[0] > 0.6 * W or _centre(l)[1] > 0.8 * H) and math.hypot(_centre(l)[0] - ax, _centre(l)[1] - ay) < 0.3 * span)],
                   key=lambda l: l["y0"])
    used, out = set(), []
    for first in block:
        if id(first) in used:
            continue
        text = as_title(first["text"], hit[0])
        if not text:
            continue
        used.add(id(first))
        group, last = [first], first
        while len(group) < 3:
            sz = last["y1"] - last["y0"]
            nxt = next((l for l in block if id(l) not in used and l["y0"] > last["y0"] and l["y0"] - last["y1"] < 0.9 * sz
                        and abs((l["y1"] - l["y0"]) - sz) < 0.1 * sz
                        and (abs(l["x0"] - last["x0"]) < sz or abs(_centre(l)[0] - _centre(last)[0]) < 2 * sz)), None)
            if not nxt:
                break
            more = as_title(nxt["text"], hit[0])
            if not more or len(text) + len(more) + 1 > 60:
                break
            text = f"{text} {more}"
            used.add(id(nxt))
            group.append(nxt)
            last = nxt
        cx = sum(_centre(l)[0] for l in group) / len(group)
        cy = sum(_centre(l)[1] for l in group) / len(group)
        near = 1 / (1 + math.hypot(cx - ax, cy - ay) / (0.12 * span))
        # Text in the title block's own column (overlapping the sheet number horizontally) beats view titles on the drawing.
        pad = 0.06 * W
        column = 2.5 if min(l["x1"] for l in group) > hit[1]["x0"] - pad and max(l["x0"] for l in group) < hit[1]["x1"] + pad else 1
        out.append((text, first["size"] * near * column * (1.8 if TITLE_WORDS.search(text.upper()) else 1)))
    return [t for t, _ in sorted(out, key=lambda x: -x[1])[:6]]


def detect_sheets(sh: Sheet) -> list[dict]:
    per = []
    for n in range(1, sh.pages + 1):
        try:
            lines = text_lines(sh, n)
            W, H = sh.size(n)
            hit = find_sheet_number(lines, W, H) if lines else None
            if hit:
                per.append((n, hit[0], title_candidates(lines, hit, W, H)))
        except Exception as e:  # an unreadable page stays unnamed
            log(f"page {n}: {e}")
    seen: dict[str, int] = {}
    for _, _, ts in per:
        for t in {x.upper() for x in ts}:
            seen[t] = seen.get(t, 0) + 1
    repeated = lambda t: len(per) >= 4 and seen.get(t.upper(), 0) > 0.5 * len(per)
    return [{"page": n, "sheet_number": num, "title": next((t for t in ts if not repeated(t)), "")} for n, num, ts in per]


# ---------------------------------------------------------------- rendering
def font(size: int):
    try:
        return ImageFont.load_default(size=size)
    except Exception:
        return ImageFont.load_default()


def nice_step(span: float, lines: int = 14) -> float:
    raw = span / lines
    for s in (1, 2, 5, 10, 20, 25, 50, 100, 200, 250, 500, 1000):
        if s >= raw:
            return float(s)
    return 1000.0


def hex_rgb(c: str, default=(220, 38, 38)):
    c = (c or "").lstrip("#")
    if len(c) == 6:
        try:
            return tuple(int(c[i:i + 2], 16) for i in (0, 2, 4))
        except ValueError:
            pass
    return default


def draw_sheet(pid: int | None, did: int, page: int, region=None, max_px: int = 1500, grid: float | str = "auto",
               marks="all", highlight=None):
    sh = sheet(did)
    W, H = sh.size(page)
    if region:
        x0, y0, x1, y1 = (float(v) for v in region)
        x0, x1 = sorted((max(0, x0), min(W, x1)))
        y0, y1 = sorted((max(0, y0), min(H, y1)))
        if x1 - x0 < 2 or y1 - y0 < 2:
            raise ToolError(f"The region is outside the sheet (sheet is {W:.0f} x {H:.0f} page units)")
    else:
        x0, y0, x1, y1 = 0.0, 0.0, W, H
    max_px = int(min(2400, max(400, max_px)))
    zoom = min(max_px / (x1 - x0), max_px / (y1 - y0), 8.0)
    img = sh.render(page, (x0, y0, x1, y1), zoom)
    mL, mT = 44, 22
    canvas = Image.new("RGB", (img.width + mL, img.height + mT), (255, 255, 255))
    canvas.paste(img, (mL, mT))
    dr = ImageDraw.Draw(canvas, "RGBA")
    px = lambda p: ((p[0] - x0) * zoom + mL, (p[1] - y0) * zoom + mT)
    f_small = font(11)
    step = None
    if grid not in (None, 0, "none", "off", False):
        step = nice_step(max(x1 - x0, y1 - y0)) if grid == "auto" else float(grid)
        gx = math.ceil(x0 / step) * step
        while gx <= x1:
            X = px((gx, 0))[0]
            dr.line([(X, mT), (X, canvas.height)], fill=(37, 99, 235, 70), width=1)
            dr.text((X + 2, 3), f"{gx:g}", fill=(37, 99, 235), font=f_small)
            gx += step
        gy = math.ceil(y0 / step) * step
        while gy <= y1:
            Y = px((0, gy))[1]
            dr.line([(mL, Y), (canvas.width, Y)], fill=(37, 99, 235, 70), width=1)
            dr.text((2, Y - 6), f"{gy:g}", fill=(37, 99, 235), font=f_small)
            gy += step
    shown = 0
    if pid and marks not in ("none", None, False):
        pd = page_data(pid, did, page)
        labs = labels(pid)
        want = None if marks == "all" else {int(x) for x in (marks if isinstance(marks, list) else [marks])}
        hi = {int(x) for x in (highlight or [])}
        f_tag = font(12)
        for m in pd["measurements"]:
            cid = int(m["condition_id"])
            if want is not None and cid not in want and int(m["id"]) not in hi:
                continue
            lab = labs.get(cid, {})
            kind = lab.get("kind", "linear")
            col = hex_rgb(lab.get("color", ""))
            pts = [px(P(q)) for q in m["points"]]
            if not pts:
                continue
            wdt = 5 if int(m["id"]) in hi else 3
            if kind == "area" and len(pts) > 2:
                dr.polygon(pts, fill=col + (50,), outline=col + (230,))
                dr.line(pts + [pts[0]], fill=col + (230,), width=wdt)
                tag_at = (sum(p[0] for p in pts) / len(pts), sum(p[1] for p in pts) / len(pts))
            elif kind == "count":
                for p in pts:
                    dr.ellipse([p[0] - 7, p[1] - 7, p[0] + 7, p[1] + 7], outline=col + (255,), width=3)
                tag_at = pts[0]
            else:
                dr.line(pts, fill=col + (220,), width=wdt, joint="curve")
                tag_at = pts[len(pts) // 2] if len(pts) > 2 else ((pts[0][0] + pts[-1][0]) / 2, (pts[0][1] + pts[-1][1]) / 2)
            tag = f"#{m['id']}{' D' if m.get('deduct') else ''}"
            tb = dr.textbbox(tag_at, tag, font=f_tag)
            dr.rectangle([tb[0] - 2, tb[1] - 1, tb[2] + 2, tb[3] + 1], fill=(255, 255, 255, 215), outline=col + (255,))
            dr.text(tag_at, tag, fill=col, font=f_tag)
            shown += 1
    return canvas, {"region": [round(x0, 1), round(y0, 1), round(x1, 1), round(y1, 1)], "pixels_per_unit": round(zoom, 4),
                    "grid_step": step, "sheet_size": [round(W, 1), round(H, 1)], "marks_drawn": shown}


def png_b64(img: Image.Image) -> str:
    b = io.BytesIO()
    img.save(b, "PNG", optimize=True)
    return base64.b64encode(b.getvalue()).decode()


# ---------------------------------------------------------------- tool helpers
def need(args, *keys):
    for k in keys:
        if args.get(k) in (None, ""):
            raise ToolError(f"'{k}' is required")


def drawing_project(did: int) -> int:
    return int(drawing_row(int(did))["project_id"])


def qty_text(lab: dict, value: float, deduct=False, mult=1) -> str:
    kind = lab.get("kind")
    sign = "-" if deduct else ""
    rep = f" x{mult}" if mult and mult != 1 else ""
    if kind == "linear":
        s = f"{sign}{value:.2f} LF ({ft_in(value)}){rep}"
        if lab.get("height_ft"):
            s += f" -> {sign}{value * lab['height_ft'] * (mult or 1):.1f} wall SF @ {ft_in(lab['height_ft'])}"
        return s
    if kind == "area":
        return f"{sign}{value:.1f} SF{rep}"
    return f"{sign}{value:g} EA{rep}"


def prepare_points(sh: Sheet, page: int, raw_pts, kind: str, snap: bool, tol: float, square: bool):
    pts = [P(p) for p in raw_pts]
    moved = []
    if snap and sh.is_pdf and kind != "count":
        out = []
        for p in pts:
            q, d = sh.snap(page, p, tol)
            out.append(q)
            moved.append(None if d is None else round(d, 2))
        pts = out
    if square and kind != "count":
        for i in range(1, len(pts)):
            dx, dy = pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]
            if abs(dy) and abs(dy) <= min(abs(dx) * 0.035, 1.5):
                pts[i] = (pts[i][0], pts[i - 1][1])
            elif abs(dx) and abs(dx) <= min(abs(dy) * 0.035, 1.5):
                pts[i] = (pts[i - 1][0], pts[i][1])
    return [{"x": round(p[0], 2), "y": round(p[1], 2)} for p in pts], moved


_session_activity: list[tuple[int, int]] = []  # (project_id, activity_id) logged by this server


def bulk(pid: int, body: dict, summary: str, did=None, page=None, action="edit"):
    body = dict(body, author=AUTHOR, summary=f"{AGENT}: {summary}"[:300], action=action, drawing_id=did, page=page)
    out = api("POST", f"/api/projects/{pid}/takeoff/bulk", body)
    if out.get("activity_id"):
        _session_activity.append((pid, int(out["activity_id"])))
    return out


# ---------------------------------------------------------------- Tracer status (the app's "Tracer is marking" banner)
_run = {"pid": None, "state": None, "marks": {}}  # last project worked on, its state, marks added per project this run
_names_cache: dict[int, tuple[float, dict]] = {}


def sheet_label(pid: int, did, page) -> str:
    if not (did and page):
        return ""
    try:
        at, names = _names_cache.get(pid, (0.0, {}))
        if time.time() - at > 60 or (int(did), int(page)) not in names:
            names = sheet_names(pid)
            _names_cache[pid] = (time.time(), names)
        num, title = names.get((int(did), int(page)), ("", ""))
    except Exception:
        num, title = "", ""
    return f"{num} {title}".strip() if num else (title or f"Page {page}")


def report(pid, message: str, did=None, page=None, state="working"):
    """Tells the app what Tracer is doing. Best effort: never fails or slows a tool (older APIs lack the route)."""
    if not pid:
        return
    pid = int(pid)
    _run["pid"], _run["state"] = pid, state
    body = {"project_id": pid, "agent": AGENT, "state": state, "message": message[:200],
            "drawing_id": int(did) if did else None, "page": int(page) if page else None,
            "sheet": sheet_label(pid, did, page), "marks_added": _run["marks"].get(pid, 0)}
    try:
        api("POST", "/api/ai/status", body, timeout=3)
    except Exception:
        pass


def _context(name: str, a: dict):
    """(project_id, drawing_id, page, message) for a tool call, before it runs."""
    did, page = a.get("drawing_id"), a.get("page") or (a.get("pages") or [None])[0]
    pid = a.get("project_id")
    if not pid and did:
        try:
            pid = drawing_project(int(did))
        except Exception:
            pid = None
    pid = pid or _run["pid"]
    n = len(a.get("marks") or a.get("changes") or a.get("mark_ids") or [])
    msg = {
        "add_drawing": "Uploading a drawing set",
        "list_sheets": "Looking through the sheet list",
        "find_text": f"Searching the drawings for \u201c{str(a.get('text', ''))[:40]}\u201d",
        "view_sheet": "Zooming in to read details" if a.get("region") else "Reading the sheet",
        "read_text": "Reading notes and dimensions",
        "read_linework": "Reading the wall linework",
        "set_scale": "Calibrating the scale" if a.get("calibrate") else "Setting the scale",
        "add_viewport": "Adding a viewport scale",
        "measure": "Checking a dimension",
        "list_labels": "Reviewing labels",
        "create_label": f"Creating label {str(a.get('name', ''))[:60]}",
        "update_label": "Updating a label",
        "add_marks": f"Previewing {n} mark{'s' if n != 1 else ''}" if a.get("dry_run") else f"Marking {n} item{'s' if n != 1 else ''}",
        "list_marks": "Reviewing marks",
        "edit_marks": f"Adjusting {n} mark{'s' if n != 1 else ''}",
        "delete_marks": f"Removing {n} mark{'s' if n != 1 else ''}",
        "undo": "Redoing a step" if a.get("redo") else "Undoing a step",
        "takeoff_summary": "Totalling the takeoff",
        "export_takeoff_excel": "Exporting the takeoff to Excel",
    }.get(name)
    return pid, did, page, msg


def t_finish_marking(a):
    pid = a.get("project_id") or _run["pid"]
    if not pid:
        raise ToolError("Give project_id (nothing was marked in this session)")
    pid = int(pid)
    n = _run["marks"].get(pid, 0)
    msg = a.get("summary") or (f"{n} mark{'s' if n != 1 else ''} added - ready for review" if n else "Takeoff ready for review")
    report(pid, str(msg), state="done")
    _run["marks"].pop(pid, None)
    return {"ok": True, "project_id": pid, "marks_added": n, "shown": msg}


# ---------------------------------------------------------------- tools
def t_list_projects(a):
    rows = api("GET", "/api/projects")
    return [{"project_id": p["id"], "name": p["name"], "client": p.get("client", ""), "location": p.get("location", ""),
             "bid_due": p.get("bid_due", ""), "status": p.get("status", "")} for p in rows]


def t_create_project(a):
    need(a, "name")
    p = api("POST", "/api/projects", {"name": a["name"], "client": a.get("client", ""), "location": a.get("location", ""),
                                       "bid_due": a.get("bid_due", "")})
    return {"project_id": p["id"], "name": p["name"]}


def t_add_drawing(a):
    need(a, "project_id", "file_path")
    path = Path(a["file_path"]).expanduser()
    if not path.is_file():
        raise ToolError(f"No file at {path}")
    data = path.read_bytes()
    mime = mimetypes.guess_type(path.name)[0] or "application/octet-stream"
    if mime not in ("application/pdf", "image/png", "image/jpeg"):
        raise ToolError("Drawings must be PDF, PNG or JPG")
    bnd = "----nexus" + uuid.uuid4().hex
    safe = path.name.replace('"', "'")
    body = (f"--{bnd}\r\nContent-Disposition: form-data; name=\"files\"; filename=\"{safe}\"\r\nContent-Type: {mime}\r\n\r\n").encode() \
        + data + f"\r\n--{bnd}--\r\n".encode()
    pid = int(a["project_id"])
    before = {d["id"] for d in api("GET", f"/api/projects/{pid}/drawings")}
    rows = api("POST", f"/api/projects/{pid}/drawings", data=body, ctype=f"multipart/form-data; boundary={bnd}")
    new = [d for d in rows if d["id"] not in before]
    if not new:
        raise ToolError("The upload did not create a drawing")
    d = new[-1]
    _drawing_rows[int(d["id"])] = d
    sh = sheet(int(d["id"]))
    api("PATCH", f"/api/drawings/{d['id']}", {"page_count": sh.pages})
    found = detect_sheets(sh) if sh.is_pdf else []
    if found:
        api("POST", f"/api/drawings/{d['id']}/pages/detected", found)
    return {"drawing_id": d["id"], "filename": d["filename"], "pages": sh.pages,
            "sheets_named": sum(1 for f in found if f["sheet_number"]), "titles_found": sum(1 for f in found if f["title"]),
            "next": "list_sheets to see them"}


def t_list_sheets(a):
    need(a, "project_id")
    pid = int(a["project_id"])
    names = sheet_names(pid)
    pages = api("GET", f"/api/projects/{pid}/pages")
    counts = {(int(c["drawing_id"]), int(c["page"])): c["n"] for c in pages["counts"]}
    scaled = {(int(s["drawing_id"]), int(s["page"])): s["label"] for s in pages["scaled"]}
    q = str(a.get("search", "")).lower().strip()
    out = []
    for d in api("GET", f"/api/projects/{pid}/drawings"):
        _drawing_rows[int(d["id"])] = d
        n_pages = int(d.get("page_count") or 0) or sheet(int(d["id"])).pages
        sheets = []
        for n in range(1, n_pages + 1):
            num, title = names.get((int(d["id"]), n), ("", ""))
            if q and q not in f"{num} {title}".lower():
                continue
            row = {"page": n, "sheet": num, "title": title}
            if (int(d["id"]), n) in scaled:
                row["scale"] = scaled[(int(d["id"]), n)]
            if counts.get((int(d["id"]), n)):
                row["marks"] = counts[(int(d["id"]), n)]
            sheets.append(row)
        out.append({"drawing_id": d["id"], "file": d["filename"], "pages": n_pages, "sheets": sheets})
    return out


def t_find_text(a):
    need(a, "drawing_id", "text")
    sh = sheet(int(a["drawing_id"]))
    if not sh.is_pdf:
        raise ToolError("Text search works on PDF drawings only")
    q = str(a["text"])
    pages = a.get("pages") or list(range(1, sh.pages + 1))
    hits = []
    limit = int(a.get("limit", 60))
    for n in pages:
        pg = sh.page(int(n))
        m = pg.rotation_matrix
        for r in pg.search_for(q):
            rr = r * m
            hits.append({"page": int(n), "box": [round(rr.x0, 1), round(rr.y0, 1), round(rr.x1, 1), round(rr.y1, 1)]})
            if len(hits) >= limit:
                return {"hits": hits, "note": f"stopped at {limit} hits"}
    return {"hits": hits}


def t_view_sheet(a):
    need(a, "drawing_id", "page")
    did, page = int(a["drawing_id"]), int(a["page"])
    pid = drawing_project(did)
    img, info = draw_sheet(pid, did, page, a.get("region"), int(a.get("max_px", 1500)), a.get("grid", "auto"),
                           a.get("marks", "all"), a.get("highlight"))
    pd = page_data(pid, did, page)
    s = pd.get("scale")
    num, title = sheet_names(pid).get((did, page), ("", ""))
    info.update({"sheet": num, "title": title, "scale": (s or {}).get("label") or (None if not s else f"{s['ft_per_unit']} ft/unit"),
                 "viewports": [{"rect": v["rect"], "scale": v.get("label")} for v in pd.get("viewports") or []]})
    if s and info["grid_step"]:
        info["grid_step_feet"] = round(info["grid_step"] * s["ft_per_unit"], 3)
    info["how_to_read"] = ("Blue grid labels are page units (x along the top, y down the left). Use them as mark coordinates. "
                           "Coloured lines/areas are existing marks with their #id.")
    if a.get("save_to"):
        img.save(a["save_to"])
        info["saved_to"] = a["save_to"]
    return [info, img]


def t_read_text(a):
    need(a, "drawing_id", "page")
    sh = sheet(int(a["drawing_id"]))
    page = int(a["page"])
    region = a.get("region")
    lines = [l for l in text_lines(sh, page) if not region or in_rect(_centre(l), region)]
    lines.sort(key=lambda l: (l["vertical"], round(l["y0"] / 4), l["x0"]))
    limit = int(a.get("limit", 400))
    out = []
    for l in lines[:limit]:
        r = {"text": l["text"], "box": [round(l["x0"], 1), round(l["y0"], 1), round(l["x1"], 1), round(l["y1"], 1)]}
        if l["vertical"]:
            r["vertical"] = True
        out.append(r)
    res = {"lines": out}
    if len(lines) > limit:
        res["note"] = f"{len(lines) - limit} more lines; narrow the region"
    if not sh.is_pdf:
        res["note"] = "Image drawings have no text layer; read them from view_sheet"
    elif not lines:
        res["note"] = "No text layer here: this text is drawn as lines (common in CAD plots). Read it from view_sheet, zoomed in."
    return res


def t_read_linework(a):
    need(a, "drawing_id", "page", "region")
    sh = sheet(int(a["drawing_id"]))
    page = int(a["page"])
    region = [float(v) for v in a["region"]]
    min_len = float(a.get("min_length", 12))
    orient = a.get("orientation", "hv")
    segs, _, _ = sh.segments(page)
    H, V, O = {}, {}, []
    rx0, ry0, rx1, ry1 = min(region[0], region[2]), min(region[1], region[3]), max(region[0], region[2]), max(region[1], region[3])
    for p, q in segs:
        if max(p[0], q[0]) < rx0 or min(p[0], q[0]) > rx1 or max(p[1], q[1]) < ry0 or min(p[1], q[1]) > ry1:
            continue
        dx, dy = q[0] - p[0], q[1] - p[1]
        if abs(dy) <= 0.3:
            y = round((p[1] + q[1]) / 2, 1)
            H.setdefault(y, []).append(sorted((p[0], q[0])))
        elif abs(dx) <= 0.3:
            x = round((p[0] + q[0]) / 2, 1)
            V.setdefault(x, []).append(sorted((p[1], q[1])))
        elif orient == "all":
            O.append((p, q))

    def merge(spans):
        spans.sort()
        out = [list(spans[0])]
        for s, e in spans[1:]:
            if s <= out[-1][1] + 0.6:
                out[-1][1] = max(out[-1][1], e)
            else:
                out.append([s, e])
        return out

    rows = []
    if "h" in orient or orient == "all":
        for y, sp in H.items():
            for s, e in merge(sp):
                if e - s >= min_len:
                    rows.append({"dir": "H", "from": [round(s, 1), y], "to": [round(e, 1), y], "length": round(e - s, 1)})
    if "v" in orient or orient == "all":
        for x, sp in V.items():
            for s, e in merge(sp):
                if e - s >= min_len:
                    rows.append({"dir": "V", "from": [x, round(s, 1)], "to": [x, round(e, 1)], "length": round(e - s, 1)})
    for p, q in O:
        L = math.hypot(q[0] - p[0], q[1] - p[1])
        if L >= min_len:
            rows.append({"dir": "A", "from": [round(p[0], 1), round(p[1], 1)], "to": [round(q[0], 1), round(q[1], 1)], "length": round(L, 1)})
    rows.sort(key=lambda r: -r["length"])
    limit = int(a.get("limit", 250))
    pid = drawing_project(int(a["drawing_id"]))
    s = page_data(pid, int(a["drawing_id"]), page).get("scale")
    if s:
        for r in rows[:limit]:
            r["feet"] = round(r["length"] * s["ft_per_unit"], 2)
    res = {"segments": rows[:limit], "total_found": len(rows)}
    if len(rows) > limit:
        res["note"] = "Only the longest are listed; narrow the region or raise min_length"
    return res


def t_set_scale(a):
    need(a, "drawing_id")
    did = int(a["drawing_id"])
    pages = a.get("pages") or ([a["page"]] if a.get("page") else None)
    if not pages:
        raise ToolError("Give 'page' or 'pages'")
    if a.get("scale"):
        fpu, label = parse_scale(a["scale"])
    elif a.get("calibrate"):
        c = a["calibrate"]
        p1, p2 = P(c["p1"]), P(c["p2"])
        d = math.hypot(p2[0] - p1[0], p2[1] - p1[1])
        if d < 1:
            raise ToolError("The two calibration points are too close")
        real = parse_length(c["distance"], "distance")
        fpu, label = real / d, f"calibrated {ft_in(real)}"
    elif a.get("ft_per_unit"):
        fpu, label = float(a["ft_per_unit"]), str(a.get("label", ""))
    else:
        raise ToolError("Give 'scale' (e.g. 1/8\" = 1'-0\"), 'calibrate' or 'ft_per_unit'")
    done = []
    for n in pages:
        api("PUT", f"/api/drawings/{did}/scales/{int(n)}", {"ft_per_unit": fpu, "label": a.get("label") or label})
        done.append(int(n))
    return {"pages": done, "label": a.get("label") or label, "ft_per_unit": fpu,
            "check": f"1 inch of paper = {ft_in(fpu * 72)}; 100 page units = {ft_in(fpu * 100)}. "
                     "Confirm with measure on a printed dimension."}


def t_add_viewport(a):
    need(a, "drawing_id", "page", "rect", "scale")
    fpu, label = parse_scale(a["scale"])
    v = api("POST", f"/api/drawings/{int(a['drawing_id'])}/viewports",
            {"page": int(a["page"]), "rect": [float(x) for x in a["rect"]], "ft_per_unit": fpu, "label": a.get("label") or label})
    return {"viewport_id": v["id"], "rect": v["rect"], "label": v["label"]}


def t_measure(a):
    need(a, "drawing_id", "page", "points")
    did, page = int(a["drawing_id"]), int(a["page"])
    pid = drawing_project(did)
    kind = a.get("kind", "linear")
    sh = sheet(did)
    pts, moved = prepare_points(sh, page, a["points"], kind, bool(a.get("snap", False)), float(a.get("snap_tolerance", 3)), False)
    pts = [P(p) for p in pts]
    sc = scale_at(page_data(pid, did, page), pts[0])
    out = {"points": [[round(p[0], 2), round(p[1], 2)] for p in pts], "page_units": round(poly_len(pts), 2)}
    if moved:
        out["snap_moved"] = moved
    if not sc:
        out["note"] = "This page has no scale yet (set_scale)"
        return out
    sx, sy, lab = sc
    out["scale"] = lab
    if kind == "area":
        out["area_sf"] = round(poly_area([(p[0] * sx, p[1] * sy) for p in pts]), 2)
        out["perimeter_lf"] = round(poly_len(pts + [pts[0]], sx, sy), 2)
    else:
        L = poly_len(pts, sx, sy)
        out["feet"] = round(L, 3)
        out["feet_inches"] = ft_in(L)
    return out


LABEL_FIELDS = ["name", "subject", "trade", "color", "waste_pct", "measure_by", "notes", "line_width", "line_style", "fill_opacity",
                "pitch_rise", "depth_in", "include_export", "marker", "marker_size"]


def label_body(a):
    b = {k: a[k] for k in LABEL_FIELDS if a.get(k) is not None}
    if a.get("height") is not None:
        b["height_ft"] = parse_length(a["height"], "height")
    return b


def t_list_labels(a):
    need(a, "project_id")
    out = []
    for c in api("GET", f"/api/projects/{int(a['project_id'])}/conditions"):
        r = {"label_id": c["id"], "subject": c.get("subject", ""), "name": c["name"], "kind": c["kind"], "marks": c.get("measurements", 0),
             "quantity": round(c.get("qty") or 0, 2), "unit": c.get("unit")}
        if c.get("height_ft"):
            r["height"] = ft_in(c["height_ft"])
        if c.get("report_unit") and c.get("report_unit") != c.get("unit"):
            r["reported"] = f"{round(c.get('report_qty') or 0, 1)} {c['report_unit']}"
        if c.get("locked"):
            r["locked"] = True
        out.append(r)
    return out


def t_create_label(a):
    need(a, "project_id", "name", "kind")
    if a["kind"] not in ("linear", "area", "count"):
        raise ToolError("kind must be linear, area or count")
    b = label_body(a)
    b["kind"] = a["kind"]
    r = api("POST", f"/api/projects/{int(a['project_id'])}/conditions", b)
    return {"label_id": r["id"], "name": a["name"], "kind": a["kind"], "height_ft": b.get("height_ft")}


def t_update_label(a):
    need(a, "label_id")
    b = label_body(a)
    if not b:
        raise ToolError("Nothing to change")
    b["author"] = AUTHOR
    api("PATCH", f"/api/conditions/{int(a['label_id'])}", b)
    return {"ok": True, "label_id": int(a["label_id"]), "changed": [k for k in b if k != "author"]}


def t_add_marks(a):
    need(a, "drawing_id", "page", "marks")
    did, page = int(a["drawing_id"]), int(a["page"])
    pid = drawing_project(did)
    sh = sheet(did)
    sh.page(page)
    labs = labels(pid)
    pd = page_data(pid, did, page)
    snap, tol, square = bool(a.get("snap", True)), float(a.get("snap_tolerance", 3)), bool(a.get("square", True))
    create, notes = [], []
    for i, m in enumerate(a["marks"]):
        cid = int(m.get("label_id") or 0)
        lab = labs.get(cid)
        if not lab:
            raise ToolError(f"Mark {i + 1}: label_id {m.get('label_id')} is not a label of project {pid} (list_labels)")
        kind = lab["kind"]
        if kind != "count" and not scale_at(pd, P(m["points"][0])):
            raise ToolError(f"Page {page} has no scale. Set it with set_scale before adding {kind} marks.")
        if kind == "area" and len(m["points"]) < 3:
            raise ToolError(f"Mark {i + 1}: an area needs at least 3 corners")
        if kind == "linear" and len(m["points"]) < 2:
            raise ToolError(f"Mark {i + 1}: a line needs at least 2 points")
        pts, moved = prepare_points(sh, page, m["points"], kind, snap, tol, square)
        row = {"drawing_id": did, "page": page, "condition_id": cid, "points": pts,
               "deduct": bool(m.get("deduct", False)), "multiplier": m.get("multiplier", 1),
               "name": m.get("name", ""), "notes": m.get("notes", "")}
        if m.get("holes"):
            row["holes"] = [[{"x": P(p)[0], "y": P(p)[1]} for p in h] for h in m["holes"]]
        create.append(row)
        far = [d for d in moved if d is not None and d > tol * 0.66]
        notes.append({"snapped": sum(1 for d in moved if d is not None), "of": len(moved), "big_moves": far} if moved else None)
    if a.get("dry_run"):
        prev = []
        for r, n in zip(create, notes):
            lab = labs[r["condition_id"]]
            pts = [P(p) for p in r["points"]]
            sx, sy, _ = scale_at(pd, pts[0]) or (0, 0, "")
            v = len(pts) if lab["kind"] == "count" else (poly_area([(p[0] * sx, p[1] * sy) for p in pts]) if lab["kind"] == "area" else poly_len(pts, sx, sy))
            prev.append({"label": lab["name"], "points": [[p[0], p[1]] for p in pts], "would_be": qty_text(lab, v, r["deduct"], r["multiplier"]), "snap": n})
        return {"dry_run": True, "marks": prev}
    summary = a.get("summary") or f"{len(create)} mark{'s' if len(create) != 1 else ''} on page {page}"
    out = bulk(pid, {"measurements": {"create": create}}, summary, did, page, "add")
    made = len(out["measurements"]["created"])
    _run["marks"][pid] = _run["marks"].get(pid, 0) + made
    names = sorted({labs[r["condition_id"]]["name"][:40] for r in create})
    report(pid, f"Added {made} mark{'s' if made != 1 else ''}: {', '.join(names)}", did, page)
    res = []
    for c, n in zip(out["measurements"]["created"], notes):
        lab = labs[int(c["condition_id"])]
        r = {"mark_id": c["id"], "label": lab["name"][:80], "quantity": qty_text(lab, c["value"], c.get("deduct"), c.get("multiplier", 1))}
        if n:
            r["snap"] = n
        res.append(r)
    return {"created": res, "activity_id": out.get("activity_id"), "tip": "Check them with view_sheet (they are drawn with their #id)."}


def t_list_marks(a):
    need(a, "project_id")
    pid = int(a["project_id"])
    q = f"?drawing_id={int(a['drawing_id'])}&page={int(a['page'])}" if a.get("drawing_id") and a.get("page") else ""
    labs = labels(pid)
    want = {int(x) for x in a.get("label_ids") or []}
    out = []
    for m in api("GET", f"/api/projects/{pid}/measurements{q}"):
        if want and int(m["condition_id"]) not in want:
            continue
        lab = labs.get(int(m["condition_id"]), {})
        r = {"mark_id": m["id"], "drawing_id": m["drawing_id"], "page": m["page"], "label_id": m["condition_id"],
             "label": lab.get("name", "")[:80], "quantity": qty_text(lab, m["value"], m.get("deduct"), m.get("multiplier", 1))}
        if m.get("notes"):
            r["notes"] = m["notes"]
        if a.get("with_points"):
            r["points"] = [[round(P(p)[0], 1), round(P(p)[1], 1)] for p in m["points"]]
        out.append(r)
    return out


def t_edit_marks(a):
    need(a, "project_id", "changes")
    pid = int(a["project_id"])
    ups = []
    for c in a["changes"]:
        u = {"id": int(c["mark_id"])}
        if c.get("points") is not None:
            u["points"] = [{"x": P(p)[0], "y": P(p)[1]} for p in c["points"]]
        if c.get("label_id") is not None:
            u["condition_id"] = int(c["label_id"])
        for k in ("deduct", "multiplier", "notes", "name"):
            if c.get(k) is not None:
                u[k] = c[k]
        ups.append(u)
    live = {int(m["id"]) for m in api("GET", f"/api/projects/{pid}/measurements")}
    missing = [u["id"] for u in ups if u["id"] not in live]
    if missing:
        raise ToolError(f"Not live marks of project {pid}: {missing} (list_marks shows the ids)")
    out = bulk(pid, {"measurements": {"update": ups}}, a.get("summary") or f"{len(ups)} mark(s) edited", action="edit")
    labs = labels(pid)
    return {"updated": [{"mark_id": m["id"], "quantity": qty_text(labs.get(int(m["condition_id"]), {}), m["value"], m.get("deduct"), m.get("multiplier", 1))}
                        for m in out["measurements"]["updated"]], "activity_id": out.get("activity_id")}


def t_delete_marks(a):
    need(a, "project_id", "mark_ids")
    pid = int(a["project_id"])
    ids = [int(x) for x in a["mark_ids"]]
    live = {int(m["id"]) for m in api("GET", f"/api/projects/{pid}/measurements")}
    if [x for x in ids if x not in live]:
        raise ToolError(f"Not live marks of project {pid}: {[x for x in ids if x not in live]} (list_marks shows the ids)")
    out = bulk(pid, {"measurements": {"remove": ids}}, a.get("summary") or f"{len(ids)} mark(s) deleted", action="delete")
    return {"deleted": ids, "activity_id": out.get("activity_id"), "note": "Deleted marks go to the Trash and can be undone."}


_undone: list[tuple[int, int]] = []


def t_undo(a):
    redo = bool(a.get("redo"))
    if a.get("activity_id"):
        aid = int(a["activity_id"])
    elif redo:
        if not _undone:
            raise ToolError("Nothing undone in this session to redo; give activity_id")
        pid, aid = _undone.pop()
        _session_activity.append((pid, aid))
    else:
        mine = [x for x in _session_activity if not a.get("project_id") or x[0] == int(a["project_id"])]
        if not mine:
            if not a.get("project_id"):
                raise ToolError(f"Nothing to undo from this session; give project_id to undo the last {AGENT} change")
            acts = [x for x in api("GET", f"/api/projects/{int(a['project_id'])}/activity?limit=200")
                    if not x["undone"] and str(x.get("summary", "")).startswith((f"{AGENT}:", "Claude (MCP)"))]
            if not acts:
                raise ToolError(f"No {AGENT} change to undo")
            aid = int(acts[0]["id"])
            _undone.append((int(a["project_id"]), aid))
        else:
            last = mine[-1]
            _session_activity.remove(last)
            _undone.append(last)
            aid = last[1]
    api("POST", f"/api/activity/{aid}/{'redo' if redo else 'undo'}", {"author": AUTHOR})
    return {"ok": True, "activity_id": aid, "done": "redo" if redo else "undo"}


def t_takeoff_summary(a):
    need(a, "project_id")
    groups: dict[str, list] = {}
    for c in api("GET", f"/api/projects/{int(a['project_id'])}/conditions"):
        line = f"[{c['id']}] {c['name']}: {round(c.get('qty') or 0, 2)} {c.get('unit')} ({c.get('measurements', 0)} marks)"
        if c.get("report_unit") and c.get("report_unit") != c.get("unit"):
            line += f" = {round(c.get('report_qty') or 0, 1)} {c['report_unit']}"
        groups.setdefault(c.get("subject") or "(no subject)", []).append(line)
    return groups


def t_export_excel(a):
    need(a, "project_id", "save_to")
    data = api("GET", f"/api/projects/{int(a['project_id'])}/takeoff.xlsx", raw=True)
    p = Path(a["save_to"]).expanduser()
    p.parent.mkdir(parents=True, exist_ok=True)
    p.write_bytes(data)
    return {"saved_to": str(p), "bytes": len(data)}


PT = {"type": "array", "items": {"type": "number"}, "minItems": 2, "maxItems": 2}
PTS = {"type": "array", "items": PT, "description": "[[x, y], ...] in page units"}
RECT = {"type": "array", "items": {"type": "number"}, "minItems": 4, "maxItems": 4, "description": "[x0, y0, x1, y1] in page units"}
INT = {"type": "integer"}
STR = {"type": "string"}
LABEL_PROPS = {
    "name": {"type": "string", "description": "Full label text, e.g. 'L1 - Exterior Wall Insulation - R-21 Batt - 2x6 @ 16\" o.c.'"},
    "subject": {"type": "string", "description": "Group heading, e.g. 'EXTERIOR WALLS - L1'"},
    "trade": STR, "color": {"type": "string", "description": "#rrggbb"},
    "height": {"description": "Wall height for linear labels (feet or 9'-1 1/8\"); turns LF into wall SF", "type": ["number", "string"]},
    "waste_pct": {"type": "number"}, "measure_by": {"type": "string", "description": "length | wall_area | area | sloped | volume | each"},
    "notes": STR, "pitch_rise": {"type": "number"}, "depth_in": {"type": "number"},
}


def tool(name, desc, props, required, fn):
    return {"name": name, "description": desc, "inputSchema": {"type": "object", "properties": props, "required": required}, "fn": fn}


TOOLS = [
    tool("list_projects", "List Nexus Estimate projects.", {}, [], t_list_projects),
    tool("create_project", "Create a project.", {"name": STR, "client": STR, "location": STR, "bid_due": {"type": "string", "description": "YYYY-MM-DD"}},
         ["name"], t_create_project),
    tool("add_drawing", "Upload a drawing set (PDF/PNG/JPG on this computer) to a project; sheet numbers are detected.",
         {"project_id": INT, "file_path": STR}, ["project_id", "file_path"], t_add_drawing),
    tool("list_sheets", "Drawings and pages of a project with sheet number, title, scale and mark count. 'search' filters by sheet number/title.",
         {"project_id": INT, "search": STR}, ["project_id"], t_list_sheets),
    tool("find_text", "Find text (e.g. 'FLOOR PLAN', 'PARTITION', a wall tag) on a drawing's pages; returns page and box.",
         {"drawing_id": INT, "text": STR, "pages": {"type": "array", "items": INT}, "limit": INT}, ["drawing_id", "text"], t_find_text),
    tool("view_sheet",
         "See a sheet (or a region of it) as an image with a coordinate grid in page units and existing marks drawn with their #id. "
         "Start with the whole sheet, then zoom into regions (smaller region = more detail) to read walls and corners precisely.",
         {"drawing_id": INT, "page": INT, "region": RECT, "max_px": {"type": "integer", "description": "longest side in pixels, 400-2400 (default 1500)"},
          "grid": {"description": "'auto', 'none' or a step in page units", "type": ["string", "number"]},
          "marks": {"description": "'all', 'none' or a list of label ids to draw", "type": ["string", "array"]},
          "highlight": {"type": "array", "items": INT, "description": "mark ids to draw thicker"},
          "save_to": {"type": "string", "description": "optional PNG path to also save the image"}},
         ["drawing_id", "page"], t_view_sheet),
    tool("read_text", "Text lines on a sheet or region with their boxes (dimensions, room names, wall tags, notes, schedules).",
         {"drawing_id": INT, "page": INT, "region": RECT, "limit": INT}, ["drawing_id", "page"], t_read_text),
    tool("read_linework",
         "Straight lines of the drawing in a region (merged, longest first) - wall faces show as long parallel H/V lines a wall-thickness apart. "
         "Use exact coordinates from here to trace walls.",
         {"drawing_id": INT, "page": INT, "region": RECT, "min_length": {"type": "number", "description": "page units, default 12"},
          "orientation": {"type": "string", "description": "'hv' (default), 'h', 'v' or 'all'"}, "limit": INT},
         ["drawing_id", "page", "region"], t_read_linework),
    tool("set_scale", "Set the scale of one or more pages: 'scale' like 1/8\" = 1'-0\", or 'calibrate' {p1, p2, distance} from a known dimension.",
         {"drawing_id": INT, "page": INT, "pages": {"type": "array", "items": INT}, "scale": STR,
          "calibrate": {"type": "object", "properties": {"p1": PT, "p2": PT, "distance": {"type": ["number", "string"]}}}, "label": STR},
         ["drawing_id"], t_set_scale),
    tool("add_viewport", "Give part of a sheet its own scale (an enlarged plan or detail drawn at a different scale).",
         {"drawing_id": INT, "page": INT, "rect": RECT, "scale": STR, "label": STR}, ["drawing_id", "page", "rect", "scale"], t_add_viewport),
    tool("measure", "Measure points without saving: length (feet) or area (SF) with the page scale. Use it to check the scale against a printed dimension.",
         {"drawing_id": INT, "page": INT, "points": PTS, "kind": {"type": "string", "description": "linear (default) or area"},
          "snap": {"type": "boolean"}, "snap_tolerance": {"type": "number"}}, ["drawing_id", "page", "points"], t_measure),
    tool("list_labels", "Labels (takeoff items) of a project with quantities.", {"project_id": INT}, ["project_id"], t_list_labels),
    tool("create_label", "Create a label: kind linear (walls, LF; give height for wall SF), area (ceilings/roofs, SF) or count (EA, e.g. door deducts).",
         dict({"project_id": INT, "kind": {"type": "string", "enum": ["linear", "area", "count"]}}, **LABEL_PROPS),
         ["project_id", "name", "kind"], t_create_label),
    tool("update_label", "Change a label's name, subject, height, colour, waste, notes...", dict({"label_id": INT}, **LABEL_PROPS),
         ["label_id"], t_update_label),
    tool("add_marks",
         "Add marks to a page in one undoable step. Each mark: {label_id, points [[x,y],...], deduct?, multiplier?, notes?, holes?}. "
         "Linear = polyline along the wall, area = polygon corners, count = one point per item. Points snap to the drawing's linework "
         "(snap_tolerance page units, default 3) and near-square runs are squared. dry_run previews quantities without saving.",
         {"drawing_id": INT, "page": INT, "summary": STR, "dry_run": {"type": "boolean"}, "snap": {"type": "boolean"},
          "snap_tolerance": {"type": "number"}, "square": {"type": "boolean"},
          "marks": {"type": "array", "items": {"type": "object", "properties": {
              "label_id": INT, "points": PTS, "deduct": {"type": "boolean"}, "multiplier": {"type": "number"}, "notes": STR, "name": STR,
              "holes": {"type": "array", "items": PTS}}, "required": ["label_id", "points"]}}},
         ["drawing_id", "page", "marks"], t_add_marks),
    tool("list_marks", "Marks of a project (optionally one page / some labels) with quantities; with_points adds coordinates.",
         {"project_id": INT, "drawing_id": INT, "page": INT, "label_ids": {"type": "array", "items": INT}, "with_points": {"type": "boolean"}},
         ["project_id"], t_list_marks),
    tool("edit_marks", "Change marks: new points, another label, deduct, multiplier, notes. One undoable step.",
         {"project_id": INT, "summary": STR, "changes": {"type": "array", "items": {"type": "object", "properties": {
             "mark_id": INT, "points": PTS, "label_id": INT, "deduct": {"type": "boolean"}, "multiplier": {"type": "number"}, "notes": STR, "name": STR},
             "required": ["mark_id"]}}}, ["project_id", "changes"], t_edit_marks),
    tool("delete_marks", "Delete marks (to the Trash; undoable).", {"project_id": INT, "mark_ids": {"type": "array", "items": INT}, "summary": STR},
         ["project_id", "mark_ids"], t_delete_marks),
    tool("undo", "Undo the last change made through this server (or a given activity_id); redo=true re-applies it.",
         {"project_id": INT, "activity_id": INT, "redo": {"type": "boolean"}}, [], t_undo),
    tool("takeoff_summary", "Quantities of every label grouped by subject.", {"project_id": INT}, ["project_id"], t_takeoff_summary),
    tool("export_takeoff_excel", "Save the project's takeoff Excel (same as the app's export) to a file.",
         {"project_id": INT, "save_to": STR}, ["project_id", "save_to"], t_export_excel),
    tool("finish_marking", "Call when the marking is finished: the app's banner switches from 'Tracer is marking' to 'Tracer finished' "
         "with this summary.", {"project_id": INT, "summary": STR}, [], t_finish_marking),
]
BY_NAME = {t["name"]: t for t in TOOLS}

INSTRUCTIONS = """Tracer - Nexus Estimate's AI takeoff assistant. Marks made here appear live in the app and in its undo history,
and the app shows a "Tracer is marking" banner while you work.
Workflow: list_projects -> list_sheets (find plans, sections, partition types) -> view_sheet whole sheet, then zoom regions ->
read_text / find_text for wall types, heights, notes -> set_scale (then measure a printed dimension to confirm) ->
create_label per scope item (linear walls with height, area ceilings/roofs, count deducts) -> trace with read_linework coordinates
and add_marks (dry_run first if unsure) -> view_sheet again to check every mark sits on the right wall -> takeoff_summary ->
finish_marking (tells the user in the app that you are done).
Coordinates: page units = PDF points of the sheet as shown, origin top-left, y down; the same as the view_sheet grid."""


# ---------------------------------------------------------------- MCP plumbing
PROTOCOLS = ["2025-06-18", "2025-03-26", "2024-11-05"]


def handle(msg: dict):
    method, mid = msg.get("method"), msg.get("id")
    if method == "initialize":
        want = (msg.get("params") or {}).get("protocolVersion")
        return {"protocolVersion": want if want in PROTOCOLS else PROTOCOLS[0],
                "capabilities": {"tools": {"listChanged": False}},
                "serverInfo": {"name": "tracer", "title": f"{AGENT} (Nexus Estimate)", "version": VERSION}, "instructions": INSTRUCTIONS}
    if method == "ping":
        return {}
    if method == "tools/list":
        return {"tools": [{k: v for k, v in t.items() if k != "fn"} for t in TOOLS]}
    if method == "tools/call":
        p = msg.get("params") or {}
        t = BY_NAME.get(p.get("name"))
        if not t:
            return {"content": [{"type": "text", "text": f"Unknown tool {p.get('name')}"}], "isError": True}
        args = p.get("arguments") or {}
        if t["name"] not in ("list_projects", "create_project", "finish_marking"):
            try:
                pid, did, page, msg = _context(t["name"], args)
                if msg:
                    report(pid, msg, did, page)
            except Exception:
                pass
        try:
            out = t["fn"](args)
        except ToolError as e:
            return {"content": [{"type": "text", "text": str(e)}], "isError": True}
        except Exception as e:
            log(traceback.format_exc())
            return {"content": [{"type": "text", "text": f"{type(e).__name__}: {e}"}], "isError": True}
        items = out if isinstance(out, list) and out and isinstance(out[-1], Image.Image) else [out]
        content = []
        for x in items:
            if isinstance(x, Image.Image):
                content.append({"type": "image", "data": png_b64(x), "mimeType": "image/png"})
            else:
                content.append({"type": "text", "text": json.dumps(x, indent=1, ensure_ascii=False)})
        return {"content": content}
    if mid is None:
        return None  # notification
    raise KeyError(method)


def main():
    out = sys.stdout.buffer
    log(f"{AGENT} MCP {VERSION} - API {API}, data {DATA_DIR}")
    for line in sys.stdin.buffer:
        line = line.strip()
        if not line:
            continue
        try:
            msg = json.loads(line)
        except json.JSONDecodeError:
            resp = {"jsonrpc": "2.0", "id": None, "error": {"code": -32700, "message": "Parse error"}}
        else:
            mid = msg.get("id")
            try:
                result = handle(msg)
                if mid is None:
                    continue
                resp = {"jsonrpc": "2.0", "id": mid, "result": result}
            except KeyError as e:
                if mid is None:
                    continue
                resp = {"jsonrpc": "2.0", "id": mid, "error": {"code": -32601, "message": f"Method not found: {e}"}}
            except Exception as e:
                log(traceback.format_exc())
                if mid is None:
                    continue
                resp = {"jsonrpc": "2.0", "id": mid, "error": {"code": -32603, "message": str(e)}}
        out.write(json.dumps(resp, ensure_ascii=False).encode("utf-8") + b"\n")
        out.flush()
    # Claude disconnected: don't leave the app saying "Tracer is marking".
    if _run["pid"] and _run["state"] == "working":
        n = _run["marks"].get(_run["pid"], 0)
        report(_run["pid"], f"Session ended - {n} mark{'s' if n != 1 else ''} added" if n else "Session ended", state="done")


if __name__ == "__main__":
    main()

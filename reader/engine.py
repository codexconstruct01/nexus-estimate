"""Reads schedules (tables) from drawing sheets and checks every cell.

1. The table grid comes from the ruled lines as drawn (found in the rendered sheet), so it also works when the lettering
   is drawn as lines and the PDF holds no text.
2. Every cell is read twice: the PDF's own text, and OCR of the picture. Cells where both agree are 'match'.
   Cells with no PDF text are read by different OCR models; they always need a person to confirm them.
3. A box without a ruled grid goes to Docling, and its cells are checked the same way.

Nothing here decides that a value is right on its own: the status says what was checked, and the app asks a person about
the rest.
"""
import re
import statistics
from dataclasses import dataclass, field

import cv2
import numpy as np
import pymupdf

from ocr import LineReader

DPI = 300
MAX_PX = 9000

_readers: dict[str, LineReader] = {}


def reader(name: str) -> LineReader:
    if name not in _readers:
        _readers[name] = LineReader(name)
    return _readers[name]


# ---------- sheets ----------
def open_page(path: str, page: int):
    """The page with its rotation baked in, so coordinates are the app's own: points, top-left origin, as shown."""
    doc = pymupdf.open(path)
    if not doc.is_pdf:
        doc = pymupdf.open("pdf", doc.convert_to_pdf())
    if not 1 <= page <= len(doc):
        raise ValueError(f"The drawing has {len(doc)} pages")
    p = doc[page - 1]
    if p.rotation:
        p.remove_rotation()
    return doc, p


def render(page, rect, dpi: int) -> tuple[np.ndarray, float]:
    """Grey picture of a region and its pixels per point."""
    z = min(dpi / 72, MAX_PX / max(rect.width, rect.height))
    pix = page.get_pixmap(matrix=pymupdf.Matrix(z, z), clip=rect, colorspace=pymupdf.csGRAY, alpha=False)
    return np.frombuffer(pix.samples, np.uint8).reshape(pix.height, pix.stride)[:, : pix.width].copy(), z


# ---------- ruled lines -> grid ----------
def _runs(mask: np.ndarray, length: int, horizontal: bool) -> np.ndarray:
    k = cv2.getStructuringElement(cv2.MORPH_RECT, (length, 1) if horizontal else (1, length))
    return cv2.morphologyEx(mask, cv2.MORPH_OPEN, k)


def line_masks(grey: np.ndarray, z: float, dark_below: int = 150):
    """Ruled lines, dark ones and light grey ones. Two passes, because next to grey row shading only the dark pass works."""
    (h1, v1), (h2, v2) = _line_masks(grey, z, dark_below), _line_masks(grey, z, 225)
    return h1 | h2, v1 | v2


def _line_masks(grey: np.ndarray, z: float, dark_below: int):
    dark = (grey < dark_below).astype(np.uint8)
    # Grey row shading is lighter than the rules, but bold text is not: the length limit removes it.
    h = _runs(dark, max(20, int(22 * z)), True)
    v = _runs(dark, max(12, int(7.5 * z)), False)
    # A rule is thin. Thick blobs (filled cells, bold titles) are not rules.
    t = max(3, int(3.2 * z))
    h &= 1 - cv2.morphologyEx(h, cv2.MORPH_OPEN, np.ones((t, 1), np.uint8))
    v &= 1 - cv2.morphologyEx(v, cv2.MORPH_OPEN, np.ones((1, t), np.uint8))
    return h, v


def _segments(mask: np.ndarray, horizontal: bool):
    """(position, start, end) of each line piece."""
    n, _, st, _ = cv2.connectedComponentsWithStats(mask, connectivity=8)
    out = []
    for x, y, w, h, _a in st[1:n]:
        out.append((y + h / 2, x, x + w) if horizontal else (x + w / 2, y, y + h))
    return out


def _cluster(values: list[float], tol: float) -> list[float]:
    groups: list[list[float]] = []
    for v in sorted(values):
        if groups and v - groups[-1][-1] <= tol:
            groups[-1].append(v)
        else:
            groups.append([v])
    return [statistics.fmean(g) for g in groups]


@dataclass
class Cell:
    r: int
    c: int
    rs: int
    cs: int
    box: tuple[float, float, float, float]  # pixels in the region picture
    pdf: str = ""
    ocr: list[tuple[str, float]] = field(default_factory=list)
    ink: bool = False
    group: int = 0  # cells whose drawn lettering is identical share a number
    shape: list = field(default_factory=list)


def find_grid(grey: np.ndarray, z: float, dark_below: int = 150):
    """Cells of the ruled table in the picture (merged cells included), or None when there is no grid."""
    hm, vm = line_masks(grey, z, dark_below)
    tol = max(2.0, 1.6 * z)
    hs = _segments(hm, True)
    if len(hs) < 2:
        return None
    ys = [s[0] for s in hs]

    def anchored(v):  # a vertical rule starts and ends on horizontal rules; the stem of a letter does not
        near = lambda q: any(abs(h[0] - q) <= 0.8 * tol and h[1] - 2 * tol <= v[0] <= h[2] + 2 * tol for h in hs)
        return near(v[1]) and near(v[2])

    # Long rules count even when they run on past the box; short ones must sit between two horizontal rules.
    vs = [v for v in _segments(vm, False) if v[2] - v[1] >= 0.25 * grey.shape[0] or anchored(v)]
    if len(vs) < 3:
        return None
    x0, x1 = min(v[0] for v in vs), max(v[0] for v in vs)
    hs = [h for h in hs if h[2] > x0 + tol and h[1] < x1 - tol]
    ys = [s[0] for s in hs]
    X, Y = _cluster([v[0] for v in vs], tol), _cluster(ys, tol)
    top, bottom = min(v[1] for v in vs), max(v[2] for v in vs)
    Y = [y for y in Y if top - 3 * tol <= y <= bottom + 3 * tol]
    if len(Y) < 3:
        return None
    # A column rule runs on through several rows; the letters of a title that touch a rule stay within one row.
    least = max(0.12 * (Y[-1] - Y[0]), 1.5 * statistics.median(b - a for a, b in zip(Y, Y[1:])))
    X = _cluster([v[0] for v in vs if v[2] - v[1] >= least], tol)
    if len(X) < 3 or len(Y) < 3:
        return None
    nr, nc = len(Y) - 1, len(X) - 1

    def covered(segs, pos, a, b, need):
        pad = min(2 * tol, (b - a) * 0.2)
        a, b = a + pad, b - pad
        got = 0.0
        for p, s, e in segs:
            if abs(p - pos) <= 1.5 * tol:
                got += max(0.0, min(e, b) - max(s, a))
        return got >= need * (b - a)

    parent = list(range(nr * nc))

    def root(i):
        while parent[i] != i:
            parent[i] = parent[parent[i]]
            i = parent[i]
        return i

    for r in range(nr):
        for c in range(nc):
            i = r * nc + c
            if c + 1 < nc and not covered(vs, X[c + 1], Y[r], Y[r + 1], 0.9):
                parent[root(i + 1)] = root(i)
            if r + 1 < nr and not covered(hs, Y[r + 1], X[c], X[c + 1], 0.6):
                parent[root(i + nc)] = root(i)
    comps: dict[int, list[tuple[int, int]]] = {}
    for r in range(nr):
        for c in range(nc):
            comps.setdefault(root(r * nc + c), []).append((r, c))
    cells = []
    for m in comps.values():
        r0, r1 = min(a for a, _ in m), max(a for a, _ in m)
        c0, c1 = min(b for _, b in m), max(b for _, b in m)
        if len(m) == (r1 - r0 + 1) * (c1 - c0 + 1):
            cells.append(Cell(r0, c0, r1 - r0 + 1, c1 - c0 + 1, (X[c0], Y[r0], X[c1 + 1], Y[r1 + 1])))
        else:  # not a rectangle: a broken rule somewhere. Keep the small cells, which a person can check.
            cells += [Cell(r, c, 1, 1, (X[c], Y[r], X[c + 1], Y[r + 1])) for r, c in m]
    cells.sort(key=lambda k: (k.r, k.c))
    return cells, nr, nc


def cut_edges(grey: np.ndarray, z: float, cells: list[Cell]) -> list[str]:
    """Sides where the table's rules run on to the edge of the box, so rows or columns may be missing."""
    hm, vm = line_masks(grey, z)
    H, W = grey.shape
    x0, y0 = min(c.box[0] for c in cells), min(c.box[1] for c in cells)
    x1, y1 = max(c.box[2] for c in cells), max(c.box[3] for c in cells)
    edge, past, tol = 3, 3 * z, 2 * z
    vs = [v for v in _segments(vm, False) if x0 - tol <= v[0] <= x1 + tol]
    hs = [h for h in _segments(hm, True) if y0 - tol <= h[0] <= y1 + tol]
    out = []
    if sum(v[2] >= H - edge and H - y1 > past for v in vs) >= 2:
        out.append("bottom")
    if sum(v[1] <= edge and y0 > past for v in vs) >= 2:
        out.append("top")
    if sum(h[2] >= W - edge and W - x1 > past for h in hs) >= 2:
        out.append("right")
    if sum(h[1] <= edge and x0 > past for h in hs) >= 2:
        out.append("left")
    return out


# ---------- text ----------
def region_chars(page, rect) -> list[dict]:
    out = []
    for b in page.get_text("rawdict", clip=rect)["blocks"]:
        for ln in b.get("lines", []):
            space = False
            for sp in ln["spans"]:
                for ch in sp["chars"]:
                    if not ch["c"].strip():
                        space = True  # the gap itself is unreliable: squeezed CAD text has characters that overlap
                        continue
                    x0, y0, x1, y1 = ch["bbox"]
                    out.append({"sp": space, "c": ch["c"], "x0": x0, "x1": x1, "y": ch["origin"][1], "cx": (x0 + x1) / 2, "cy": (y0 + y1) / 2, "size": sp["size"]})
                    space = False
    return out


def join_chars(chars: list[dict]) -> str:
    """Text of one cell from its characters, with stacked fractions put back together (a small 3 over a small 4 is 3/4)."""
    if not chars:
        return ""
    big = statistics.median(c["size"] for c in chars)
    small = [c for c in chars if c["c"].isdigit() and c["size"] < 0.8 * big]
    used: set[int] = set()
    for a in small:
        if id(a) in used:
            continue
        tops = [c for c in small if id(c) not in used and abs(c["y"] - a["y"]) < 0.2 * big and abs(c["cx"] - a["cx"]) < 1.2 * big]
        lows = [c for c in small if id(c) not in used and 0.2 * big <= c["y"] - a["y"] < 1.2 * big and abs(c["cx"] - a["cx"]) < 1.2 * big]
        if not lows:
            continue
        tops.sort(key=lambda c: c["x0"])
        lows.sort(key=lambda c: c["x0"])
        txt = "".join(c["c"] for c in tops) + "/" + "".join(c["c"] for c in lows)
        used |= {id(c) for c in tops + lows}
        base = max(c["y"] for c in lows)
        line_y = min((c["y"] for c in chars if id(c) not in used and c["size"] >= 0.8 * big), key=lambda y: abs(y - base), default=base)
        chars.append({"c": txt, "x0": min(c["x0"] for c in tops + lows), "x1": max(c["x1"] for c in tops + lows), "y": line_y, "size": big, "frac": True})
    chars = [c for c in chars if id(c) not in used]
    lines: list[list[dict]] = []
    for c in sorted(chars, key=lambda c: c["y"]):
        if lines and c["y"] - statistics.fmean(k["y"] for k in lines[-1]) < 0.45 * big:
            lines[-1].append(c)
        else:
            lines.append([c])
    out = []
    for ln in lines:
        ln.sort(key=lambda c: c["x0"])
        s, prev = "", None
        for c in ln:
            if prev is not None:
                gap = c["x0"] - prev["x1"]
                if c.get("sp") or gap > 0.16 * big or (c.get("frac") and s[-1:].isdigit()):
                    s += " "
            s += c["c"]
            prev = c
        out.append(s)
    # A cell that holds only a stacked fraction has no larger text to compare with: 3 over 4" is 3/4".
    if len(out) == 2 and (m := re.fullmatch(r"(\d{1,2})\n(2|4|8|16|32)(\D?)", "\n".join(out))) and int(m[1]) < int(m[2]):
        a, b = lines
        if min(k["x0"] for k in b) - big < statistics.fmean(k["cx"] for k in a) < max(k["x1"] for k in b) and b[0]["y"] - a[0]["y"] < 1.4 * big:
            return f"{m[1]}/{m[2]}{m[3]}"
    return "\n".join(out)


def text_lines(grey: np.ndarray, box, z: float) -> list[np.ndarray]:
    """Pictures of the text lines inside a cell, top to bottom."""
    m = max(2, int(round(0.9 * z)))
    x0, y0, x1, y1 = (int(round(v)) for v in box)
    g = grey[max(0, y0 + m) : max(0, y1 - m), max(0, x0 + m) : max(0, x1 - m)]
    if g.shape[0] < 6 or g.shape[1] < 6:
        return []
    back = int(np.median(g))
    ink = (g.astype(np.int16) < back - 70).astype(np.uint8)
    # What is left of the rules at the cell edge is not text.
    for e in (0, -1):
        if ink[:, e].mean() > 0.6:
            ink[:, e] = 0
        if ink[e].mean() > 0.6:
            ink[e] = 0
    rows = ink.sum(1) > 0
    bands, start = [], None
    for y, on in enumerate([*rows, False]):
        if on and start is None:
            start = y
        elif not on and start is not None:
            bands.append([start, y])
            start = None
    bands = [b for b in bands if ink[b[0] : b[1]].sum() >= 4]
    if not bands:
        return []
    tall = max(b[1] - b[0] for b in bands)
    merged: list[list[int]] = []
    for b in bands:
        small = b[1] - b[0] < 0.45 * tall
        if merged and (small or merged[-1][1] - merged[-1][0] < 0.45 * tall) and b[0] - merged[-1][1] < 0.3 * tall:
            merged[-1][1] = b[1]
        else:
            merged.append(b)
    out = []
    for a, b in merged:
        cols = np.flatnonzero(ink[a:b].sum(0))
        pad = max(2, int(0.18 * (b - a)))
        part = g[max(0, a - pad) : b + pad, max(0, cols[0] - 2 * pad) : cols[-1] + 2 * pad]
        # A white margin and white background: grey row shading confuses the reader.
        part = np.where(part.astype(np.int16) >= back - 25, 255, part).astype(np.uint8)
        # A lone dash is a wide, flat line; give it the height of normal text so it is not blown up.
        want = int(6.0 * z)
        if part.shape[0] < want:
            extra = want - part.shape[0]
            part = cv2.copyMakeBorder(part, extra // 2, extra - extra // 2, 0, 0, cv2.BORDER_CONSTANT, value=255)
        out.append(cv2.copyMakeBorder(part, 2, 2, 6, 6, cv2.BORDER_CONSTANT, value=255))
    return out


_SAME = str.maketrans({"×": "X", "Ø": "0", "⌀": "0", "–": "-", "—": "-", "‘": "'", "’": "'", "“": '"', "”": '"', "″": '"', "′": "'", "•": "", "·": ""})
_FRAC = {"½": "1/2", "¼": "1/4", "¾": "3/4", "⅛": "1/8", "⅜": "3/8", "⅝": "5/8", "⅞": "7/8"}


def norm(s: str) -> str:
    """What two readings must share to count as the same value. Letter case, quote styles and most spaces do not matter;
    every digit, letter and fraction bar does, and so does a space between digits: 1 1/2 is not 11/2."""
    for k, v in _FRAC.items():
        s = re.sub(rf"(?<=\d){k}", " " + v, s).replace(k, v)
    s = re.sub(r"(?<=\d)\s+(?=\d)", "_", s.strip())
    s = re.sub(r"\s+", "", s.translate(_SAME).upper()).replace("''", '"')
    return "" if re.fullmatch(r"[-.]*", s) else s


def judge(cell: Cell) -> dict:
    """Value and status of one cell.
    blank: nothing drawn. match: PDF text and OCR agree. differs: they do not. ocr: no PDF text, the OCR models agree.
    unsure: no PDF text and the models disagree."""
    texts = [t for t, _ in cell.ocr]
    pdf, n = cell.pdf, norm(cell.pdf)
    alts = []
    for t in texts:
        if norm(t) != n and t.strip() and t not in alts:
            alts.append(t)
    if pdf.strip():
        same = [t for t in texts if norm(t) == n]
        if same:
            # Some PDFs store words without spaces; the picture shows where they are.
            spaced = max(same, key=lambda t: len(t.split()))
            if len(spaced.split()) > 1.5 * len(pdf.split()):
                pdf = spaced
            return {"v": pdf, "s": "match", "alt": []}
        return {"v": pdf, "s": "differs", "alt": alts}
    if not cell.ink:
        return {"v": "", "s": "blank", "alt": []}
    if not texts:
        return {"v": "", "s": "unsure", "alt": []}
    votes: dict[str, list[int]] = {}
    for i, t in enumerate(texts):
        votes.setdefault(norm(t), []).append(i)
    best = max(votes.values(), key=lambda ix: (len(ix), max(cell.ocr[i][1] for i in ix)))
    v = texts[best[0]]
    agree = len(best) == len(texts) and len(texts) > 1
    return {"v": v, "s": "ocr" if agree else "unsure", "alt": [t for t in dict.fromkeys(texts) if norm(t) != norm(v)]}


def ocr_cells(grey, z, cells: list[Cell], models: list[str], only=None):
    jobs, where = [], []
    for i, c in enumerate(cells):
        if only is not None and i not in only:
            continue
        parts = text_lines(grey, c.box, z)
        c.ink = bool(parts)
        c.shape = parts
        for p in parts:
            jobs.append(p)
            where.append(i)
    for m in models:
        got: dict[int, list[tuple[str, float]]] = {}
        for i, res in zip(where, reader(m).read(jobs)):
            got.setdefault(i, []).append(res)
        for i, res in got.items():
            cells[i].ocr.append(("\n".join(t for t, _ in res if t), min(p for _, p in res)))


def _same_shape(a: np.ndarray, b: np.ndarray) -> bool:
    """True when two line pictures show the same drawing: every bit of ink in one lies within 1.5 px of ink in the other.
    At 300 dpi that is less than a decimal point or the bar of a 7, so different values do not pass."""
    if abs(a.shape[0] - b.shape[0]) > 3 or abs(a.shape[1] - b.shape[1]) > 3:
        return False

    def ink(g):
        m = (g < 130).astype(np.uint8)
        ys, xs = np.nonzero(m)
        return m[ys.min() : ys.max() + 1, xs.min() : xs.max() + 1] if len(ys) else None

    p, q = ink(a), ink(b)
    if p is None or q is None:
        return False
    h, w = max(p.shape[0], q.shape[0]) + 4, max(p.shape[1], q.shape[1]) + 4
    if abs(p.shape[0] - q.shape[0]) > 2 or abs(p.shape[1] - q.shape[1]) > 2:
        return False
    P = np.zeros((h, w), np.uint8)
    P[2 : 2 + p.shape[0], 2 : 2 + p.shape[1]] = p
    far_p = cv2.distanceTransform(1 - P, cv2.DIST_L2, 5)
    for dy in (2, 1, 3):
        for dx in (2, 1, 3):
            Q = np.zeros((h, w), np.uint8)
            Q[dy : dy + q.shape[0], dx : dx + q.shape[1]] = q[: h - dy, : w - dx]
            if far_p[Q > 0].max() <= 1.5 and cv2.distanceTransform(1 - Q, cv2.DIST_L2, 5)[P > 0].max() <= 1.5:
                return True
    return False


def group_cells(cells: list[Cell]):
    """Numbers the cells with identical drawn lettering, and lets the group's readings vote together."""
    groups: list[list[Cell]] = []
    for c in cells:
        if c.pdf.strip() or not c.shape:
            continue
        for g in groups:
            if len(g[0].shape) == len(c.shape) and all(_same_shape(a, b) for a, b in zip(g[0].shape, c.shape)):
                g.append(c)
                break
        else:
            groups.append([c])
    for n, g in enumerate(groups, 1):
        ocr = [o for c in g for o in c.ocr]
        for c in g:
            c.group, c.ocr = n, ocr


# ---------- table ----------
def header_rows(cells: list[Cell], nr: int, nc: int) -> tuple[int, int]:
    """(title rows, header rows) at the top of the table."""
    title = 0
    while title < nr - 1 and any(c.r == title and c.cs == nc for c in cells):
        title += 1
    r, spans = title, False
    while r < min(nr - 1, title + 4):
        row = [c for c in cells if c.r <= r < c.r + c.rs]
        if any(c.rs > 1 or c.cs > 1 for c in row):
            spans, r = True, r + 1
            # Stop once every merged header cell has ended.
            if all(c.r + c.rs <= r for c in row) and not any(c.cs > 1 for c in row):
                break
            continue
        break
    if not spans or any(c.cs > 1 for c in cells if c.r <= r - 1 < c.r + c.rs):
        r += 1
    return title, max(1, r - title)


def to_table(cells: list[Cell], nr: int, nc: int, z: float, rect, ruled: bool = True) -> dict:
    # Without rules there is no telling whether the first row is a heading, so it stays a row (the app can promote it).
    title_n, head_n = header_rows(cells, nr, nc) if ruled else (0, 0)
    title = " ".join(dict.fromkeys(judge(c)["v"].replace("\n", " ") for c in cells if c.r < title_n)).strip()
    names: list[list[str]] = [[] for _ in range(nc)]
    for c in cells:
        if title_n <= c.r < title_n + head_n:
            t = " ".join(judge(c)["v"].split())
            for k in range(c.c, c.c + c.cs):
                if t and t not in names[k]:
                    names[k].append(t)
    rows = [[None] * nc for _ in range(nr - title_n - head_n)]
    for c in cells:
        r = c.r - title_n - head_n
        if r < 0:
            continue
        j = judge(c)
        rows[r][c.c] = {
            **j, "cs": c.cs, "rs": c.rs, "g": c.group,
            "box": [round(rect.x0 + c.box[0] / z, 1), round(rect.y0 + c.box[1] / z, 1), round(rect.x0 + c.box[2] / z, 1), round(rect.y0 + c.box[3] / z, 1)],
        }
    covered = lambda: {"v": "", "s": "blank", "alt": [], "cs": 0, "rs": 0, "g": 0, "box": None}
    return {"title": title, "columns": [" - ".join(n) for n in names], "rows": [[c or covered() for c in row] for row in rows]}


def text_grid(chars: list[dict], rect, z: float):
    """Columns of a box without rules, from how its text lines up: ((cells, rows, columns), title, notes) or None.
    Lines with two or more pieces far apart are table rows; the other lines are notes."""
    chars = [c for c in chars if c["c"].strip()]
    if not chars:
        return None
    lines: list[list[dict]] = []
    for c in sorted(chars, key=lambda c: c["y"]):
        if lines and c["y"] - lines[-1][0]["y"] < 0.45 * c["size"]:
            lines[-1].append(c)
        else:
            lines.append([c])
    split = []
    for ln in lines:
        ln.sort(key=lambda c: c["x0"])
        segs = [[ln[0]]]
        for a, b in zip(ln, ln[1:]):
            # A bullet or "1." belongs to the text after it.
            mark = len(segs[-1]) <= 3 and not any(k.isalpha() for c in segs[-1] for k in c["c"]) and len(segs) == 1
            if b["x0"] - a["x1"] > 1.6 * a["size"] and not mark:
                segs.append([b])
            else:
                segs[-1].append(b)
        split.append(segs)
    table = [s for s in split if len(s) > 1]
    if len(table) < 2:
        return None
    # Columns are the bands of x that the pieces cover.
    bands: list[list[float]] = []
    for x0, x1 in sorted((s[0]["x0"], s[-1]["x1"]) for segs in table for s in segs):
        if bands and x0 <= bands[-1][1]:
            bands[-1][1] = max(bands[-1][1], x1)
        else:
            bands.append([x0, x1])
    if len(bands) < 2:
        return None
    cells = []
    for r, segs in enumerate(table):
        y0 = min(c["y"] - c["size"] for s in segs for c in s)
        y1 = max(c["y"] + 0.3 * c["size"] for s in segs for c in s)
        for k, (a, b) in enumerate(bands):
            cells.append(Cell(r, k, 1, 1, ((a - 2 - rect.x0) * z, (y0 - rect.y0) * z, (b + 2 - rect.x0) * z, (y1 - rect.y0) * z)))
    first = split.index(table[0])
    head = [join_chars([dict(c) for c in s[0]]) for s in split[:first]]
    rest = [join_chars([dict(c) for c in s[0]]) for s in split[first:] if len(s) == 1]
    return (cells, len(table), len(bands)), " ".join(head)[:200], "\n".join(rest)


_finder = None


def picture_pieces(grey: np.ndarray, rect, z: float) -> list[dict]:
    """Pieces of text in a picture and where they are, in the form text_grid takes. Only their places are used for the
    table: each cell is read again by the OCR models."""
    global _finder
    if _finder is None:
        from rapidocr import RapidOCR

        _finder = RapidOCR(params={"Global.log_level": "warning", "Global.max_side_len": 4000})
    k = min(1.0, 200 / 72 / z)
    pic = cv2.resize(grey, None, fx=k, fy=k, interpolation=cv2.INTER_AREA) if k < 1 else grey
    res = _finder(cv2.cvtColor(pic, cv2.COLOR_GRAY2BGR), use_cls=False)
    out = []
    for box, text in zip(res.boxes if res.boxes is not None else [], res.txts or []):
        x0, y0 = (np.min(box, 0) / (k * z)).tolist()
        x1, y1 = (np.max(box, 0) / (k * z)).tolist()
        size = 0.75 * (y1 - y0)  # the finder's boxes have a margin around the letters
        out.append({"c": text, "x0": rect.x0 + x0, "x1": rect.x0 + x1, "cx": rect.x0 + (x0 + x1) / 2, "cy": rect.y0 + (y0 + y1) / 2,
                    "y": rect.y0 + y1 - 0.2 * (y1 - y0), "size": size})
    return out


TEXT_MODELS = ["PP-OCRv6_rec_small"]
SECOND = ["en_PP-OCRv5_rec_mobile"]
DRAWN_MODELS = ["PP-OCRv6_rec_medium", "en_PP-OCRv5_rec_mobile"]


def read_region(path: str, page: int, box: list[float], docling=None) -> dict:
    """Reads the schedule inside box (x0, y0, x1, y1 in sheet points)."""
    _doc, p = open_page(path, page)
    rect = pymupdf.Rect(box).normalize() & p.rect
    if rect.is_empty or rect.width < 20 or rect.height < 15:
        raise ValueError("Draw a larger box around the schedule")
    grey, z = render(p, rect, DPI)
    grid = find_grid(grey, z)
    chars = region_chars(p, rect)
    notes, title, method = "", "", "grid"
    if grid is None:
        lined_up = text_grid(chars or picture_pieces(grey, rect, z), rect, z)
        if lined_up:
            grid, title, notes = lined_up
            method = "text" if chars else "picture"
        elif chars or docling is None:
            return {"method": "text", "title": "", "columns": [], "rows": [], "notes": join_chars([dict(c) for c in chars]), "has_text": bool(chars)}
        else:
            grid, notes = docling(grey, z)
            method = "docling"
        if grid is None:
            return {"method": "text", "title": "", "columns": [], "rows": [], "notes": join_chars([dict(c) for c in chars]) or notes, "has_text": bool(chars)}
    cells, nr, nc = grid
    for c in cells:
        x0, y0, x1, y1 = (rect.x0 + c.box[0] / z, rect.y0 + c.box[1] / z, rect.x0 + c.box[2] / z, rect.y0 + c.box[3] / z)
        c.pdf = join_chars([k for k in chars if x0 <= k["cx"] <= x1 and y0 <= k["cy"] <= y1])
    with_text = [i for i, c in enumerate(cells) if c.pdf.strip()]
    without = [i for i, c in enumerate(cells) if not c.pdf.strip()]
    ocr_cells(grey, z, cells, TEXT_MODELS, set(with_text))
    # A second, different model gets a say where the first reading does not match the PDF text.
    ocr_cells(grey, z, cells, SECOND, {i for i in with_text if judge(cells[i])["s"] == "differs"})
    ocr_cells(grey, z, cells, DRAWN_MODELS, set(without))
    group_cells(cells)
    table = to_table(cells, nr, nc, z, rect, method == "grid")
    cut = cut_edges(grey, z, cells) if method == "grid" else []
    return {"method": method, "cut": cut, "notes": notes, "has_text": bool(chars), **table, "title": table["title"] or title}


def _looks_like_table(pic: np.ndarray, grid) -> bool:
    """Details, elevations and plans have ruled lines too. In a table most cells hold something and are wider than tall."""
    cells, nr, nc = grid
    filled = wide = 0
    for c in cells:
        x0, y0, x1, y1 = (int(round(v)) for v in c.box)
        inner = pic[y0 + 3 : y1 - 2, x0 + 3 : x1 - 2]
        if inner.size:
            share = float((inner < int(np.median(inner)) - 60).mean())
            filled += 0.004 < share < 0.35
        wide += x1 - x0 > 0.9 * (y1 - y0)
    # Cells per grid square: a drawing's lines rarely cross cleanly, so its grid falls apart into merged scraps.
    return filled >= 0.45 * len(cells) and wide >= 0.6 * len(cells) and nc <= 45


def find_tables(path: str, page: int) -> list[dict]:
    """Boxes of the ruled tables on a sheet, with their title when the PDF has it as text."""
    _doc, p = open_page(path, page)
    grey, z = render(p, p.rect, 150)
    thin = 195  # at this size hairline rules come out light grey
    hm, vm = line_masks(grey, z, thin)
    join = cv2.dilate(hm | vm, np.ones((3, 3), np.uint8))
    n, _, st, _ = cv2.connectedComponentsWithStats(join, connectivity=8)
    found = []
    for x, y, w, h, _a in st[1:n]:
        if w / z < 90 or h / z < 40 or (w / z > 0.7 * p.rect.width and h / z > 0.7 * p.rect.height):
            continue
        pad = 3
        ya, xa = max(0, y - pad), max(0, x - pad)
        g = find_grid(grey[ya : y + h + pad, xa : x + w + pad], z, thin)
        if not g or g[1] < 3 or len(g[0]) < 9 or not _looks_like_table(grey[ya : y + h + pad, xa : x + w + pad], g):
            continue
        rect = pymupdf.Rect(x / z - 2, y / z - 2, (x + w) / z + 2, (y + h) / z + 2) & p.rect
        rows: dict[float, str] = {}
        lines = [ln for b in p.get_text("dict", clip=rect + (0, -30, 0, 0))["blocks"] for ln in b.get("lines", [])]
        for ln in lines:
            t = "".join(s["text"] for s in ln["spans"]).strip()
            if len(t) > 3 and ln["bbox"][1] < rect.y0 + max(40, rect.height * 0.2):
                rows[-max(s["size"] for s in ln["spans"])] = rows.get(-max(s["size"] for s in ln["spans"]), t)
        title = rows[min(rows)] if rows else ""
        found.append({"box": [round(v, 1) for v in rect], "rows": g[1], "cols": g[2], "title": title[:80]})
    found.sort(key=lambda f: -(f["box"][2] - f["box"][0]) * (f["box"][3] - f["box"][1]))
    keep: list[dict] = []
    for f in found:
        r = pymupdf.Rect(f["box"])
        if not any(pymupdf.Rect(k["box"]).contains(r) for k in keep):
            keep.append(f)
    named = [f for f in keep if len(re.sub(r"[^A-Za-z]", "", f["title"])) >= 5]
    return sorted(named or keep, key=lambda f: ("SCHEDULE" not in f["title"].upper(), f["box"][1], f["box"][0]))

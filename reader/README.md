# Schedule reader

Reads schedules (door, fixture, equipment, insulation...) from drawing sheets into tables, for the **Schedules** tab of a
project. `npm run dev` starts it with the app, on http://127.0.0.1:5175. It answers only on this computer and uploads nothing.

## How a value is checked

Every cell is read twice: from the PDF's own text, and by OCR from the picture of the sheet.

| Status | Meaning | Needs a person |
|---|---|---|
| `match` | PDF text and picture agree | No |
| `blank` | Nothing is drawn in the cell | No |
| `differs` | PDF text and picture do not agree | Yes |
| `ocr` | No PDF text (lettering drawn as lines); two OCR models agree | Yes |
| `unsure` | No PDF text, and the models do not agree | Yes |
| `ok` | Confirmed or typed by a person | Done |

Export and "Add to estimate" stay off until nothing needs a person. `match` is strong evidence, not proof: a value the
architect wrote wrong on the sheet still reads as a match.

Cells drawn exactly the same (within 1.5 px at 300 dpi) share a group, so confirming one confirms them all.

## How the table is found

1. Ruled lines in the rendered sheet (dark and light grey) give the grid, merged cells included.
2. No rules, but PDF text: columns come from how the text lines up.
3. No rules and no text (a scan or picture): the same, with the places of the text found by OCR.
4. If nothing lines up: Docling. It is slow and can mix rows up; its cells go through the same checks.

If the rules run on past the box that was drawn, the app warns that rows or columns may be missing.

## Files

- `engine.py` grid, text, checks. `ocr.py` OCR models. `server.py` the service and the `schedules` table in `data/nexus.db`.
- `start.mjs` launcher used by `npm run dev`; if the reader cannot start, the rest of the app still runs.

Settings: `NEXUS_OCR_DEVICE` (`gpu`, the default, or `cpu`), `READER_PORT`, `NEXUS_DATA_DIR`.

## Set up on another computer

From the project folder:

```powershell
uv venv .venv-docling --python 3.14
```
```powershell
uv pip install --python .venv-docling\Scripts\python.exe docling==2.158.0 pymupdf
```
```powershell
uv pip uninstall --python .venv-docling\Scripts\python.exe onnxruntime
```
```powershell
uv pip install --python .venv-docling\Scripts\python.exe --no-deps onnxruntime-directml==1.24.4
```

The last two commands swap in the Windows GPU version of the OCR runtime.

Then copy `reader/models` over, or download these three files into it from
`https://www.modelscope.cn/models/RapidAI/RapidOCR/resolve/v3.10.0/onnx/` (their SHA-256 sums are in
`rapidocr/default_models.yaml` inside the environment):

- `PP-OCRv6/rec/PP-OCRv6_rec_small.onnx`
- `PP-OCRv6/rec/PP-OCRv6_rec_medium.onnx`
- `PP-OCRv5/rec/en_PP-OCRv5_rec_mobile.onnx`

PyMuPDF is AGPL-3.0 (or commercial). That is fine for use on your own computers; check it before giving the app to others.

## Tested on 2026-12-13

Sample A and Sample B sets. "Agreed" means both readings were the same; these cells were not all compared with the sheet by eye.

| Schedule | Result |
|---|---|
| Plumbing fixtures (P0.1) | 195 of 198 cells agreed, 3 flagged, all with fractions |
| Equipment connections (E5.0) | 103 of 103 agreed |
| Lighting fixtures (E6.21) | 212 of 212 agreed |
| Insulation (M0.0, no rules) | 8 of 8 agreed; as a picture only, all 8 read correctly and wait for a person |
| Doors (A6.1, drawn lettering) | 247 cells compared with the sheet: 8 wrong, all 8 flagged `unsure` with the right value offered |

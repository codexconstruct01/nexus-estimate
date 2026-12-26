# Tracer - the AI takeoff assistant of Nexus Estimate

**Author: Rai Aoun**

Tracer is an MCP server that lets Claude read drawing sets and do takeoff marking in Nexus Estimate. Claude sees each sheet as an image with a
coordinate grid, reads its text and linework, sets scales, creates labels and draws marks. Every mark goes through the
Nexus Estimate API, so it appears live in the app, with its quantity, in the undo history and in the exports, exactly like
a mark drawn by hand.

`nexus_mcp.py` speaks the Model Context Protocol over stdio (no MCP SDK needed). Sheets are rendered and read with
PyMuPDF. Python was kept on purpose: PyMuPDF is the fastest and most accurate PDF engine available here with nothing to
download, and the time of a marking run goes into Claude's reasoning, not into this server.

## "Tracer is marking" banner

While Claude works through Tracer, the app shows a banner at the top of every screen: **Tracer is marking**, the
project, the sheet, what it is doing ("Reading the wall linework", "Added 3 marks: ..."), marks added and time running.
In that project's takeoff the banner has **Show sheet** (open the sheet Tracer is on) and **Follow** (keep the view on
whatever sheet Tracer moves to), and new marks appear at once instead of on the next 5-second sync. When Claude calls
`finish_marking` the banner turns to **Tracer finished marking** for 30 seconds. If Claude stops without it, the banner
goes after 2 minutes without news, or at once when Claude disconnects.

The status goes through the API (`POST /api/ai/status`, read with `GET /api/ai/status`, kept in memory only) and is best
effort: if it fails, marking carries on.

## Requirements

- Nexus Estimate running (`npm run dev`), API on `http://127.0.0.1:5174`
- Python 3.10+ with `pymupdf` and `pillow` (`python -m pip install pymupdf pillow`)

## Connect it to Claude

The app's **Connect Claude** page (sidebar, bottom) does this for you: **Check now** starts Tracer the way Claude does
and lists its tools; **Add to Claude Desktop** writes the `tracer` entry into Claude Desktop's settings (keeping the old
file as `.nexus-backup`). Quit Claude Desktop completely and open it again afterwards. If Claude Desktop is open while
you click Add, it may write its own copy back over the change; then quit it first, click Add, and open it.

**Claude Code / Claude desktop app (Code tab):** `.mcp.json` in the `nexus-estimate` folder (and in `Z:\SIOS Team`)
already registers it as `tracer`. Start a new session in that folder and approve the server when asked.
Its tools then appear as `mcp__tracer__…`.

**Claude Desktop (chat), by hand:** Settings, Developer, Edit Config opens the settings file. The Microsoft Store
build keeps it in `%LOCALAPPDATA%\Claude-Data\claude_<id>\claude_desktop_config.json`; the regular installer uses
`%APPDATA%\Claude\claude_desktop_config.json`. Add this and restart Claude Desktop:

```json
{
  "mcpServers": {
    "tracer": {
      "command": "python",
      "args": ["Z:/SIOS Team/nexus-estimate/mcp/nexus_mcp.py"],
      "env": { "NEXUS_API": "http://127.0.0.1:5174" }
    }
  }
}
```

Settings (environment variables): `NEXUS_API` (API address), `NEXUS_DATA_DIR` (folder holding `uploads/`, default
`../data`; drawings not found there are downloaded from the API), `NEXUS_AUTHOR` (name on marks and in the activity log,
default `Rai Aoun`), `TRACER_NAME` (assistant name in the banner and the activity log, default `Tracer`). Changes
made through the server show in the activity log as `Tracer: …`.

## Tools

| Tool | What it does |
|---|---|
| `list_projects`, `create_project` | Projects |
| `add_drawing` | Uploads a PDF / PNG / JPG from this computer; detects sheet numbers and titles |
| `list_sheets` | Pages with sheet number, title, scale and mark count; `search` filters |
| `find_text`, `read_text` | Text on the sheets with positions (CAD sheets often draw notes as lines; then read them from `view_sheet`) |
| `view_sheet` | Sheet or region as an image with a grid in page units and existing marks drawn with their `#id` |
| `read_linework` | Straight lines in a region, merged, longest first: exact wall faces to trace |
| `set_scale`, `add_viewport`, `measure` | Scale by text (`1/8" = 1'-0"`, `1" = 20'`, `1:100`) or by calibrating on a known dimension; viewports for areas at another scale; measure to check |
| `list_labels`, `create_label`, `update_label` | Labels: linear (LF, with height for wall SF), area (SF), count (EA) |
| `add_marks` | Many marks in one undoable step; snapping to linework, squaring, `dry_run` preview |
| `list_marks`, `edit_marks`, `delete_marks`, `undo` | Review and correct |
| `takeoff_summary`, `export_takeoff_excel` | Quantities by subject; the app's Excel export |
| `finish_marking` | Tells the user in the app that Tracer is done (the banner shows the summary) |

**Coordinates** are the app's own: PDF points (1/72 inch of paper) on the sheet as shown (rotation applied), origin
top-left, y down. The grid on `view_sheet` is labelled in these units.

## How Claude should work (also sent to Claude as the server's instructions)

1. `list_sheets` → find plans, sections, elevations, partition types.
2. `view_sheet` the whole sheet, then zoom into regions; read wall types, heights and notes.
3. `set_scale`, then `measure` a printed dimension to confirm it.
4. `create_label` for each scope item.
5. Trace with coordinates from `read_linework` → `add_marks` (use `dry_run` first).
6. `view_sheet` again and check that every mark sits on the right wall → `takeoff_summary`.
7. `finish_marking`.

## Testing

`test_client.py` drives the server over real stdio, the same way Claude does, and saves images to files:

```powershell
python mcp\test_client.py list
```
```powershell
python mcp\test_client.py view_sheet '{"drawing_id": 11, "page": 8}' --out $env:TEMP\nexus-mcp
```
```powershell
python mcp\test_client.py --batch calls.json --out $env:TEMP\nexus-mcp
```

In a batch, `["sleep", {"s": 5}]` pauses between calls so the banner can be watched in the app.

Tested on 2026-12-07 on a copy of the data (every tool, error cases, undo / redo, rotated Sample B sheets) and then on the
live app. Project "Sample Project (Insulation) - Claude MCP test" was marked entirely through this server:
exterior walls on A2.1 and roof areas on A2.4, at 3/16" = 1'-0" (checked against the printed 127'-8" and 25'-5 1/2"
dimensions). Compared with the existing blind takeoff (project 4): shop north wall 112.56 LF (same), shop roof
14,099.94 SF (same), shop east and west walls 253.79 LF vs 253.15, office wing walls 132.56 LF vs 132.43, office roof
1,992.7 SF vs 1,986.3.

Banner tested on 2026-12-07 on the live app: a scripted Tracer session on that project showed the banner on the
dashboard and in the takeoff (sheet A2.1, each step's message, Follow opening the sheet). The test mark appeared in the
takeoff within about 2 seconds, was removed again with `undo`, and `finish_marking` switched the banner to "finished".
The Rust and Node APIs gave identical replies on the status routes in 14 cases (bad input, type coercion, emoji
cutting, ordering).

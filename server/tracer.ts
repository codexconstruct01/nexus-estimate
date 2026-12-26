// Connect Claude to Tracer (mcp/nexus_mcp.py): setup status, a live check of the MCP server, and adding it to
// Claude Desktop's settings.
import type { Express, Request, Response, NextFunction } from 'express';
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';

const ROOT = process.cwd();
const MCP_FILE = path.join(ROOT, 'mcp', 'nexus_mcp.py');
const PROJECT_MCP = path.join(ROOT, '.mcp.json');
const START_ERR = "Could not start Python. Install Python 3.10 or newer and check that 'python' runs in a terminal.";
const CHECK_MS = 30_000;

type Check = { ok: boolean; server_name: string; version: string; tools: number; error: string };

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

/** Claude Desktop's settings file: the Store build keeps it under Claude-Data or its package folder. */
function desktopConfig(): string {
  const local = process.env.LOCALAPPDATA ?? '';
  if (local) {
    for (const [dir, rest, prefix] of [
      [path.join(local, 'Claude-Data'), [] as string[], 'claude'],
      [path.join(local, 'Packages'), ['LocalCache', 'Roaming', 'Claude'], 'Claude_'],
    ] as const) {
      let names: string[] = [];
      try { names = fs.readdirSync(dir).sort(); } catch { names = []; }
      for (const d of names) {
        if (!d.startsWith(prefix)) continue;
        const f = path.join(dir, d, ...rest, 'claude_desktop_config.json');
        if (fs.existsSync(f)) return f;
      }
    }
  }
  const roaming = process.env.APPDATA ?? '';
  return roaming ? path.join(roaming, 'Claude', 'claude_desktop_config.json') : '';
}

/** { data } or { error } — never throws. */
function readJson(file: string): { data?: unknown; error?: string } {
  let text: string;
  try { text = fs.readFileSync(file, 'utf8'); } catch { return { error: 'The file could not be read.' }; }
  if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
  try { return { data: JSON.parse(text) }; } catch { return { error: 'The file is not valid JSON.' }; }
}

const hasTracer = (data: unknown) => isObj(data) && isObj(data.mcpServers) && isObj(data.mcpServers.tracer);

function checkTracer(): Promise<Check> {
  return new Promise((resolve) => {
    const r: Check = { ok: false, server_name: '', version: '', tools: 0, error: '' };
    let out = '';
    let err = '';
    let done = false;
    const end = (error?: string) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      if (error !== undefined) { r.error = error; resolve(r); return; }
      for (const line of out.split('\n')) {
        let m: Record<string, unknown>;
        try { m = JSON.parse(line.trim()); } catch { continue; }
        if (!isObj(m) || !isObj(m.result)) continue;
        if (m.id === 1 && isObj(m.result.serverInfo)) {
          r.server_name = String(m.result.serverInfo.name ?? '');
          r.version = String(m.result.serverInfo.version ?? '');
        }
        if (m.id === 2 && Array.isArray(m.result.tools)) r.tools = m.result.tools.length;
      }
      r.ok = r.server_name !== '' && r.tools > 0;
      if (!r.ok) {
        const lines = err.split('\n').map((l) => l.trim()).filter(Boolean);
        r.error = lines.length ? lines[lines.length - 1].slice(0, 300) : 'Tracer stopped without answering.';
      }
      resolve(r);
    };
    const timer = setTimeout(() => { child?.kill(); end('Tracer did not answer within 30 seconds.'); }, CHECK_MS);
    let child: ReturnType<typeof spawn> | undefined;
    try {
      child = spawn('python', [MCP_FILE], {
        cwd: ROOT, windowsHide: true, env: { ...process.env, PYTHONUTF8: '1', PYTHONIOENCODING: 'utf-8' },
      });
    } catch { end(START_ERR); return; }
    child.on('error', () => end(START_ERR));
    child.stdout?.setEncoding('utf8').on('data', (d: string) => { out += d; });
    child.stderr?.setEncoding('utf8').on('data', (d: string) => { err += d; });
    child.on('close', () => end());
    child.stdin?.on('error', () => undefined);
    child.stdin?.end([
      { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'nexus-estimate-setup', version: '1' } } },
      { jsonrpc: '2.0', method: 'notifications/initialized' },
      { jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} },
    ].map((m) => JSON.stringify(m)).join('\n') + '\n');
  });
}

export function registerTracerRoutes(app: Express, port: number) {
  const entry = () => ({ command: 'python', args: [MCP_FILE.replace(/\\/g, '/')], env: { NEXUS_API: `http://127.0.0.1:${port}` } });

  app.get('/api/ai/setup', (_req: Request, res: Response) => {
    const project = fs.existsSync(PROJECT_MCP) ? readJson(PROJECT_MCP) : { error: 'Not found.' };
    const desk = desktopConfig();
    const found = desk !== '' && fs.existsSync(desk);
    const d = found ? readJson(desk) : {};
    res.json({
      mcp_file: MCP_FILE,
      mcp_file_found: fs.existsSync(MCP_FILE),
      server: entry(),
      claude_code: { config: PROJECT_MCP, registered: project.error === undefined && hasTracer(project.data) },
      claude_desktop: { config: desk, found, registered: d.error === undefined && hasTracer(d.data), error: d.error ?? '' },
    });
  });

  app.post('/api/ai/setup/check', (_req: Request, res: Response, next: NextFunction) => {
    checkTracer().then((r) => res.json(r)).catch(next);
  });

  app.post('/api/ai/setup/desktop', (_req: Request, res: Response) => {
    const file = desktopConfig();
    if (!file) { res.status(400).json({ error: "Could not find Claude Desktop's settings folder." }); return; }
    const exists = fs.existsSync(file);
    let data: Record<string, unknown> = {};
    if (exists) {
      const r = readJson(file);
      if (r.error !== undefined || !isObj(r.data)) {
        res.status(400).json({ error: "Claude Desktop's settings file is not valid JSON, so it was left unchanged." });
        return;
      }
      data = r.data;
    }
    const servers = isObj(data.mcpServers) ? data.mcpServers : {};
    servers.tracer = entry();
    data.mcpServers = servers;
    const backup = exists ? `${file}.nexus-backup` : '';
    try {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      if (exists) fs.copyFileSync(file, backup);
      fs.writeFileSync(file, JSON.stringify(data, null, 2));
    } catch {
      res.status(500).json({ error: "Claude Desktop's settings file could not be written." });
      return;
    }
    res.json({ ok: true, config: file, backup });
  });
}

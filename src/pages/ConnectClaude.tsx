import { useState } from 'react';
import { api } from '../api';
import { useAsync } from '../useAsync';
import { useAiStatus } from '../Tracer';

interface Setup {
  mcp_file: string;
  mcp_file_found: boolean;
  server: { command: string; args: string[]; env: Record<string, string> };
  claude_code: { config: string; registered: boolean };
  claude_desktop: { config: string; found: boolean; registered: boolean; error: string };
}
interface Check { ok: boolean; server_name: string; version: string; tools: number; error: string }

function Copy({ text, label = 'Copy' }: { text: string; label?: string }) {
  const [done, setDone] = useState(false);
  return (
    <button className="btn sm" onClick={() => void navigator.clipboard.writeText(text).then(() => { setDone(true); setTimeout(() => setDone(false), 1500); })}>
      {done ? 'Copied' : label}
    </button>
  );
}

function Snippet({ text }: { text: string }) {
  return (
    <div className="snippet">
      <pre>{text}</pre>
      <Copy text={text} />
    </div>
  );
}

function State({ ok, yes, no }: { ok: boolean | null; yes: string; no: string }) {
  if (ok === null) return <span className="badge">Not checked</span>;
  return <span className={`badge ${ok ? 'ok' : 'warn'}`}>{ok ? yes : no}</span>;
}

export default function ConnectClaude() {
  const { data: setup, error, reload } = useAsync(() => api<Setup>('/ai/setup'), []);
  const ai = useAiStatus(4000);
  const [check, setCheck] = useState<Check | null>(null);
  const [checking, setChecking] = useState(false);
  const [adding, setAdding] = useState(false);
  const [added, setAdded] = useState<{ config: string; backup: string } | null>(null);
  const [addErr, setAddErr] = useState('');

  const runCheck = async () => {
    setChecking(true);
    try { setCheck(await api<Check>('/ai/setup/check', { method: 'POST' })); }
    catch (e) { setCheck({ ok: false, server_name: '', version: '', tools: 0, error: (e as Error).message }); }
    finally { setChecking(false); }
  };
  const addDesktop = async () => {
    setAdding(true); setAddErr('');
    try { setAdded(await api<{ config: string; backup: string }>('/ai/setup/desktop', { method: 'POST' })); void reload(); }
    catch (e) { setAddErr((e as Error).message); }
    finally { setAdding(false); }
  };

  const desktopJson = setup ? JSON.stringify({ mcpServers: { tracer: setup.server } }, null, 2) : '';
  const cliCmd = setup ? `claude mcp add tracer --env NEXUS_API=${setup.server.env.NEXUS_API} -- python "${setup.server.args[0]}"` : '';
  const projectDir = setup ? setup.claude_code.config.replace(/[\\/]\.mcp\.json$/, '') : '';
  const working = ai.items.filter((s) => s.state === 'working');

  return (
    <>
      <div className="page-head">
        <div>
          <h1>Connect Claude</h1>
          <p>Tracer lets Claude read your drawing sets and mark takeoffs in this app. Set it up once, then ask Claude to do the marking.</p>
        </div>
      </div>
      {error && <div className="error">{error}</div>}

      <div className="card connect">
        <div className="connect-row">
          <div>
            <b>Tracer server</b>
            <span className="muted small">
              {check?.ok ? `${check.server_name} ${check.version} answered with ${check.tools} tools.` : check ? check.error : 'Starts Tracer the way Claude does and checks that it answers.'}
            </span>
          </div>
          <State ok={check ? check.ok : null} yes="Working" no="Not working" />
          <button className="btn" disabled={checking} onClick={() => void runCheck()}>{checking ? 'Checking…' : 'Check now'}</button>
        </div>
        <div className="connect-row">
          <div>
            <b>Claude Desktop</b>
            <span className="muted small">
              {added
                ? 'Added. Quit Claude Desktop completely (tray icon, Quit) and open it again. If this still says Not added after that, quit Claude Desktop first, click Add, then open it.'
                : setup?.claude_desktop.error
                  ? `${setup.claude_desktop.config}: ${setup.claude_desktop.error}`
                  : setup?.claude_desktop.found ? setup.claude_desktop.config : 'Claude Desktop settings were not found on this computer.'}
            </span>
            {addErr && <span className="small" style={{ color: 'var(--danger)' }}>{addErr}</span>}
            {added?.backup && <span className="muted small">Previous settings saved as {added.backup}</span>}
          </div>
          <State ok={setup ? setup.claude_desktop.registered : null} yes="Added" no="Not added" />
          <button className={`btn${setup?.claude_desktop.registered ? '' : ' primary'}`} disabled={!setup || adding} onClick={() => void addDesktop()}>
            {adding ? 'Adding…' : setup?.claude_desktop.registered ? 'Update' : 'Add to Claude Desktop'}
          </button>
        </div>
        <div className="connect-row">
          <div>
            <b>Claude Code</b>
            <span className="muted small">{setup ? setup.claude_code.config : ''}</span>
          </div>
          <State ok={setup ? setup.claude_code.registered : null} yes="Registered" no="Not registered" />
          <span />
        </div>
        <div className="connect-row">
          <div>
            <b>Activity</b>
            <span className="muted small">
              {working.length ? working.map((s) => `${s.agent} is working on ${s.project_name || `project ${s.project_id}`}${s.sheet ? `, ${s.sheet}` : ''}`).join('; ') : 'Nothing in the last 2 minutes.'}
            </span>
          </div>
          <span className={`badge${working.length ? ' accent' : ''}`}>{working.length ? 'Marking' : 'Idle'}</span>
          <span />
        </div>
      </div>

      <div className="connect-cols">
        <section className="card card-pad connect-how">
          <h2>Claude Desktop</h2>
          <ol>
            <li>Click <b>Add to Claude Desktop</b> above. To do it by hand instead, open Claude Desktop, go to Settings, Developer, Edit Config, and add:
              <Snippet text={desktopJson} />
            </li>
            <li>Quit Claude Desktop completely and open it again. <b>tracer</b> then shows in the chat's tools menu.</li>
            <li>Keep this app running while Claude works; marks appear here as they are made.</li>
          </ol>
        </section>
        <section className="card card-pad connect-how">
          <h2>Claude Code</h2>
          <ol>
            <li>Start a session in <code>{projectDir}</code> (Claude desktop app, Code tab, or <code>claude</code> in a terminal). Its <code>.mcp.json</code> already lists Tracer; approve it when asked.</li>
            <li>To use Tracer from any folder, add it once:
              <Snippet text={cliCmd} />
            </li>
            <li>Tools then appear as <code>mcp__tracer__…</code>.</li>
          </ol>
        </section>
      </div>

      <section className="card card-pad connect-how">
        <h2>Ask for a takeoff</h2>
        <p className="muted small">Name the project, the sheets and the scope. Tracer reads the sheets, sets scales, creates labels and draws the marks; check them here when it is done.</p>
        <Snippet text={'Use Tracer. In the project "Sample Office Renovation", read the partition types, set the scale on the first-floor plan of building 1154 and mark the interior sound-batt walls. Check every mark on the sheet before you finish.'} />
        <h2 style={{ marginTop: 16 }}>Requirements</h2>
        <ul>
          <li>This app running (<code>npm run dev</code>).</li>
          <li>Python 3.10 or newer with PyMuPDF and Pillow: <Snippet text="python -m pip install pymupdf pillow" /></li>
          <li>Tracer: <code>{setup?.mcp_file}</code>{setup && !setup.mcp_file_found && <span className="badge danger" style={{ marginLeft: 6 }}>Missing</span>}</li>
        </ul>
      </section>
    </>
  );
}

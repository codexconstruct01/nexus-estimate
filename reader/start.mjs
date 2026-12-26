// Starts the schedule reader next to the app. `npm run dev` stops everything when one part exits, so this launcher
// stays alive when the reader cannot run: the rest of the app works without it.
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const python = fileURLToPath(new URL('../.venv-docling/Scripts/python.exe', import.meta.url));
const server = fileURLToPath(new URL('server.py', import.meta.url));
const idle = (why) => { console.log(`Schedules are off: ${why} See reader/README.md.`); setInterval(() => {}, 1 << 30); };

if (!existsSync(python)) idle('the Python environment .venv-docling is missing.');
else {
  const child = spawn(python, ['-X', 'utf8', server], { stdio: 'inherit', windowsHide: true });
  child.on('error', (e) => idle(`the reader could not start (${e.message}).`));
  child.on('exit', (code) => idle(`the reader stopped (code ${code}).`));
  for (const s of ['SIGINT', 'SIGTERM']) process.on(s, () => { child.kill(); process.exit(0); });
  process.on('exit', () => child.kill());
}

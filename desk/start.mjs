// Starts the desk next to the app. `npm run dev` stops everything when one part exits, so this launcher stays alive:
// if the desk stops, takeoff and estimating go on and the desk is started again, up to five times.
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const server = fileURLToPath(new URL('server.js', import.meta.url));
let child; let tries = 0;
function start() {
  const began = Date.now();
  child = spawn(process.execPath, ['--no-warnings', server], { stdio: 'inherit', windowsHide: true });
  child.on('exit', (code) => {
    if (Date.now() - began > 60_000) tries = 0;
    if (++tries <= 5) { console.log(`The desk stopped (code ${code}). Starting it again in 3 seconds.`); setTimeout(start, 3000); }
    else { console.log('The desk keeps stopping, so supplier quotes and the job tabs are off. Restart Nexus to try again.'); setInterval(() => {}, 1 << 30); }
  });
}
start();
for (const s of ['SIGINT', 'SIGTERM']) process.on(s, () => { child.removeAllListeners('exit'); child.kill(); process.exit(0); });
process.on('exit', () => child.kill());

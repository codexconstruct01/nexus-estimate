import net from 'node:net';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// The four parts can be moved to other ports, for example to run a second copy next to the first.
const port = (name: string, fallback: number) => Number(process.env[name] ?? fallback);

/** True when something on this computer already answers on the port. */
const taken = (p: number) => Promise.all(['127.0.0.1', '::1'].map((host) => new Promise<boolean>((done) => {
  const s = net.connect({ port: p, host, timeout: 500 });
  const end = (v: boolean) => { s.destroy(); done(v); };
  s.on('connect', () => end(true)).on('error', () => end(false)).on('timeout', () => end(false));
}))).then((r) => r.includes(true));

export default defineConfig(async () => {
  // Another program on 5173 would leave two apps answering the same address, so Nexus moves to 5180.
  // Vite's own next choice, 5174, is the API's port. Remembered, so a config reload does not move it again.
  process.env.WEB_PORT ??= (await taken(5173)) ? '5180' : '5173';
  return {
  plugins: [react()],
  // Z: is a mapped network share whose remote name contains a space; Vite's realpath mapping mangles it.
  resolve: { preserveSymlinks: true },
  // Inline config so Vite does not search parent folders for PostCSS settings.
  css: { postcss: {} },
  // Only scan the app's own page; by default Vite scans every .html file, including those in third_party.
  optimizeDeps: { entries: ['index.html'] },
  server: {
    port: port('WEB_PORT', 5173),
    strictPort: true,
    // The project lives on a network drive where native file watching is unreliable.
    watch: { usePolling: true, interval: 400, ignored: ['**/third_party/**', '**/.venv-docling/**'] },
    // The schedule reader (reader/server.py) and the desk (desk/server.js) are services of their own; longer paths come first.
    proxy: {
      // Growth's own addresses; it runs inside the desk.
      '/api/w/': `http://127.0.0.1:${port('DESK_PORT', 5176)}`, '/api/auth/': `http://127.0.0.1:${port('DESK_PORT', 5176)}`, '/api/outreach/': `http://127.0.0.1:${port('DESK_PORT', 5176)}`, '/api/docs': `http://127.0.0.1:${port('DESK_PORT', 5176)}`,
      '/api/schedules': 'http://127.0.0.1:5175',
      '/api/desk': `http://127.0.0.1:${port('DESK_PORT', 5176)}`,
      '/api': `http://127.0.0.1:${port('API_PORT', 5174)}`,
    },
  },
  };
});

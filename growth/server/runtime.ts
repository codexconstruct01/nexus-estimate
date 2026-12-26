// Background runtime shared by the web process (inline mode) and the standalone worker: registers every job
// handler (by importing the services), then starts the queue worker, scheduler and recurring system ticks.
import { config } from './config.ts';
import { startWorker, stopWorker, setGroupLimit } from './lib/queue.ts';
import { startScheduler, stopScheduler } from './lib/scheduler.ts';
import { enableDbRelay, startDbRelayTail } from './lib/events.ts';
import { startDevMailSink, stopDevMailSink } from './lib/mailer.ts';
import { registerSystemTicks } from './services/system.ts';
import { startOutreachWorkers, stopOutreachWorkers } from './outreach/workers.js';
import { prepareOutreach, outreachDown } from './outreach/move.js';
import './services/index.ts';

export async function startRuntime(opts: { worker: boolean; scheduler: boolean; relay?: 'publish' | 'tail' | null; mailSink?: boolean }) {
  // Every process comes through here before it serves or works on anything.
  prepareOutreach();
  if (opts.relay === 'publish') enableDbRelay();
  if (opts.relay === 'tail' || (!opts.worker && opts.relay === undefined)) startDbRelayTail();
  if (opts.mailSink !== false && !config.mail.host) await startDevMailSink().catch((e) => console.error('[mail] dev sink failed to start:', e.message));
  if (opts.worker) {
    // One provider never monopolizes the worker pool.
    setGroupLimit('provider:', Math.max(2, Math.ceil(config.workerConcurrency / 2)));
    startWorker({ concurrency: config.workerConcurrency });
  }
  if (opts.scheduler) {
    registerSystemTicks();
    startScheduler();
  }
  // Exactly one process runs these (the worker when it is separate): unlike Loam's scheduler they have no dedupe across
  // processes, so two would double-send.
  if (opts.worker && opts.scheduler && !outreachDown()) startOutreachWorkers();
}

export async function stopRuntime() {
  stopScheduler();
  await stopOutreachWorkers();
  await stopWorker();
  await stopDevMailSink();
}

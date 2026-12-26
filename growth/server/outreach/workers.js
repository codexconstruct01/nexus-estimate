// Outreach's background work: the lead-finder seed, campaign sending, the IMAP poller and warm-up. Started and stopped
// by Loam's runtime. Every loop runs through guarded(): a failure in one is logged and the next tick runs as usual.
import { config } from './config.js';
import { tick } from './engine/scheduler.js';
import { pollAll } from './engine/imap.js';
import { warmupTick } from './engine/warmup.js';
import { closeTransports } from './lib/mailer.js';

const timers = [];
const inFlight = new Set();

/** Wraps a job so it can never reject or throw into a timer, and so stop can wait for it. */
export function guarded(name, fn) {
  return () => {
    const job = Promise.resolve().then(() => fn()).catch((e) => console.error(`[outreach] ${name} failed:`, e)).finally(() => inFlight.delete(job));
    inFlight.add(job);
    return job;
  };
}

export function startOutreachWorkers() {
  if (!config.workers || timers.length) return;
  const scheduler = guarded('scheduler', tick);
  const poller = guarded('imap', pollAll);
  const warmup = guarded('warm-up', warmupTick);
  timers.push(setInterval(scheduler, config.schedulerIntervalMs), setInterval(poller, config.imapIntervalMs), setInterval(warmup, config.warmupIntervalMs));
  timers.push(setTimeout(() => { scheduler(); warmup(); }, 3000));
  for (const t of timers) t.unref();
}

const WAIT_ON_STOP_MS = 10_000;

export async function stopOutreachWorkers() {
  for (const t of timers.splice(0)) clearTimeout(t);
  await Promise.race([Promise.allSettled([...inFlight]), new Promise((r) => setTimeout(r, WAIT_ON_STOP_MS).unref())]);
  closeTransports();
}

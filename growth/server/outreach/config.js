// Outreach (UpscaleLeads) settings. It runs inside Loam, so the port, host and public URL are Loam's.
import path from 'node:path';
import fs from 'node:fs';
import crypto from 'node:crypto';
import { ROOT, config as loam } from '../config.ts';

// Only where the data move reads the pre-merge upscale-leads.db and secret.key from. Outreach's data is in Loam's now.
export const legacyDataDir = path.resolve(ROOT, process.env.UL_DATA_DIR || loam.dataDir);

// Secret used to encrypt mailbox passwords at rest. Generated once per install, and read late on purpose: until the
// data move has carried the old key over, generating one here would strand every encrypted password.
const secretFile = path.join(loam.dataDir, 'secret.key');
let secret;
function loadSecret() {
  if (process.env.UL_SECRET) return process.env.UL_SECRET;
  if (!fs.existsSync(secretFile)) fs.writeFileSync(secretFile, crypto.randomBytes(32).toString('hex'));
  return fs.readFileSync(secretFile, 'utf8').trim();
}

export const config = {
  // Public base URL used in tracking pixels, click links and unsubscribe links.
  publicUrl: `${loam.publicUrl.replace(/\/$/, '')}/outreach`,
  secretFile,
  get secret() { return (secret ??= loadSecret()); },
  aiModel: process.env.UL_AI_MODEL || 'claude-opus-5-5',
  aiEnabled: Boolean(process.env.ANTHROPIC_API_KEY || process.env.ANTHROPIC_AUTH_TOKEN),
  // Background loops can be turned off for tests.
  workers: process.env.UL_WORKERS !== '0',
  schedulerIntervalMs: Number(process.env.UL_SCHEDULER_MS || 30_000),
  imapIntervalMs: Number(process.env.UL_IMAP_MS || 120_000),
  warmupIntervalMs: Number(process.env.UL_WARMUP_MS || 15 * 60_000),
  twilio: {
    accountSid: process.env.TWILIO_ACCOUNT_SID,
    authToken: process.env.TWILIO_AUTH_TOKEN,
    fromNumber: process.env.TWILIO_FROM_NUMBER,
  },
};

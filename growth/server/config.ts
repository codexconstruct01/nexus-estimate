// Runtime configuration. Values come from the environment (optionally a .env file in the project root).
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const envFile = path.join(ROOT, process.env.LOAM_ENV_FILE ?? '.env');
if (fs.existsSync(envFile) && !process.env.LOAM_SKIP_ENV_FILE) process.loadEnvFile(envFile);

function str(name: string, fallback = ''): string {
  const v = process.env[name];
  return v === undefined || v === '' ? fallback : v;
}
function num(name: string, fallback: number): number {
  const v = Number(process.env[name]);
  return Number.isFinite(v) && process.env[name] !== '' && process.env[name] !== undefined ? v : fallback;
}
function bool(name: string, fallback: boolean): boolean {
  const v = process.env[name];
  if (v === undefined || v === '') return fallback;
  return ['1', 'true', 'yes', 'on'].includes(v.toLowerCase());
}

const dataDir = path.resolve(ROOT, str('LOAM_DATA_DIR', '.data'));

export const config = {
  env: str('NODE_ENV', 'development'),
  isProd: str('NODE_ENV', 'development') === 'production',
  // Interface to listen on; unset keeps Node's default (all interfaces).
  host: str('HOST'),
  port: num('PORT', 4100),
  publicUrl: str('LOAM_PUBLIC_URL', `http://localhost:${num('PORT', 4100)}`),
  dataDir,
  dbPath: path.resolve(ROOT, str('LOAM_DB_PATH', path.join(dataDir, 'loam.db'))),
  filesDir: path.join(dataDir, 'files'),
  backupsDir: path.join(dataDir, 'backups'),
  masterKey: str('LOAM_MASTER_KEY'),
  sessionDays: num('LOAM_SESSION_DAYS', 14),
  // Worker: 'inline' runs the job worker inside the web process; 'off' expects `npm run worker` separately.
  workerMode: str('LOAM_WORKER_MODE', 'inline') as 'inline' | 'off',
  workerConcurrency: num('LOAM_WORKER_CONCURRENCY', 8),
  schedulerEnabled: bool('LOAM_SCHEDULER', true),
  allowPrivateFetch: bool('LOAM_ALLOW_PRIVATE_FETCH', false),
  // Sent in the User-Agent of public-data requests; SEC EDGAR requires a real contact. Set this in production.
  contactEmail: str('LOAM_CONTACT_EMAIL', 'loam-research@example.org'),
  signupMode: str('LOAM_SIGNUP_MODE', 'open') as 'open' | 'invite_only',
  requireEmailVerification: bool('LOAM_REQUIRE_EMAIL_VERIFICATION', false),
  mail: {
    // System mail (verification, resets, invites). Without SMTP_HOST, mail goes to the local dev mail sink.
    host: str('SMTP_HOST'),
    port: num('SMTP_PORT', 587),
    secure: bool('SMTP_SECURE', false),
    user: str('SMTP_USER'),
    pass: str('SMTP_PASS'),
    from: str('MAIL_FROM', 'Loam <no-reply@localhost>'),
    devSinkPort: num('LOAM_DEV_SMTP_PORT', 2526),
    devSinkEnabled: bool('LOAM_DEV_SMTP', true),
  },
  oauth: {
    google: { clientId: str('GOOGLE_CLIENT_ID'), clientSecret: str('GOOGLE_CLIENT_SECRET') },
    microsoft: { clientId: str('MICROSOFT_CLIENT_ID'), clientSecret: str('MICROSOFT_CLIENT_SECRET'), tenant: str('MICROSOFT_TENANT', 'common') },
    github: { clientId: str('GITHUB_CLIENT_ID'), clientSecret: str('GITHUB_CLIENT_SECRET') },
    hubspot: { clientId: str('HUBSPOT_CLIENT_ID'), clientSecret: str('HUBSPOT_CLIENT_SECRET') },
    salesforce: { clientId: str('SALESFORCE_CLIENT_ID'), clientSecret: str('SALESFORCE_CLIENT_SECRET'), loginUrl: str('SALESFORCE_LOGIN_URL', 'https://login.salesforce.com') },
  },
  stripe: {
    secretKey: str('STRIPE_SECRET_KEY'),
    webhookSecret: str('STRIPE_WEBHOOK_SECRET'),
    prices: {
      pro: str('STRIPE_PRICE_PRO'),
      team: str('STRIPE_PRICE_TEAM'),
      topup1000: str('STRIPE_PRICE_TOPUP_1000'),
    },
  },
  ai: {
    defaultProvider: str('LOAM_AI_PROVIDER', 'anthropic'),
    anthropicModel: str('LOAM_ANTHROPIC_MODEL', 'claude-opus-5-5'),
    openaiModel: str('LOAM_OPENAI_MODEL', 'gpt-5'),
    googleModel: str('LOAM_GOOGLE_MODEL', 'gemini-2.5-pro'),
    // Override base URLs (e.g. an egress proxy). Deliberately not ANTHROPIC_BASE_URL/OPENAI_BASE_URL: those are often set
    // by developer tools on the host and must not redirect workspace API keys.
    anthropicBaseUrl: str('LOAM_ANTHROPIC_BASE_URL', 'https://api.anthropic.com'),
    openaiBaseUrl: str('LOAM_OPENAI_BASE_URL', 'https://api.openai.com/v1'),
    googleBaseUrl: str('LOAM_GOOGLE_AI_BASE_URL', 'https://generativelanguage.googleapis.com/v1beta'),
  },
  // SIOS single sign-on. Each feature is off while its variable is unset.
  sios: {
    serviceKey: str('SIOS_SERVICE_KEY'),
    proxyKey: str('SIOS_PROXY_KEY'),
    ownerEmail: str('SIOS_OWNER_EMAIL').trim().toLowerCase(),
  },
  creditConfirmThreshold: num('LOAM_CREDIT_CONFIRM_THRESHOLD', 100),
  rateLimitPerMinute: num('LOAM_API_RATE_LIMIT', 600),
};

// Operator-level ("platform") provider keys. When set, workspaces without their own key use these and are charged
// data credits. Workspace-supplied keys (BYOK) are stored encrypted in the credentials table instead.
export function platformKey(providerId: string): string | undefined {
  const name = `${providerId.toUpperCase().replace(/[^A-Z0-9]/g, '_')}_API_KEY`;
  const v = process.env[name];
  return v ? v : undefined;
}

for (const dir of [config.dataDir, config.filesDir, config.backupsDir]) fs.mkdirSync(dir, { recursive: true });

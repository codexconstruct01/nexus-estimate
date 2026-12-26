// Secrets at rest (AES-256-GCM), password hashing (scrypt), and token helpers.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { config } from '../config.ts';

let masterKey: Buffer | null = null;

// The master key comes from LOAM_MASTER_KEY (base64, 32 bytes). In development a key file is generated under
// the data directory on first use so credentials survive restarts; production must set the env var.
function key(): Buffer {
  if (masterKey) return masterKey;
  if (config.masterKey) {
    masterKey = Buffer.from(config.masterKey, 'base64');
  } else {
    if (config.isProd) throw new Error('LOAM_MASTER_KEY must be set in production');
    const file = path.join(config.dataDir, 'master.key');
    if (!fs.existsSync(file)) fs.writeFileSync(file, crypto.randomBytes(32).toString('base64'), { mode: 0o600 });
    masterKey = Buffer.from(fs.readFileSync(file, 'utf8').trim(), 'base64');
  }
  if (masterKey.length !== 32) throw new Error('LOAM_MASTER_KEY must decode to 32 bytes');
  return masterKey;
}

export function encryptJson(value: unknown): string {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key(), iv);
  const enc = Buffer.concat([cipher.update(JSON.stringify(value), 'utf8'), cipher.final()]);
  return ['v1', iv.toString('base64'), cipher.getAuthTag().toString('base64'), enc.toString('base64')].join('.');
}

export function decryptJson<T = any>(blob: string): T {
  const [v, iv, tag, data] = blob.split('.');
  if (v !== 'v1') throw new Error('Unknown secret format');
  const decipher = crypto.createDecipheriv('aes-256-gcm', key(), Buffer.from(iv, 'base64'));
  decipher.setAuthTag(Buffer.from(tag, 'base64'));
  const dec = Buffer.concat([decipher.update(Buffer.from(data, 'base64')), decipher.final()]);
  return JSON.parse(dec.toString('utf8')) as T;
}

export function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16);
  const hash = crypto.scryptSync(password, salt, 64, { N: 16384, r: 8, p: 1 });
  return `scrypt$16384$${salt.toString('base64')}$${hash.toString('base64')}`;
}

export function verifyPassword(password: string, stored: string | null | undefined): boolean {
  if (!stored) return false;
  const [alg, n, salt, hash] = stored.split('$');
  if (alg !== 'scrypt') return false;
  const expected = Buffer.from(hash, 'base64');
  const actual = crypto.scryptSync(password, Buffer.from(salt, 'base64'), expected.length, { N: Number(n), r: 8, p: 1 });
  return crypto.timingSafeEqual(expected, actual);
}

export function randomToken(bytes = 32): string {
  return crypto.randomBytes(bytes).toString('base64url');
}

export function sha256(s: string): string {
  return crypto.createHash('sha256').update(s).digest('hex');
}

export function hmac(secret: string, payload: string): string {
  return crypto.createHmac('sha256', secret).update(payload).digest('hex');
}

export function safeEqual(a: string, b: string): boolean {
  const ab = Buffer.from(a);
  const bb = Buffer.from(b);
  return ab.length === bb.length && crypto.timingSafeEqual(ab, bb);
}

// Signed, expiring tokens for links that must work without a session (unsubscribe, tracking, OAuth state).
export function signToken(data: Record<string, unknown>, ttlSeconds = 0): string {
  const body = Buffer.from(JSON.stringify(ttlSeconds ? { ...data, exp: Date.now() + ttlSeconds * 1000 } : data)).toString('base64url');
  const sig = crypto.createHmac('sha256', key()).update(body).digest('base64url').slice(0, 32);
  return `${body}.${sig}`;
}

export function verifyToken<T = Record<string, any>>(token: string): T | null {
  const [body, sig] = String(token).split('.');
  if (!body || !sig) return null;
  const expected = crypto.createHmac('sha256', key()).update(body).digest('base64url').slice(0, 32);
  if (!safeEqual(sig, expected)) return null;
  try {
    const data = JSON.parse(Buffer.from(body, 'base64url').toString('utf8'));
    if (data.exp && Date.now() > data.exp) return null;
    return data as T;
  } catch {
    return null;
  }
}

// Mask a secret for display: keep a short prefix/suffix.
export function maskSecret(s: string): string {
  if (!s) return '';
  if (s.length <= 8) return '••••';
  return `${s.slice(0, 4)}••••${s.slice(-4)}`;
}

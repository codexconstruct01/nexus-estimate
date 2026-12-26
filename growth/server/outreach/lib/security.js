import crypto from 'node:crypto';
import { config } from '../config.js';

const keyFrom = secret => crypto.createHash('sha256').update(secret).digest();

// AES-256-GCM for mailbox passwords stored in SQLite.
export function encrypt(plain) {
  if (plain == null || plain === '') return plain;
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', keyFrom(config.secret), iv);
  const enc = Buffer.concat([c.update(String(plain), 'utf8'), c.final()]);
  return `enc:${iv.toString('base64')}:${c.getAuthTag().toString('base64')}:${enc.toString('base64')}`;
}

export function decrypt(value, secret = config.secret) {
  if (!value || !String(value).startsWith('enc:')) return value;
  const [, iv, tag, data] = value.split(':');
  const d = crypto.createDecipheriv('aes-256-gcm', keyFrom(secret), Buffer.from(iv, 'base64'));
  d.setAuthTag(Buffer.from(tag, 'base64'));
  return Buffer.concat([d.update(Buffer.from(data, 'base64')), d.final()]).toString('utf8');
}

export function hashPassword(pw) {
  const salt = crypto.randomBytes(16);
  const hash = crypto.scryptSync(pw, salt, 64);
  return `scrypt:${salt.toString('hex')}:${hash.toString('hex')}`;
}

export const randomToken = (bytes = 24) => crypto.randomBytes(bytes).toString('base64url');
export const sha256 = s => crypto.createHash('sha256').update(s).digest('hex');
export const hmac = (secret, body) => crypto.createHmac('sha256', secret).update(body).digest('hex');

// Signed, stateless tokens for unsubscribe links: "<messageTrackingId>.<sig>".
export const signId = id => `${id}.${hmac(config.secret, String(id)).slice(0, 16)}`;
export function verifySignedId(token) {
  const [id, sig] = String(token).split('.');
  return id && sig === hmac(config.secret, id).slice(0, 16) ? id : null;
}

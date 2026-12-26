// AES-256-GCM for mailbox passwords stored in SQLite. From Loam (server/outreach/lib/security.js).
// The key sits in data/desk-secret.key: without that file the saved passwords cannot be read and must be typed again.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { DATA_DIR } from '../db.js';

let key;
function secretKey() {
  if (key) return key;
  const file = path.join(DATA_DIR, 'desk-secret.key');
  if (!fs.existsSync(file)) fs.writeFileSync(file, crypto.randomBytes(32).toString('hex'), { mode: 0o600 });
  return (key = crypto.createHash('sha256').update(fs.readFileSync(file, 'utf8').trim()).digest());
}

export function encrypt(plain) {
  if (plain == null || plain === '') return plain;
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', secretKey(), iv);
  const enc = Buffer.concat([c.update(String(plain), 'utf8'), c.final()]);
  return `enc:${iv.toString('base64')}:${c.getAuthTag().toString('base64')}:${enc.toString('base64')}`;
}

export function decrypt(value) {
  if (!value || !String(value).startsWith('enc:')) return value;
  const [, iv, tag, data] = value.split(':');
  const d = crypto.createDecipheriv('aes-256-gcm', secretKey(), Buffer.from(iv, 'base64'));
  d.setAuthTag(Buffer.from(tag, 'base64'));
  return Buffer.concat([d.update(Buffer.from(data, 'base64')), d.final()]).toString('utf8');
}

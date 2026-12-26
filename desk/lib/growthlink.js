// What the desk uses of Growth. desk/growth.js fills this in once Growth runs; until then, and in tests, most of it does nothing.
import { one } from '../db.js';

export const link = {
  ready: false, parts: null,
  /** Why an address must not be written to, or null. */
  blocked: (email) => (one('SELECT 1 x FROM blocklist WHERE email = ?', email) ? 'asked not to be contacted' : null),
  block: () => {}, allow: () => {}, mirror: () => {}, trouble: () => {}, sentThere: () => 0, lastSent: () => null, address: () => {}, key: () => {},
};

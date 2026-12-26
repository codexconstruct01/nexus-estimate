// Outreach's SQL helpers, on Loam's one connection. Its tables live in Loam's database with a ul_ prefix (migration
// 005_outreach.sql); these keep the shape the route code expects, such as insert() returning the new integer id.
import { one as loamOne, all as loamAll, run as loamRun, tx as loamTx } from '../db/index.ts';

// Small helpers so route code stays terse.
export const one = loamOne;
export const all = loamAll;
export const run = loamRun;
export const tx = loamTx;

export function insert(table, row) {
  const keys = Object.keys(row);
  return run(`INSERT INTO ${table} (${keys.join(',')}) VALUES (${keys.map(() => '?').join(',')})`, ...keys.map(k => row[k])).lastId;
}

export function update(table, id, fields, allowed) {
  const keys = Object.keys(fields).filter(k => !allowed || allowed.includes(k));
  if (!keys.length) return;
  run(`UPDATE ${table} SET ${keys.map(k => `${k} = ?`).join(',')} WHERE id = ?`, ...keys.map(k => fields[k]), id);
}

export const nowIso = () => new Date().toISOString();
export const json = (s, fallback) => { try { return JSON.parse(s); } catch { return fallback; } };

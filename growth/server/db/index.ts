// SQLite access layer (node:sqlite). One shared connection per process; WAL mode lets the web process and a
// separate worker process share the file. All SQL lives in services; this module only provides helpers.
import { DatabaseSync } from 'node:sqlite';
import type { SQLInputValue } from 'node:sqlite';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { config } from '../config.ts';

export type Row = Record<string, any>;
type Param = SQLInputValue | boolean | undefined | object;

let db: DatabaseSync | null = null;
const stmtCache = new Map<string, ReturnType<DatabaseSync['prepare']>>();

export function openDb(file = config.dbPath): DatabaseSync {
  if (db) return db;
  fs.mkdirSync(path.dirname(file), { recursive: true });
  db = new DatabaseSync(file);
  db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 10000; PRAGMA synchronous = NORMAL;');
  // `x REGEXP y` calls regexp(y, x). Patterns are length-capped like the formula engine's.
  db.function('regexp', { deterministic: true }, (pattern: any, value: any) => {
    if (pattern === null || value === null || String(pattern).length > 300) return 0;
    try {
      return new RegExp(String(pattern), 'i').test(String(value)) ? 1 : 0;
    } catch {
      return 0;
    }
  });
  return db;
}

export function getDb(): DatabaseSync {
  return db ?? openDb();
}

export function closeDb() {
  stmtCache.clear();
  db?.close();
  db = null;
}

function prep(sql: string) {
  let s = stmtCache.get(sql);
  if (!s) {
    s = getDb().prepare(sql);
    stmtCache.set(sql, s);
  }
  return s;
}

function norm(params: Param[]): SQLInputValue[] {
  return params.map((p) => {
    if (p === undefined) return null;
    if (typeof p === 'boolean') return p ? 1 : 0;
    if (p !== null && typeof p === 'object' && !(p instanceof Uint8Array)) return JSON.stringify(p);
    return p as SQLInputValue;
  });
}

export function one<T = Row>(sql: string, ...params: Param[]): T | undefined {
  return prep(sql).get(...norm(params)) as T | undefined;
}

export function all<T = Row>(sql: string, ...params: Param[]): T[] {
  return prep(sql).all(...norm(params)) as T[];
}

export function run(sql: string, ...params: Param[]) {
  const r = prep(sql).run(...norm(params));
  return { changes: Number(r.changes), lastId: Number(r.lastInsertRowid) };
}

export function exec(sql: string) {
  getDb().exec(sql);
}

let txDepth = 0;
// Runs fn inside a transaction (nested calls use savepoints). Synchronous by design: node:sqlite is synchronous,
// and keeping awaits out of transactions keeps them short.
export function tx<T>(fn: () => T): T {
  const d = getDb();
  const sp = `sp_${txDepth}`;
  if (txDepth === 0) d.exec('BEGIN IMMEDIATE');
  else d.exec(`SAVEPOINT ${sp}`);
  txDepth++;
  try {
    const out = fn();
    txDepth--;
    if (txDepth === 0) d.exec('COMMIT');
    else d.exec(`RELEASE ${sp}`);
    return out;
  } catch (e) {
    txDepth--;
    if (txDepth === 0) d.exec('ROLLBACK');
    else d.exec(`ROLLBACK TO ${sp}; RELEASE ${sp}`);
    throw e;
  }
}

// Insert a row object; JSON-able values are serialized. Returns the object.
export function insert<T extends Row>(table: string, obj: T): T {
  const keys = Object.keys(obj).filter((k) => obj[k] !== undefined);
  const sql = `INSERT INTO ${table} (${keys.map((k) => `"${k}"`).join(',')}) VALUES (${keys.map(() => '?').join(',')})`;
  run(sql, ...keys.map((k) => obj[k]));
  return obj;
}

export function update(table: string, id: string, patch: Row, idCol = 'id') {
  const keys = Object.keys(patch).filter((k) => patch[k] !== undefined);
  if (!keys.length) return 0;
  const sql = `UPDATE ${table} SET ${keys.map((k) => `"${k}" = ?`).join(', ')} WHERE ${idCol} = ?`;
  return run(sql, ...keys.map((k) => patch[k]), id).changes;
}

const ALPHABET = '0123456789abcdefghijklmnopqrstuvwxyz';
export function newId(prefix: string): string {
  const bytes = crypto.randomBytes(14);
  let s = '';
  for (const b of bytes) s += ALPHABET[b % 36];
  return `${prefix}_${s}`;
}

export function now(): string {
  return new Date().toISOString();
}

export function parseJson<T = any>(v: unknown, fallback: T): T {
  if (v === null || v === undefined || v === '') return fallback;
  if (typeof v !== 'string') return v as T;
  try {
    return JSON.parse(v) as T;
  } catch {
    return fallback;
  }
}

// Parse the listed JSON columns of a row in place.
export function withJson<T extends Row>(row: T | undefined, cols: string[], fallback: any = {}): T | undefined {
  if (!row) return row;
  const out: Row = { ...row };
  for (const c of cols) out[c] = parseJson(row[c], Array.isArray(fallback) ? [] : fallback);
  return out as T;
}

export function rowsWithJson<T extends Row>(rows: T[], cols: string[]): T[] {
  return rows.map((r) => withJson(r, cols) as T);
}

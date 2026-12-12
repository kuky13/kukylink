// Daily backup of the database, kept for exactly 30 days and then destroyed for good.
// Each day's copy is encrypted (AES-256-GCM) with its own random key, kept in keys.json next to the copies.
// Destroying a copy deletes its key first (without the key the bytes are useless, even if pieces stay on the disk),
// then overwrites the file with random bytes and removes it. The copy is made with VACUUM INTO, so rows deleted
// before the copy (deleted accounts, cleared history) are not carried into it.
import fs from 'node:fs';
import path from 'node:path';
import {createCipheriv, createDecipheriv, randomBytes} from 'node:crypto';
import {db} from './db.mjs';

export const KEEP_DAYS = 30;
const DB_FILE = process.env.DRIPPY_DB || '/var/lib/drippy-mcp/v2.sqlite';
export const DIR = process.env.KUKYLINK_BACKUP_DIR || path.join(path.dirname(DB_FILE), 'backups');
const KEYS = path.join(DIR, 'keys.json');
const day = (t = Date.now()) => new Date(t - 3 * 3600e3).toISOString().slice(0, 10); // Brasília date
const fileOf = d => path.join(DIR, `kukylink-${d}.kbak`);

const readKeys = () => { try { return JSON.parse(fs.readFileSync(KEYS, 'utf8')); } catch { return {}; } };
// Rewritten in place (same file), so an old copy of the key list is not left behind by a rename.
const writeKeys = k => { const fd = fs.openSync(KEYS, fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_TRUNC, 0o600); try { fs.writeSync(fd, JSON.stringify(k)); fs.fsyncSync(fd); } finally { fs.closeSync(fd); } };

function shred(file) {
  try {
    const size = fs.statSync(file).size, fd = fs.openSync(file, 'r+');
    try { for (let o = 0; o < size; o += 1 << 20) fs.writeSync(fd, randomBytes(Math.min(1 << 20, size - o)), 0, Math.min(1 << 20, size - o), o); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
  } catch {}
  fs.rmSync(file, {force: true});
}

export function backupNow() {
  fs.mkdirSync(DIR, {recursive: true, mode: 0o700});
  const d = day(), out = fileOf(d), keys = readKeys();
  if (fs.existsSync(out) && keys[d]) return null;
  const tmp = path.join(DIR, `.tmp-${process.pid}.sqlite`);
  fs.rmSync(tmp, {force: true});
  db.exec(`VACUUM INTO '${tmp.replaceAll("'", "''")}'`);
  try {
    const key = randomBytes(32), iv = randomBytes(12), c = createCipheriv('aes-256-gcm', key, iv);
    const body = Buffer.concat([c.update(fs.readFileSync(tmp)), c.final()]);
    fs.writeFileSync(out, Buffer.concat([Buffer.from('KLBK1'), iv, c.getAuthTag(), body]), {mode: 0o600});
    keys[d] = key.toString('base64');
    writeKeys(keys);
  } finally { shred(tmp); }
  return out;
}

// Copies older than KEEP_DAYS: key first, then the file. Files without a key are leftovers and go too.
export function prune(t = Date.now()) {
  const keys = readKeys(), limit = day(t - KEEP_DAYS * 864e5), gone = [];
  const old = Object.keys(keys).filter(d => d < limit);
  if (old.length) { for (const d of old) delete keys[d]; writeKeys(keys); }
  let names = [];
  try { names = fs.readdirSync(DIR); } catch { return gone; }
  for (const n of names) {
    const m = /^kukylink-(\d{4}-\d\d-\d\d)\.kbak$/.exec(n);
    if ((m && (!keys[m[1]] || m[1] < limit)) || n.startsWith('.tmp-')) { shred(path.join(DIR, n)); gone.push(n); }
  }
  return gone;
}

export function listBackups() { const k = readKeys(); return Object.keys(k).sort().filter(d => fs.existsSync(fileOf(d))); }

// For restoring: decrypts one day's copy into a plain SQLite file (node admin.mjs restaurar-backup AAAA-MM-DD destino.sqlite).
export function decryptTo(d, dest) {
  const key = readKeys()[d];
  if (!key) throw new Error('Não existe cópia desse dia (ou ela já passou dos 30 dias e foi destruída).');
  const b = fs.readFileSync(fileOf(d));
  if (b.subarray(0, 5).toString() !== 'KLBK1') throw new Error('Arquivo de cópia inválido.');
  const dc = createDecipheriv('aes-256-gcm', Buffer.from(key, 'base64'), b.subarray(5, 17));
  dc.setAuthTag(b.subarray(17, 33));
  fs.writeFileSync(dest, Buffer.concat([dc.update(b.subarray(33)), dc.final()]), {mode: 0o600});
}

export function startBackups() {
  if (process.env.KUKYLINK_NO_BACKUP === '1') return;
  const tick = () => { try { backupNow(); prune(); } catch (e) { console.error('backup:', e.message); } };
  setTimeout(tick, 60e3).unref();
  setInterval(tick, 3600e3).unref();
}

import {DatabaseSync} from 'node:sqlite';
import {createHash, randomBytes, randomUUID, scryptSync, timingSafeEqual} from 'node:crypto';

export const db = new DatabaseSync(process.env.DRIPPY_DB || '/var/lib/drippy-mcp/v2.sqlite');
// Compiled statements are reused: the code calls db.prepare(sql) inline on every request, and compiling is most of the
// cost of a small query. Bounded so that a query built with varying text can never grow it without limit.
{
  const compile = db.prepare.bind(db), cache = new Map();
  db.prepare = sql => {
    let st = cache.get(sql);
    if (!st) { if (cache.size >= 1000) cache.clear(); cache.set(sql, st = compile(sql)); }
    return st;
  };
}
db.exec(`
PRAGMA foreign_keys=ON; PRAGMA journal_mode=WAL; PRAGMA synchronous=NORMAL; PRAGMA busy_timeout=3000; PRAGMA secure_delete=ON;
CREATE TABLE IF NOT EXISTS users(
  id TEXT PRIMARY KEY, email TEXT UNIQUE NOT NULL COLLATE NOCASE, name TEXT NOT NULL,
  pass TEXT NOT NULL, is_admin INTEGER NOT NULL DEFAULT 0, disabled INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS invites(
  code TEXT PRIMARY KEY, created_by TEXT REFERENCES users(id) ON DELETE SET NULL, note TEXT,
  uses_left INTEGER NOT NULL DEFAULT 1, created_at INTEGER NOT NULL, expires_at INTEGER);
CREATE TABLE IF NOT EXISTS sessions(
  id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  csrf TEXT NOT NULL, created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS api_tokens(
  id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name TEXT NOT NULL, token TEXT UNIQUE NOT NULL, created_at INTEGER NOT NULL, last_used INTEGER);
CREATE TABLE IF NOT EXISTS oauth_clients(
  id TEXT PRIMARY KEY, secret TEXT, name TEXT NOT NULL, redirect_uris TEXT NOT NULL,
  created_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS oauth_codes(
  code TEXT PRIMARY KEY, client_id TEXT NOT NULL REFERENCES oauth_clients(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, redirect_uri TEXT NOT NULL,
  challenge TEXT NOT NULL, scope TEXT, expires_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS oauth_tokens(
  token TEXT PRIMARY KEY, kind TEXT NOT NULL, client_id TEXT NOT NULL REFERENCES oauth_clients(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, scope TEXT,
  created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS oauth_tokens_user ON oauth_tokens(user_id, client_id);
CREATE TABLE IF NOT EXISTS devices(
  id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name TEXT NOT NULL, os TEXT, token TEXT UNIQUE NOT NULL, created_at INTEGER NOT NULL,
  last_seen INTEGER, agent TEXT, legacy INTEGER NOT NULL DEFAULT 0);
CREATE TABLE IF NOT EXISTS pairings(
  device_code TEXT PRIMARY KEY, user_code TEXT UNIQUE NOT NULL, name TEXT NOT NULL, os TEXT,
  created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL, user_id TEXT, device_id TEXT, token TEXT);
CREATE TABLE IF NOT EXISTS audit(
  ts INTEGER NOT NULL, user_id TEXT, device_id TEXT, action TEXT NOT NULL, detail TEXT, outcome TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS audit_user ON audit(user_id, ts);
CREATE INDEX IF NOT EXISTS audit_ts ON audit(ts);
CREATE INDEX IF NOT EXISTS devices_user ON devices(user_id, created_at);
CREATE INDEX IF NOT EXISTS api_tokens_user ON api_tokens(user_id);
CREATE INDEX IF NOT EXISTS sessions_user ON sessions(user_id);
CREATE TABLE IF NOT EXISTS support(
  id INTEGER PRIMARY KEY AUTOINCREMENT, ts INTEGER NOT NULL, user_id TEXT, name TEXT, email TEXT NOT NULL, message TEXT NOT NULL, done INTEGER NOT NULL DEFAULT 0);
`);

// Columns added after launch (ALTER keeps existing databases working).
const addCols = (t, list) => { const have = new Set(db.prepare(`PRAGMA table_info(${t})`).all().map(c => c.name));
  for (const [c, type] of list) if (!have.has(c)) db.exec(`ALTER TABLE ${t} ADD COLUMN ${c} ${type}`); };
// api_tokens.full: commands run without dashboard approval (the AI living on a paired computer).
// api_tokens.device_id: token created by pairing that computer; removed with it.
addCols('api_tokens', [['full', 'INTEGER NOT NULL DEFAULT 0'], ['device_id', 'TEXT']]);
addCols('pairings', [['ai_token', 'TEXT']]);
// Permissions chosen on the website (JSON {write, commands, approval, admin}); settings_at orders web vs. terminal changes.
addCols('devices', [['settings', 'TEXT'], ['settings_at', 'INTEGER NOT NULL DEFAULT 0'], ['trust_user', 'TEXT'], ['trust_until', 'INTEGER']]);
// Age (ECA Digital, Lei 15.211/2025): only the fact "declared 18+" and when is kept, never the birth date (art. 13, data minimization).
// minor=1: the person declared under 18 on an existing account; it stays blocked (web, MCP, API keys) until deleted or reviewed by support.
addCols('users', [['adult_at', 'INTEGER'], ['minor', 'INTEGER NOT NULL DEFAULT 0']]);
// terms_at: when the person accepted the terms of use and privacy policy (accepted again whenever they change, see TERMS_UPDATED).
addCols('users', [['terms_at', 'INTEGER']]);
// Connected devices: where each sign-in and computer was last seen (IP is shown masked, with the approximate city).
addCols('sessions', [['ip', 'TEXT'], ['ua', 'TEXT'], ['last_seen', 'INTEGER']]);
addCols('devices', [['last_ip', 'TEXT']]);
// Paused in the dashboard: stays paired, but no AI can use it until the owner turns it back on.
addCols('devices', [['paused', 'INTEGER NOT NULL DEFAULT 0'], ['kind', 'TEXT']]);
// Date of the current terms/privacy text: accounts that accepted before it accept once more.
export const TERMS_UPDATED = Date.UTC(2026, 11, 13, 11, 22);

export const now = () => Date.now();
export const hash = t => createHash('sha256').update(t).digest('hex');
export const secret = (n = 32) => randomBytes(n).toString('base64url');
export {randomUUID};

export function hashPassword(pw) {
  const salt = randomBytes(16);
  return 'scrypt$' + salt.toString('base64') + '$' + scryptSync(pw, salt, 64, {N: 16384}).toString('base64');
}
export function checkPassword(pw, stored) {
  const [alg, s, h] = String(stored).split('$');
  if (alg !== 'scrypt') return false;
  const want = Buffer.from(h, 'base64');
  const got = scryptSync(pw, Buffer.from(s, 'base64'), want.length, {N: 16384});
  return timingSafeEqual(want, got);
}

// What the AI did on a computer is logged by kind only: never paths, commands, search terms or contents.
export const AI_ACTIONS = ['list_directory', 'read_file', 'file_info', 'search_files', 'grep', 'write_file', 'edit_file', 'create_directory',
  'move_path', 'delete_path', 'run_command', 'system_info', 'comando_aprovado', 'admin_aprovado', 'admin_recusado', 'admin_encerrado',
  'tela_ver', 'tela_agir', 'tela_parar', 'tela_aprovado', 'tela_recusado', 'tela_encerrada', 'tela_parada_no_aparelho'];
// Older versions stored those details: wipe them once at startup.
db.prepare(`UPDATE audit SET detail=NULL WHERE detail IS NOT NULL AND action IN (${AI_ACTIONS.map(() => '?').join(',')})`).run(...AI_ACTIONS);

// Privacy: older audit rows kept an e-mail in the detail of some admin actions; wipe it once at startup.
db.prepare("UPDATE audit SET detail=NULL WHERE detail LIKE '%@%' AND action IN ('admin_plano_dado','admin_plano_encerrado')").run();

export function audit(user_id, device_id, action, detail, outcome) {
  if (AI_ACTIONS.includes(action)) detail = null;
  db.prepare('INSERT INTO audit VALUES(?,?,?,?,?,?)')
    .run(now(), user_id ?? null, device_id ?? null, action, detail ? String(detail).slice(0, 300) : null, outcome);
}

// Housekeeping: expired rows and audit older than 90 days.
export function cleanup() {
  const t = now();
  db.prepare('DELETE FROM sessions WHERE expires_at<?').run(t);
  db.prepare('DELETE FROM oauth_codes WHERE expires_at<?').run(t);
  db.prepare('DELETE FROM oauth_tokens WHERE expires_at<?').run(t);
  db.prepare('DELETE FROM pairings WHERE expires_at<?').run(t);
  db.prepare('DELETE FROM invites WHERE expires_at IS NOT NULL AND expires_at<?').run(t);
  db.prepare('DELETE FROM audit WHERE ts<?').run(t - 30 * 864e5); // activity is kept 30 days
  db.prepare('DELETE FROM support WHERE ts<?').run(t - 365 * 864e5);
}

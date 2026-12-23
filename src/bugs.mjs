// Bug reports sent by the apps ("chacoalhe para relatar"). Only a paired device can send (its device token), only
// administrators can read. Pictures are kept in the database (backed up with it) and served only to admins, with a
// strict content type. Reports go with the account when it is deleted (foreign key) and expire after 180 days.
import {db, now, randomUUID} from './db.mjs';

db.exec(`
CREATE TABLE IF NOT EXISTS bugs(
  id TEXT PRIMARY KEY, ts INTEGER NOT NULL, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, device_id TEXT,
  app TEXT NOT NULL, version TEXT, device TEXT, category TEXT NOT NULL, title TEXT, description TEXT, log TEXT,
  status TEXT NOT NULL DEFAULT 'novo', tags TEXT NOT NULL DEFAULT '', note TEXT NOT NULL DEFAULT '', images INTEGER NOT NULL DEFAULT 0);
CREATE INDEX IF NOT EXISTS bugs_ts ON bugs(status, ts);
CREATE INDEX IF NOT EXISTS bugs_user ON bugs(user_id);
CREATE TABLE IF NOT EXISTS bug_images(
  bug_id TEXT NOT NULL REFERENCES bugs(id) ON DELETE CASCADE, n INTEGER NOT NULL, mime TEXT NOT NULL, data BLOB NOT NULL, PRIMARY KEY(bug_id, n));
`);

export const CATEGORIES = {fechou: 'Fechou ou travou', erro: 'Algo deu errado', visual: 'Aparência ou texto', ideia: 'Sugestão', outro: 'Outro'};
export const STATUSES = {novo: 'Novo', vendo: 'Em análise', resolvido: 'Resolvido', descartado: 'Descartado'};
const MAX_IMAGES = 4, MAX_IMAGE = 2_500_000, MAX_LOG = 200_000;
const str = (v, n) => (typeof v === 'string' ? v : '').replace(/\u0000/g, '').slice(0, n);

function imageType(buf) {
  if (buf.length > 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'image/jpeg';
  if (buf.length > 8 && buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'image/png';
  return null;
}

/** Saves a report from a device. Returns {id} or {error, status}. */
export function receive(device, b) {
  if (!b || typeof b !== 'object') return {status: 400, error: 'corpo inválido'};
  const category = Object.hasOwn(CATEGORIES, b.categoria) ? b.categoria : 'outro';
  const description = str(b.descricao, 4000), title = str(b.titulo, 120);
  const raw = Array.isArray(b.imagens) ? b.imagens : [];
  if (raw.length > MAX_IMAGES) return {status: 400, error: 'imagens demais'};
  const images = [];
  for (const s of raw) {
    if (typeof s !== 'string' || s.length > MAX_IMAGE * 1.4) return {status: 413, error: 'imagem grande demais'};
    const buf = Buffer.from(s, 'base64'), mime = imageType(buf);
    if (!mime || buf.length > MAX_IMAGE) return {status: 400, error: 'imagem inválida'};
    images.push({mime, buf});
  }
  if (!description.trim() && !images.length) return {status: 400, error: 'relato vazio'};
  const day = db.prepare('SELECT count(*) n FROM bugs WHERE user_id=? AND ts>?').get(device.user_id, now() - 864e5).n;
  if (day >= 30) return {status: 429, error: 'muitos relatos hoje'};
  const id = randomUUID();
  db.exec('BEGIN');
  try {
    db.prepare('INSERT INTO bugs(id, ts, user_id, device_id, app, version, device, category, title, description, log, images) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)')
      .run(id, now(), device.user_id, device.id, b.app === 'windows' ? 'windows' : 'android', str(b.versao, 30), str(b.aparelho, 160), category, title, description, str(b.log, MAX_LOG), images.length);
    images.forEach((im, n) => db.prepare('INSERT INTO bug_images VALUES(?,?,?,?)').run(id, n, im.mime, im.buf));
    db.exec('COMMIT');
  } catch (e) { db.exec('ROLLBACK'); throw e; }
  return {id};
}

export function list({status, category} = {}) {
  const where = [], args = [];
  if (Object.hasOwn(STATUSES, status)) { where.push('b.status=?'); args.push(status); }
  if (Object.hasOwn(CATEGORIES, category)) { where.push('b.category=?'); args.push(category); }
  return db.prepare(`SELECT b.id, b.ts, b.app, b.version, b.device, b.category, b.title, substr(b.description,1,160) description, b.status, b.tags, b.images, u.email
    FROM bugs b LEFT JOIN users u ON u.id=b.user_id ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY b.ts DESC LIMIT 300`).all(...args);
}

export const counts = () => Object.fromEntries(db.prepare('SELECT status, count(*) n FROM bugs GROUP BY status').all().map(r => [r.status, r.n]));

export const get = id => db.prepare('SELECT b.*, u.email, d.name device_name FROM bugs b LEFT JOIN users u ON u.id=b.user_id LEFT JOIN devices d ON d.id=b.device_id WHERE b.id=?').get(String(id));

export const image = (id, n) => db.prepare('SELECT mime, data FROM bug_images WHERE bug_id=? AND n=?').get(String(id), Number(n) | 0);

export function update(id, {status, category, tags, note}) {
  const b = get(id);
  if (!b) return false;
  db.prepare('UPDATE bugs SET status=?, category=?, tags=?, note=? WHERE id=?').run(
    Object.hasOwn(STATUSES, status) ? status : b.status, Object.hasOwn(CATEGORIES, category) ? category : b.category,
    str(tags, 200).split(',').map(t => t.trim().toLowerCase()).filter(Boolean).slice(0, 10).join(', '), str(note, 4000), b.id);
  return true;
}

export const remove = id => db.prepare('DELETE FROM bugs WHERE id=?').run(String(id)).changes > 0;

/** For the person's data export: their reports, without pictures or logs. */
export const forUser = uid => db.prepare('SELECT id, ts, app, version, category, title, description, status FROM bugs WHERE user_id=? ORDER BY ts').all(uid);

export const cleanupBugs = () => db.prepare('DELETE FROM bugs WHERE ts<?').run(now() - 180 * 864e5);

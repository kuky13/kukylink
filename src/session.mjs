import {db, hash, secret, now, audit, TERMS_UPDATED} from './db.mjs';
import {tier} from './plans.mjs'; // plans.mjs imports BASE from here: safe, neither module uses the other at load time

export const BASE = (process.env.DRIPPY_BASE_URL || 'https://mcp.kuky.solutions').replace(/\/$/, '');
const SECURE = BASE.startsWith('https://');
const COOKIE = SECURE ? '__Host-drippy' : 'drippy';
const SESSION_DAYS = 30;

export function cookies(req) {
  const out = {};
  for (const part of (req.headers.cookie || '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0) out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
  }
  return out;
}

export function startSession(res, userId) {
  const sid = secret(), csrf = secret(18);
  const req = res.req;
  db.prepare('INSERT INTO sessions(id,user_id,csrf,created_at,expires_at,ip,ua,last_seen) VALUES(?,?,?,?,?,?,?,?)')
    .run(hash(sid), userId, csrf, now(), now() + SESSION_DAYS * 864e5, req?.ip || null, String(req?.get?.('user-agent') || '').slice(0, 300), now());
  res.append('Set-Cookie', `${COOKIE}=${sid}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${SESSION_DAYS * 86400}${SECURE ? '; Secure' : ''}`);
}

export function endSession(req, res) {
  const sid = cookies(req)[COOKIE];
  if (sid) db.prepare('DELETE FROM sessions WHERE id=?').run(hash(sid));
  res.append('Set-Cookie', `${COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0${SECURE ? '; Secure' : ''}`);
}

// Attaches req.user and req.csrf when a valid session cookie is present.
export function loadSession(req, _res, next) {
  const sid = cookies(req)[COOKIE];
  if (sid) {
    const row = db.prepare(`SELECT s.rowid sid, s.csrf, s.created_at, s.last_seen, s.ip, u.id, u.email, u.name, u.is_admin, u.adult_at, u.minor, u.terms_at FROM sessions s JOIN users u ON u.id=s.user_id
      WHERE s.id=? AND s.expires_at>? AND u.disabled=0`).get(hash(sid), now());
    if (row) {
      req.user = {id: row.id, email: row.email, name: row.name, admin: !!row.is_admin, csrf: row.csrf, sid: row.sid,
        age: row.minor ? 'minor' : row.adult_at ? 'ok' : 'pending', terms: row.terms_at >= TERMS_UPDATED ? 'ok' : 'pending'};
      req.user.tier = tier(row.id); // {pro, kind, until, lifetime, expired}: the plan badge in the header
      req.csrf = row.csrf; req.sessionStart = row.created_at;
      // "Last active" and IP for the connected devices list, written at most every 5 minutes.
      if (now() - (row.last_seen || 0) > 300e3 || (req.ip && req.ip !== row.ip)) db.prepare('UPDATE sessions SET last_seen=?, ip=COALESCE(?,ip) WHERE rowid=?').run(now(), req.ip || null, row.sid);
    }
  }
  next();
}

export function requireUser(req, res, next) {
  // Age gate: accounts that never confirmed 18+ (made before the rule, or with Google/Discord) confirm once; minors stay blocked.
  if (req.user && req.user.age !== 'ok') return res.redirect(303, '/idade' + (req.method === 'GET' && req.user.age === 'pending' ? '?voltar=' + encodeURIComponent(req.originalUrl) : ''));
  // Terms gate: accept the terms of use and privacy policy once (and again when they change).
  if (req.user && req.user.terms !== 'ok') return res.redirect(303, '/termos/aceitar' + (req.method === 'GET' ? '?voltar=' + encodeURIComponent(req.originalUrl) : ''));
  if (req.user) return next();
  res.redirect(303, '/entrar?voltar=' + encodeURIComponent(req.originalUrl));
}
// The admin area asks for 2-step verification: an admin without it is sent to turn it on first (never locked out: /painel/seguranca is a normal page).
// KUKYLINK_ADMIN_2FA=0 turns the check off (test servers only).
const ADMIN_2FA = process.env.KUKYLINK_ADMIN_2FA !== '0';
export function requireAdmin(req, res, next) {
  if (!req.user?.admin) return res.status(404).send('Não encontrado');
  if (ADMIN_2FA && !db.prepare('SELECT totp_enabled FROM users WHERE id=?').get(req.user.id)?.totp_enabled) return res.redirect(303, '/painel/seguranca?m=admin2fa');
  adminTrail(req);
  next();
}
// Who opened which admin area (path only, never personal data), at most once per 10 minutes per admin and path so live polling does not flood the table.
const trail = new Map();
function adminTrail(req) {
  const p = req.path.replace(/\/[0-9a-f-]{8,}(?=\/|$)/gi, '/:id').slice(0, 80), k = req.user.id + req.method + p, t = now();
  if (t - (trail.get(k) || 0) < 600e3 && req.method === 'GET') return;
  trail.set(k, t); if (trail.size > 2000) for (const [x, v] of trail) if (t - v > 600e3) trail.delete(x);
  try { audit(req.user.id, null, 'admin_acesso', req.method + ' ' + p, 'ok'); } catch {}
}
// Every state-changing form carries the session CSRF token.
export function checkCsrf(req, res, next) {
  if (req.user && req.body?._csrf === req.csrf) return next();
  res.status(403).send('Sessão expirada. Volte e tente de novo.');
}

const buckets = new Map();
// Fixed-window limiter: max hits per key per window.
export function limited(key, max, windowMs) {
  const t = now(), b = buckets.get(key);
  if (!b || t - b.start > windowMs) { buckets.set(key, {start: t, n: 1}); return false; }
  return ++b.n > max;
}
setInterval(() => { const t = now(); for (const [k, b] of buckets) if (t - b.start > 3600e3) buckets.delete(k); }, 600e3).unref();

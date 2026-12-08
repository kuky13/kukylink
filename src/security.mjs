// Account security: TOTP two-step login (RFC 6238), recovery codes, one-time codes by e-mail/SMS,
// encryption of stored secrets, and the outgoing e-mail/SMS queue.
import fs from 'node:fs';
import path from 'node:path';
import {createHmac, createCipheriv, createDecipheriv, randomBytes, randomInt, timingSafeEqual} from 'node:crypto';
import nodemailer from 'nodemailer';
import QRCode from 'qrcode';
import {db, hash, now, randomUUID, audit} from './db.mjs';
import {getSetting, setSetting} from './traffic.mjs';
import {BASE} from './session.mjs';

// ---------- schema ----------
const cols = new Set(db.prepare('PRAGMA table_info(users)').all().map(c => c.name));
for (const [c, type] of [['totp_secret', 'TEXT'], ['totp_enabled', 'INTEGER NOT NULL DEFAULT 0'], ['totp_last_step', 'INTEGER NOT NULL DEFAULT 0'],
  ['email_verified', 'INTEGER NOT NULL DEFAULT 0'], ['recovery_email', 'TEXT'], ['recovery_email_verified', 'INTEGER NOT NULL DEFAULT 0'],
  ['phone', 'TEXT'], ['phone_verified', 'INTEGER NOT NULL DEFAULT 0']]) {
  if (!cols.has(c)) db.exec(`ALTER TABLE users ADD COLUMN ${c} ${type}`);
}
db.exec(`
CREATE TABLE IF NOT EXISTS recovery_codes(user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, code TEXT NOT NULL, used_at INTEGER,
  PRIMARY KEY(user_id, code));
CREATE TABLE IF NOT EXISTS otp(id TEXT PRIMARY KEY, user_id TEXT REFERENCES users(id) ON DELETE CASCADE, purpose TEXT NOT NULL,
  channel TEXT NOT NULL, target TEXT NOT NULL, code TEXT NOT NULL, created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0, used INTEGER NOT NULL DEFAULT 0);
CREATE TABLE IF NOT EXISTS mfa_pending(id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, next TEXT,
  expires_at INTEGER NOT NULL, attempts INTEGER NOT NULL DEFAULT 0, recovery TEXT);
CREATE TABLE IF NOT EXISTS outbox(id INTEGER PRIMARY KEY AUTOINCREMENT, ts INTEGER NOT NULL, channel TEXT NOT NULL, target TEXT NOT NULL,
  subject TEXT NOT NULL, status TEXT NOT NULL, error TEXT);
`);
export function cleanupSecurity() {
  db.prepare('DELETE FROM otp WHERE expires_at<?').run(now() - 864e5);
  db.prepare('DELETE FROM mfa_pending WHERE expires_at<?').run(now());
  db.prepare('DELETE FROM outbox WHERE ts<?').run(now() - 30 * 864e5);
}

// ---------- encryption at rest (TOTP secrets, SMTP/SMS credentials) ----------
const KEY_FILE = process.env.KUKYLINK_KEY_FILE || path.join(path.dirname(process.env.DRIPPY_DB || '/var/lib/drippy-mcp/v2.sqlite'), 'kukylink.key');
function key() {
  try { return Buffer.from(fs.readFileSync(KEY_FILE, 'utf8').trim(), 'base64'); }
  catch { const k = randomBytes(32); fs.writeFileSync(KEY_FILE, k.toString('base64'), {mode: 0o600, flag: 'wx'}); return k; }
}
const KEY = key();
export function seal(plain) {
  const iv = randomBytes(12), c = createCipheriv('aes-256-gcm', KEY, iv);
  const data = Buffer.concat([c.update(String(plain), 'utf8'), c.final()]);
  return 'v1:' + Buffer.concat([iv, c.getAuthTag(), data]).toString('base64');
}
export function unseal(box) {
  if (!box || !box.startsWith('v1:')) return null;
  const b = Buffer.from(box.slice(3), 'base64'), d = createDecipheriv('aes-256-gcm', KEY, b.subarray(0, 12));
  d.setAuthTag(b.subarray(12, 28));
  return Buffer.concat([d.update(b.subarray(28)), d.final()]).toString('utf8');
}

// ---------- TOTP (compatible with Authy, Google Authenticator, Microsoft Authenticator, 1Password...) ----------
const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
const b32encode = buf => { let bits = '', out = ''; for (const x of buf) bits += x.toString(2).padStart(8, '0'); for (let i = 0; i < bits.length; i += 5) out += B32[parseInt(bits.slice(i, i + 5).padEnd(5, '0'), 2)]; return out; };
const b32decode = s => { let bits = ''; for (const ch of s.replace(/[\s=-]/g, '').toUpperCase()) { const v = B32.indexOf(ch); if (v < 0) throw new Error('base32'); bits += v.toString(2).padStart(5, '0'); } const out = []; for (let i = 0; i + 8 <= bits.length; i += 8) out.push(parseInt(bits.slice(i, i + 8), 2)); return Buffer.from(out); };
const STEP = 30;
export function totpAt(secretB32, step) {
  const msg = Buffer.alloc(8); msg.writeBigUInt64BE(BigInt(step));
  const h = createHmac('sha1', b32decode(secretB32)).update(msg).digest(), o = h[h.length - 1] & 15;
  return String((h.readUInt32BE(o) & 0x7fffffff) % 1e6).padStart(6, '0');
}
// Accepts the current code and one step either side (clock drift). Returns the matched step or null.
export function totpCheck(secretB32, code, lastStep = 0) {
  if (!/^\d{6}$/.test(code)) return null;
  const s = Math.floor(now() / 1000 / STEP);
  for (const st of [s, s - 1, s + 1]) {
    if (st <= lastStep) continue; // each code works once
    const a = Buffer.from(totpAt(secretB32, st)), b = Buffer.from(code);
    if (timingSafeEqual(a, b)) return st;
  }
  return null;
}
export const newTotpSecret = () => b32encode(randomBytes(20));
export async function totpQr(email, secretB32) {
  const uri = `otpauth://totp/${encodeURIComponent('Kukylink:' + email)}?secret=${secretB32}&issuer=Kukylink&algorithm=SHA1&digits=6&period=30`;
  const svg = await QRCode.toString(uri, {type: 'svg', margin: 1, color: {dark: '#000000', light: '#ffffff'}});
  return {uri, dataUrl: 'data:image/svg+xml;base64,' + Buffer.from(svg).toString('base64')};
}
export const getUserSec = id => db.prepare(`SELECT id, email, name, pass, totp_secret, totp_enabled, totp_last_step, email_verified, recovery_email,
  recovery_email_verified, phone, phone_verified FROM users WHERE id=?`).get(id);
export function verifyTotpForUser(u, code) {
  const sec = unseal(u.totp_secret);
  const st = sec && totpCheck(sec, String(code).replace(/\s/g, ''), u.totp_last_step);
  if (!st) return false;
  db.prepare('UPDATE users SET totp_last_step=? WHERE id=?').run(st, u.id);
  return true;
}

// ---------- recovery codes ----------
const RC = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const rcode = () => { let s = ''; for (let i = 0; i < 10; i++) s += RC[randomInt(RC.length)]; return s.slice(0, 5) + '-' + s.slice(5); };
const normRc = c => String(c).toUpperCase().replace(/[^A-Z0-9]/g, '');
export function newRecoveryCodes(uid) {
  const codes = Array.from({length: 10}, rcode);
  db.prepare('DELETE FROM recovery_codes WHERE user_id=?').run(uid);
  const ins = db.prepare('INSERT INTO recovery_codes VALUES(?,?,NULL)');
  for (const c of codes) ins.run(uid, hash(normRc(c)));
  return codes;
}
export function useRecoveryCode(uid, code) {
  const r = db.prepare('UPDATE recovery_codes SET used_at=? WHERE user_id=? AND code=? AND used_at IS NULL').run(now(), uid, hash(normRc(code)));
  return r.changes === 1;
}
export const recoveryLeft = uid => db.prepare('SELECT count(*) n FROM recovery_codes WHERE user_id=? AND used_at IS NULL').get(uid).n;

// ---------- one-time codes sent by e-mail/SMS ----------
// purpose: verify_email | verify_recovery | verify_phone | login_recovery | reset_password
export async function sendOtp({userId, purpose, channel, target, ttlMin = 10}) {
  const code = String(randomInt(0, 1e6)).padStart(6, '0'), id = randomUUID();
  db.prepare('UPDATE otp SET used=1 WHERE user_id IS ? AND purpose=? AND channel=? AND used=0').run(userId, purpose, channel);
  db.prepare('INSERT INTO otp(id,user_id,purpose,channel,target,code,created_at,expires_at) VALUES(?,?,?,?,?,?,?,?)')
    .run(id, userId, purpose, channel, target, hash(id + code), now(), now() + ttlMin * 60e3);
  const what = {verify_email: 'confirmar seu e-mail', verify_recovery: 'confirmar seu e-mail de recuperação', verify_phone: 'confirmar seu telefone',
    login_recovery: 'recuperar o acesso à sua conta', reset_password: 'redefinir sua senha'}[purpose] || 'continuar';
  const text = `Seu código Kukylink para ${what}: ${code}\nVale por ${ttlMin} minutos. Se não foi você, ignore e troque sua senha.`;
  if (channel === 'sms') await sendSms(target, `Kukylink: seu codigo e ${code}. Vale ${ttlMin} min. Nao compartilhe.`);
  else await sendMail(target, `Código Kukylink: ${code}`, text);
  return id;
}
export function checkOtp({userId, purpose, channel, code}) {
  const row = db.prepare('SELECT * FROM otp WHERE user_id IS ? AND purpose=? AND channel=? AND used=0 AND expires_at>? ORDER BY created_at DESC LIMIT 1')
    .get(userId, purpose, channel, now());
  if (!row) return {ok: false, error: 'Código expirado. Peça um novo.'};
  if (row.attempts >= 5) { db.prepare('UPDATE otp SET used=1 WHERE id=?').run(row.id); return {ok: false, error: 'Muitas tentativas. Peça um novo código.'}; }
  const good = hash(row.id + String(code).replace(/\D/g, '')) === row.code;
  db.prepare(`UPDATE otp SET attempts=attempts+1${good ? ', used=1' : ''} WHERE id=?`).run(row.id);
  return good ? {ok: true, target: row.target} : {ok: false, error: 'Código incorreto.'};
}

// ---------- outgoing e-mail and SMS ----------
const sealedSetting = k => { const v = getSetting(k); try { return v ? unseal(v) : ''; } catch { return ''; } };
export function channelsConfig() {
  return {smtp_host: getSetting('smtp_host') || '', smtp_port: getSetting('smtp_port') || '587', smtp_user: getSetting('smtp_user') || '',
    smtp_from: getSetting('smtp_from') || '', smtp_pass_set: !!getSetting('smtp_pass'),
    sms_provider: getSetting('sms_provider') || '', twilio_sid: getSetting('twilio_sid') || '', twilio_from: getSetting('twilio_from') || '',
    twilio_token_set: !!getSetting('twilio_token')};
}
export function saveChannels(b) {
  for (const k of ['smtp_host', 'smtp_port', 'smtp_user', 'smtp_from', 'sms_provider', 'twilio_sid', 'twilio_from']) if (k in b) setSetting(k, String(b[k] || '').trim().slice(0, 200));
  if (b.smtp_pass) setSetting('smtp_pass', seal(String(b.smtp_pass)));
  if (b.twilio_token) setSetting('twilio_token', seal(String(b.twilio_token)));
  transport = null;
}
export const emailReady = () => !!(getSetting('smtp_host') && getSetting('smtp_user') && getSetting('smtp_pass'));
export const smsReady = () => getSetting('sms_provider') === 'twilio' && !!(getSetting('twilio_sid') && getSetting('twilio_token') && getSetting('twilio_from'));

let transport = null;
function mailer() {
  if (transport) return transport;
  const port = Number(getSetting('smtp_port') || 587);
  const local = ['127.0.0.1', 'localhost'].includes(getSetting('smtp_host')); // test relay only
  transport = nodemailer.createTransport({host: getSetting('smtp_host'), port, secure: port === 465, requireTLS: port !== 465 && !local,
    auth: {user: getSetting('smtp_user'), pass: sealedSetting('smtp_pass')}, connectionTimeout: 15000, greetingTimeout: 15000, socketTimeout: 20000});
  return transport;
}
const logOut = (channel, target, subject, status, error = null) =>
  db.prepare('INSERT INTO outbox(ts,channel,target,subject,status,error) VALUES(?,?,?,?,?,?)').run(now(), channel, target, subject, status, error ? String(error).slice(0, 300) : null);

// Message bodies are never stored; the outbox only keeps who/what/when for the admin.
export async function sendMail(to, subject, text) {
  if (!emailReady()) { logOut('email', to, subject, 'não configurado'); throw new Error('O envio de e-mail ainda não está configurado neste servidor.'); }
  const from = getSetting('smtp_from') || `Kukylink <${getSetting('smtp_user')}>`;
  try {
    await mailer().sendMail({from, to, subject, text: text + '\n\n— Kukylink · ' + BASE + '\nEste é um e-mail automático.'});
    logOut('email', to, subject, 'enviado');
  } catch (e) { logOut('email', to, subject, 'erro', e.message); throw new Error('Não foi possível enviar o e-mail agora. Tente de novo em instantes.'); }
}
export async function sendSms(to, body) {
  if (!smsReady()) { logOut('sms', to, 'código', 'não configurado'); throw new Error('O envio de SMS ainda não está disponível.'); }
  const sid = getSetting('twilio_sid');
  try {
    const r = await fetch(`https://api.twilio.com/2010-04-01/Accounts/${encodeURIComponent(sid)}/Messages.json`, {
      method: 'POST', signal: AbortSignal.timeout(15000),
      headers: {Authorization: 'Basic ' + Buffer.from(sid + ':' + sealedSetting('twilio_token')).toString('base64'), 'Content-Type': 'application/x-www-form-urlencoded'},
      body: new URLSearchParams({To: to, From: getSetting('twilio_from'), Body: body})
    });
    if (!r.ok) throw new Error(`Twilio HTTP ${r.status}: ${(await r.text()).slice(0, 200)}`);
    logOut('sms', to, 'código', 'enviado');
  } catch (e) { logOut('sms', to, 'código', 'erro', e.message); throw new Error('Não foi possível enviar o SMS agora. Tente de novo em instantes.'); }
}

// Security notice to every verified address of the account. Never throws.
export async function notify(u, subject, text) {
  const to = [u.email, u.recovery_email_verified ? u.recovery_email : null].filter(Boolean);
  for (const t of new Set(to)) { try { await sendMail(t, subject, text); } catch {} }
}

// ---------- helpers ----------
// Brazilian numbers without country code get +55. Returns E.164 or null.
export function normPhone(p) {
  let d = String(p || '').replace(/[^\d+]/g, '');
  if (!d) return null;
  if (d.startsWith('+')) d = '+' + d.slice(1).replace(/\D/g, '');
  else if (d.startsWith('00')) d = '+' + d.slice(2);
  else if (d.length === 10 || d.length === 11) d = '+55' + d;
  else d = '+' + d;
  return /^\+[1-9]\d{9,14}$/.test(d) ? d : null;
}
export const mask = {email: e => e ? e.replace(/^(.{1,2})[^@]*(@.*)$/, '$1•••$2') : '', phone: p => p ? p.slice(0, 4) + ' ••••• ' + p.slice(-4) : ''};
export const auditSec = (uid, action, detail = '') => audit(uid, null, action, detail, 'ok');

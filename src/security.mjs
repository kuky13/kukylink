// Account security: TOTP two-step login (RFC 6238), recovery codes, one-time codes by e-mail/WhatsApp,
// encryption of stored secrets, and the outgoing e-mail/WhatsApp queue.
import fs from 'node:fs';
import {place} from './geo.mjs';
import path from 'node:path';
import {createHmac, createCipheriv, createDecipheriv, randomBytes, randomInt, timingSafeEqual} from 'node:crypto';
import nodemailer from 'nodemailer';
import QRCode from 'qrcode';
import {db, hash, now, randomUUID, audit} from './db.mjs';
import {getSetting, setSetting} from './traffic.mjs';
import {BASE} from './session.mjs';
import {PIX, PIX_CODE} from './pix.mjs';
import {VERSION} from './version.mjs';

// ---------- schema ----------
const cols = new Set(db.prepare('PRAGMA table_info(users)').all().map(c => c.name));
for (const [c, type] of [['totp_secret', 'TEXT'], ['totp_enabled', 'INTEGER NOT NULL DEFAULT 0'], ['totp_last_step', 'INTEGER NOT NULL DEFAULT 0'],
  ['email_verified', 'INTEGER NOT NULL DEFAULT 0'], ['recovery_email', 'TEXT'], ['recovery_email_verified', 'INTEGER NOT NULL DEFAULT 0'],
  ['phone', 'TEXT'], ['phone_verified', 'INTEGER NOT NULL DEFAULT 0'], ['has_password', 'INTEGER NOT NULL DEFAULT 1'],
  ['notify_email', 'INTEGER NOT NULL DEFAULT 1'], ['notify_whatsapp', 'INTEGER NOT NULL DEFAULT 1'], ['notify_discord', 'INTEGER NOT NULL DEFAULT 0'],
  ['discord_id', 'TEXT'], ['discord_name', 'TEXT']]) {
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
CREATE TABLE IF NOT EXISTS identities(provider TEXT NOT NULL, subject TEXT NOT NULL, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  email TEXT, username TEXT, created_at INTEGER NOT NULL, PRIMARY KEY(provider, subject));
CREATE TABLE IF NOT EXISTS login_flows(id TEXT PRIMARY KEY, kind TEXT NOT NULL, user_id TEXT, data TEXT, expires_at INTEGER NOT NULL, attempts INTEGER NOT NULL DEFAULT 0);
CREATE TABLE IF NOT EXISTS outbox(id INTEGER PRIMARY KEY AUTOINCREMENT, ts INTEGER NOT NULL, channel TEXT NOT NULL, target TEXT NOT NULL,
  subject TEXT NOT NULL, status TEXT NOT NULL, error TEXT);
`);
export function cleanupSecurity() {
  db.prepare('DELETE FROM otp WHERE expires_at<?').run(now() - 864e5);
  db.prepare('DELETE FROM mfa_pending WHERE expires_at<?').run(now());
  db.prepare('DELETE FROM login_flows WHERE expires_at<?').run(now());
  db.prepare('DELETE FROM outbox WHERE ts<?').run(now() - 30 * 864e5);
}

// ---------- encryption at rest (TOTP secrets, SMTP credentials) ----------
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
  recovery_email_verified, phone, phone_verified, has_password, notify_email, notify_whatsapp, notify_discord, discord_id, discord_name
  FROM users WHERE id=?`).get(id);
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

// ---------- one-time codes sent by e-mail or WhatsApp ----------
// purpose: verify_email | verify_recovery | verify_phone | login_recovery | reset_password
// channel is the address being proven: email | recovery | phone (codes to the phone go by WhatsApp).
export async function sendOtp({userId, purpose, channel, target, ttlMin = 10}) {
  const code = String(randomInt(0, 1e6)).padStart(6, '0'), id = randomUUID();
  db.prepare('UPDATE otp SET used=1 WHERE user_id IS ? AND purpose=? AND channel=? AND used=0').run(userId, purpose, channel);
  db.prepare('INSERT INTO otp(id,user_id,purpose,channel,target,code,created_at,expires_at) VALUES(?,?,?,?,?,?,?,?)')
    .run(id, userId, purpose, channel, target, hash(id + code), now(), now() + ttlMin * 60e3);
  const what = {verify_email: 'confirmar seu e-mail', verify_recovery: 'confirmar seu e-mail de recuperação', verify_phone: 'confirmar seu telefone',
    login_recovery: 'recuperar o acesso à sua conta', reset_password: 'redefinir sua senha', login_code: 'entrar na sua conta',
    verify_discord: 'ligar seu Discord'}[purpose] || 'continuar';
  if (channel === 'discord') {
    await sendDiscord(target, {kind: 'code', title: 'Seu código para ' + what, code, ttlMin, text: `Ele vale ${ttlMin} minutos. Não compartilhe com ninguém.`});
  } else if (channel === 'phone') {
    await sendWhatsApp(target, `Kukylink: seu código para ${what} é ${code}. Vale ${ttlMin} minutos.`, {code, purpose: 'Para ' + what, ttlMin});
  } else {
    await sendMail(target, `${code} é seu código Kukylink`, `Use o código abaixo para ${what}. Ele vale por ${ttlMin} minutos.\n\nSe não foi você que pediu, ignore este e-mail e troque sua senha.`,
      {title: `Seu código para ${what}`, code});
  }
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

// ---------- outgoing e-mail and WhatsApp ----------
const sealedSetting = k => { const v = getSetting(k); try { return v ? unseal(v) : ''; } catch { return ''; } };
const PLAIN = ['smtp_host', 'smtp_port', 'smtp_user', 'smtp_from', 'google_client_id', 'discord_client_id', 'discord_guild_id'];
const SEALED = ['smtp_pass', 'google_client_secret', 'discord_client_secret', 'discord_bot_token'];
export const secretSetting = k => sealedSetting(k);
export function channelsConfig() {
  const c = {};
  for (const k of PLAIN) c[k] = getSetting(k) || '';
  for (const k of SEALED) c[k + '_set'] = !!getSetting(k);
  c.smtp_port ||= '587';
  return c;
}
export function saveChannels(b) {
  for (const k of PLAIN) if (k in b) setSetting(k, String(b[k] || '').trim().slice(0, 200));
  for (const k of SEALED) if (b[k]) setSetting(k, seal(String(b[k]).trim()));
  transport = null;
  if (b.discord_bot_token) dcConfigure().catch(() => {});
}
export const emailReady = () => !!(getSetting('smtp_host') && getSetting('smtp_user') && getSetting('smtp_pass'));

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
// The outbox never stores codes: subjects that start with one are masked.
const safeSubject = s => s.replace(/^\d{6}/, '••••••');

// HTML e-mail in the site's palette. Table layout and inline styles, so it renders in Gmail, Outlook and Apple Mail.
const he = s => String(s).replace(/[&<>"']/g, c => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'}[c]));
const C = {bg: '#121015', card: '#1b1820', inner: '#24202a', line: '#36303d', text: '#f5ead8', muted: '#a79fae', accent: '#ff6a00'};
const FONT = `-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif`;
// kind 'security' (default): sober security notice. kind 'drippy': same palette, but with Drippy's picture, a greeting,
// her signature and a preferences footer instead of the security line (plan news, payment notices, test notices).
export const DRIPPY_IMG = {sorriso: BASE + '/static/mail/drippy-sorriso.jpg', coracao: BASE + '/static/mail/drippy-coracao.jpg'};
const firstName = n => String(n || '').trim().split(/\s+/)[0].slice(0, 40);
export function renderEmail({title, text, code, button, preheader, kind = 'security', image, name}) {
  const drippy = kind === 'drippy';
  const paras = text.split(/\n{2,}/).map(p => `<p style="margin:0 0 16px;font:15px/1.6 ${FONT};color:${C.text}">${he(p).replace(/\n/g, '<br>')}</p>`).join('');
  const codeBox = code ? `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:8px 0 24px"><tr><td align="center" style="background:${C.inner};border:1px solid ${C.line};border-radius:12px;padding:22px 12px">
<div style="font:600 12px/1 ${FONT};letter-spacing:2px;text-transform:uppercase;color:${C.muted};margin-bottom:12px">Seu código</div>
<div style="font:700 38px/1 'SFMono-Regular',Menlo,Consolas,monospace;letter-spacing:10px;color:${C.accent};-webkit-user-select:all;user-select:all;cursor:text;padding:6px 0">${he(code)}</div>
<div style="font:12px/1.5 ${FONT};color:${C.muted};margin-top:12px">Toque no código para selecionar e copiar.<br>No celular, o app de e-mail costuma mostrar o botão <b style="color:${C.text}">Copiar código</b> na notificação.</div></td></tr></table>` : '';
  const btn = button ? `<table role="presentation" cellpadding="0" cellspacing="0" style="margin:8px 0 24px"><tr><td style="border-radius:10px;background:${C.accent}">
<a href="${he(button.url)}" style="display:inline-block;padding:14px 28px;font:600 15px/1 ${FONT};color:#140c05;text-decoration:none;border-radius:10px">${he(button.label)}</a></td></tr></table>
<p style="margin:0 0 16px;font:12px/1.5 ${FONT};color:${C.muted}">Se o botão não funcionar, copie este endereço no navegador:<br><a href="${he(button.url)}" style="color:${C.accent};word-break:break-all">${he(button.url)}</a></p>` : '';
  return `<!doctype html><html lang="pt-BR"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="color-scheme" content="dark"><meta name="supported-color-schemes" content="dark"><title>${he(title)}</title></head>
<body style="margin:0;padding:0;background:${C.bg}">
<div style="display:none;max-height:0;overflow:hidden;opacity:0">${he(preheader || title)}</div>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:${C.bg}"><tr><td align="center" style="padding:32px 16px">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:520px">
<tr><td style="padding:0 4px 20px"><span style="font:800 22px/1 ${FONT};color:${C.text};letter-spacing:-.5px">kuky</span><span style="font:800 22px/1 ${FONT};color:${C.accent};letter-spacing:-.5px">link</span></td></tr>
<tr><td style="background:${C.card};border:1px solid ${C.line};border-radius:16px;padding:32px 28px">
${drippy ? `<table role="presentation" cellpadding="0" cellspacing="0" style="margin:0 0 22px"><tr><td style="padding-right:14px"><img src="${he(image || DRIPPY_IMG.sorriso)}" width="72" height="72" alt="Drippy" style="display:block;width:72px;height:72px;border-radius:50%;border:3px solid ${C.accent}"></td>
<td><div style="font:700 16px/1.3 ${FONT};color:${C.text}">Drippy</div><div style="font:13px/1.4 ${FONT};color:${C.muted}">do Kukylink</div></td></tr></table>`
    : `<div style="height:4px;width:48px;background:${C.accent};border-radius:2px;margin-bottom:22px"></div>`}
<h1 style="margin:0 0 18px;font:700 22px/1.3 ${FONT};color:${C.text}">${he(title)}</h1>
${drippy ? `<p style="margin:0 0 16px;font:15px/1.6 ${FONT};color:${C.text}">Oi${firstName(name) ? ', ' + he(firstName(name)) : ''}! 🧡</p>` : ''}
${code ? paras.split('</p>')[0] + '</p>' + codeBox + paras.split('</p>').slice(1).join('</p>') : paras}${btn}
${drippy ? `<p style="margin:8px 0 0;font:italic 15px/1.6 ${FONT};color:${C.text}">Beijos,<br><b style="font-style:normal">Drippy 🐝</b></p>` : ''}
</td></tr>
<tr><td style="padding:16px 0 0"><table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr><td style="background:#221a14;border:1px solid #5a3417;border-radius:14px;padding:18px 20px">
<div style="font:700 15px/1.4 ${FONT};color:${C.text};margin-bottom:6px">Que tal agradecer a equipe com um cafezinho?</div>
<div style="font:13px/1.6 ${FONT};color:${C.muted}">O Kukylink é grátis. Um Pix de qualquer valor (até 1 real pro pãozinho 🥖) ajuda a manter tudo no ar.<br>
Chave Pix: <b style="color:${C.text}">${he(PIX.key)}</b> · ${he(PIX.name)}</div>
<a href="${BASE}/cafe" style="display:inline-block;margin-top:10px;font:600 13px/1 ${FONT};color:${C.accent};text-decoration:none">Ver QR code do Pix →</a></td></tr></table></td></tr>
<tr><td style="padding:20px 8px 0;font:12px/1.6 ${FONT};color:${C.muted}">${drippy ? `Você recebe isso porque tem conta no Kukylink. Preferências: <a href="${BASE}/painel/seguranca#avisos" style="color:${C.muted}">${BASE.replace(/^https?:\/\//, '')}/painel/seguranca</a><br>Kukylink v${VERSION} · mensagem automática, não responda.` : `Este é um e-mail automático de segurança do Kukylink v${VERSION}, não responda.`}<br>
Dúvidas? <a href="${BASE}/suporte" style="color:${C.accent}">Fale com o suporte</a> · <a href="${BASE}/privacidade" style="color:${C.muted}">Privacidade</a></td></tr>
</table></td></tr></table></body></html>`;
}

// Message bodies are never stored; the outbox only keeps who/what/when for the admin.
export async function sendMail(to, subject, text, {title, code, button, kind = 'security', image, name} = {}) {
  const drippy = kind === 'drippy';
  if (!emailReady()) { logOut('email', to, safeSubject(subject), 'não configurado'); throw new Error('O envio de e-mail ainda não está configurado neste servidor.'); }
  const from = getSetting('smtp_from') || `Kukylink <${getSetting('smtp_user')}>`;
  const plain = (code ? `Seu código: ${code}\n\n` : '') + (drippy ? `Oi${firstName(name) ? ', ' + firstName(name) : ''}! 🧡\n\n` : '') + text + (drippy ? '\n\nBeijos,\nDrippy 🐝' : '') + (button ? `\n\n${button.label}: ${button.url}` : '') + `\n\nCurtiu o Kukylink? Pague um cafezinho pra equipe: Pix ${PIX.key} (${PIX.name}) · ${BASE}/cafe\n\nKukylink v${VERSION} · ${BASE}\n${drippy ? `Você recebe isso porque tem conta no Kukylink. Preferências: ${BASE}/painel/seguranca#avisos` : 'Este é um e-mail automático de segurança.'}`;
  try {
    await mailer().sendMail({from, to, subject, text: plain, html: renderEmail({title: title || subject, text, code, button, kind, image, name, preheader: code ? `${code} é o seu código do Kukylink` : undefined})});
    logOut('email', to, safeSubject(subject), 'enviado');
  } catch (e) { logOut('email', to, safeSubject(subject), 'erro', e.message); throw new Error('Não foi possível enviar o e-mail agora. Tente de novo em instantes.'); }
}

// WhatsApp goes through the local kukylink-whatsapp service (see whatsapp/wa.mjs).
const WA_URL = (process.env.KUKYLINK_WA_URL || 'http://127.0.0.1:18790').replace(/\/$/, '');
const WA_TOKEN_FILE = process.env.KUKYLINK_WA_TOKEN_FILE || '/var/lib/kukylink-wa/token';
const waToken = () => { try { return fs.readFileSync(WA_TOKEN_FILE, 'utf8').trim(); } catch { return null; } };
let waCache = {at: 0, s: {state: 'offline'}};
export async function waCall(method, p, body) {
  const t = waToken();
  if (!t) throw new Error('O serviço de WhatsApp não está instalado neste servidor.');
  const r = await fetch(WA_URL + p, {method, signal: AbortSignal.timeout(method === 'GET' ? 3000 : 20000),
    headers: {Authorization: 'Bearer ' + t, 'Content-Type': 'application/json'}, body: body ? JSON.stringify(body) : undefined});
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error || 'WhatsApp HTTP ' + r.status);
  return j;
}
export async function waStatus() {
  try { waCache = {at: Date.now(), s: await waCall('GET', '/status')}; }
  catch (e) { waCache = {at: Date.now(), s: {state: 'offline', error: e.message}}; }
  return waCache.s;
}
export const waReady = () => waCache.s.state === 'open';
export const phoneReady = () => waReady();
setInterval(() => { if (waToken()) waStatus(); }, 15000).unref();
if (waToken()) waStatus();
export async function sendWhatsApp(to, text, card = null, subject = 'código') {
  if (!waReady()) { logOut('whatsapp', to, subject, 'não conectado'); throw new Error('O envio por WhatsApp não está disponível agora.'); }
  try { await waCall('POST', '/send', {to, text, card: card && {...card, version: VERSION, pix: {key: PIX.key, name: PIX.name, code: PIX_CODE}}}); logOut('whatsapp', to, subject, 'enviado'); }
  catch (e) { logOut('whatsapp', to, subject, 'erro', e.message); throw new Error(/não tem WhatsApp/.test(e.message) ? 'Este número não tem WhatsApp.' : 'Não foi possível enviar pelo WhatsApp agora. Tente de novo.'); }
}

// Discord goes through the local kukylink-discord bot (see discord/dc.mjs), same design as WhatsApp.
const DC_URL = (process.env.KUKYLINK_DC_URL || 'http://127.0.0.1:18791').replace(/\/$/, '');
const DC_TOKEN_FILE = process.env.KUKYLINK_DC_TOKEN_FILE || '/var/lib/kukylink-dc/token';
const dcToken = () => { try { return fs.readFileSync(DC_TOKEN_FILE, 'utf8').trim(); } catch { return null; } };
let dcCache = {state: 'offline'};
export async function dcCall(method, p, body, timeout) {
  const t = dcToken();
  if (!t) throw new Error('O bot do Discord não está instalado neste servidor.');
  const r = await fetch(DC_URL + p, {method, signal: AbortSignal.timeout(timeout || (method === 'GET' ? 3000 : 20000)),
    headers: {Authorization: 'Bearer ' + t, 'Content-Type': 'application/json'}, body: body ? JSON.stringify(body) : undefined});
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error || 'Discord HTTP ' + r.status);
  return j;
}
// Hands the bot token (kept sealed in the settings) to the bot service.
export async function dcConfigure() {
  const token = sealedSetting('discord_bot_token');
  if (token) await dcCall('POST', '/config', {token, guild: getSetting('discord_guild_id') || '', base: BASE});
}
export async function dcStatus() {
  try {
    let s = await dcCall('GET', '/status');
    if (s.state === 'unconfigured' && getSetting('discord_bot_token')) { await dcConfigure(); s = await dcCall('GET', '/status'); }
    dcCache = s;
  } catch (e) { dcCache = {state: 'offline', error: e.message}; }
  return dcCache;
}
export const dcReady = () => dcCache.state === 'open';
setInterval(() => { if (dcToken()) dcStatus(); }, 15000).unref();
if (dcToken()) dcStatus();
export async function sendDiscord(userId, msg) {
  const subject = msg.kind === 'code' ? 'código' : msg.title;
  if (!dcReady()) { logOut('discord', userId, subject, 'não conectado'); throw new Error('O envio pelo Discord não está disponível agora.'); }
  try { await dcCall('POST', '/send', {user: userId, ...msg, version: VERSION, base: BASE}); logOut('discord', userId, subject, 'enviado'); }
  catch (e) { logOut('discord', userId, subject, 'erro', e.message); throw new Error('Não foi possível enviar pelo Discord. Confira se você está no servidor do Kukylink no Discord.'); }
}
// Adds someone who connected Discord to the Kukylink server, so the bot can send them direct messages.
export async function dcJoin(userId, accessToken) { try { await dcCall('POST', '/join', {user: userId, access_token: accessToken}); } catch {} }

// Login with Google / Discord is offered only when the admin filled in the keys.
export const googleReady = () => !!(getSetting('google_client_id') && getSetting('google_client_secret'));
export const discordLoginReady = () => !!(getSetting('discord_client_id') && getSetting('discord_client_secret'));

// Where a user can get security notices, and whether each one is on.
export function noticeChannels(u) {
  return [
    {id: 'email', label: 'E-mail', on: !!u.notify_email, ready: true, target: u.email},
    {id: 'whatsapp', label: 'WhatsApp', on: !!u.notify_whatsapp, ready: !!(u.phone && u.phone_verified), target: u.phone},
    {id: 'discord', label: 'Discord', on: !!u.notify_discord, ready: !!u.discord_id, target: u.discord_id}
  ];
}

// Notice on the channels the user picked (default: every channel they have). Never throws.
// notify(u, subject, text, opts?)
//   u        user row (at least {id}); reloaded with getUserSec.
//   subject  'Kukylink: ...' (the prefix is dropped for the title).
//   text     plain text, paragraphs split by a blank line. For kind 'drippy' do not add a greeting or signature: they are added.
//   opts.kind    'security' (default, sober, button to /painel/seguranca) or 'drippy' (Drippy's voice and picture, no security line).
//   opts.button  {label, url}: the call to action (drippy only; default "Abrir o painel" -> /painel). url should be absolute (BASE + path).
//   opts.image   absolute URL of the header picture (drippy only; default DRIPPY_IMG.sorriso, also DRIPPY_IMG.coracao).
// Old calls with three arguments keep the security look.
export async function notify(u, subject, text, opts = {}) {
  u = getUserSec(u.id) || u;
  const drippy = opts.kind === 'drippy';
  const bare = subject.replace(/^Kukylink: /, ''), url = BASE + '/painel/seguranca';
  const title = drippy ? bare.charAt(0).toUpperCase() + bare.slice(1) : bare;
  const button = drippy ? (opts.button?.url && opts.button?.label ? {label: String(opts.button.label), url: String(opts.button.url)} : {label: 'Abrir o painel', url: BASE + '/painel'}) : {label: 'Ver a segurança da conta', url};
  const image = drippy && /^https?:\/\//.test(String(opts.image || '')) ? String(opts.image) : DRIPPY_IMG.sorriso;
  const hi = `Oi${firstName(u.name) ? ', ' + firstName(u.name) : ''}! 🧡`;
  const chans = noticeChannels(u).filter(c => c.on && c.ready);
  // Nobody is left without notices: with every channel off, e-mail still gets them.
  if (!chans.length) chans.push({id: 'email', target: u.email});
  const jobs = chans.map(async c => {
    if (c.id === 'email') {
      const to = [u.email, u.recovery_email_verified ? u.recovery_email : null].filter(Boolean);
      for (const t of new Set(to)) await sendMail(t, title, text, drippy ? {title, button, kind: 'drippy', image, name: u.name} : {title, button}).catch(() => {});
    }
    if (c.id === 'whatsapp' && waReady())
      await sendWhatsApp(c.target, drippy ? `🐝 *${title}*\n\n${hi}\n\n${text}\n\nBeijos, Drippy 🐝\n\n👉 ${button.label}: ${button.url}`
        : `🔔 *Kukylink · Aviso de segurança*\n\n*${title}*\n\n${text}\n\n🔐 Ver a segurança da conta: ${url}\n\n_Kukylink v${VERSION} · mensagem automática_`, null, title).catch(() => {});
    if (c.id === 'discord' && dcReady()) await sendDiscord(c.target, drippy ? {kind: 'drippy', title, text: `${hi}\n\n${text}\n\nBeijos, Drippy 🐝`, url: button.url, label: button.label, image}
      : {kind: 'notice', title, text, url}).catch(() => {});
  });
  await Promise.all(jobs);
}
// "Someone entered your account" notice, with a rough description of the browser.
export function browserName(ua = '') {
  const b = /Edg\//.test(ua) ? 'Edge' : /OPR\/|Opera/.test(ua) ? 'Opera' : /Firefox\//.test(ua) ? 'Firefox' : /Chrome\//.test(ua) ? 'Chrome' : /Safari\//.test(ua) ? 'Safari' : 'navegador';
  const o = /Android/.test(ua) ? 'Android' : /iPhone|iPad/.test(ua) ? 'iPhone/iPad' : /Windows/.test(ua) ? 'Windows' : /Mac OS X/.test(ua) ? 'Mac' : /Linux/.test(ua) ? 'Linux' : '';
  return o ? `${b} no ${o}` : b;
}
export function notifyLogin(userId, req, how) {
  const u = getUserSec(userId);
  if (!u) return;
  const when = new Date().toLocaleString('pt-BR', {timeZone: 'America/Sao_Paulo'});
  notify(u, 'Kukylink: novo acesso à sua conta', `Alguém entrou na sua conta ${how}.\nQuando: ${when}\nOnde: ${browserName(req.get('user-agent'))}${place(req.ip) ? ', perto de ' + place(req.ip) : ''} (IP ${req.ip})\n\nSe foi você, pode ignorar. Se não foi, troque sua senha e encerre as outras sessões em ${BASE}/painel/seguranca`).catch(() => {});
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

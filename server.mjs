import express from 'express';
import {VERSION, agentVersion, newer} from './src/version.mjs';
import {StreamableHTTPServerTransport} from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import {fileURLToPath} from 'node:url';
import {readFileSync, readdirSync, statSync} from 'node:fs';
import {spawn} from 'node:child_process';
import {createGunzip} from 'node:zlib';
import {randomInt, createHash} from 'node:crypto';
import {db, hash, secret, now, randomUUID, hashPassword, checkPassword, audit, cleanup} from './src/db.mjs';
import {BASE, loadSession, requireUser, requireAdmin, checkCsrf, startSession, endSession, limited} from './src/session.mjs';
import {mountOAuth, bearerUser, metadataUrlFor} from './src/oauth.mjs';
import {buildServer} from './src/mcp.mjs';
import {poll, result, presence, pendingApprovals, decide, endAdmin, adminStatus, endTela, telaStatus, startTelaOwner, dispatch, trustStatus, endTrust, pushSettings, cleanPerms, PERMS_ALL, PERMS_DEFAULT, setPaused, setPausedAll} from './src/hub.mjs';
import * as V from './src/views.mjs';
import * as T from './src/traffic.mjs';
import QRCode from 'qrcode';
import {PIX, PIX_CODE, pixCode} from './src/pix.mjs';
import {mountAccount, afterPassword, welcome, securityStatus} from './src/account.mjs';
import {cleanupSecurity, notify, notifyLogin, getUserSec} from './src/security.mjs';
import {mountSocial} from './src/social.mjs';
import {place} from './src/geo.mjs';
import {startBackups, listBackups, KEEP_DAYS} from './src/backup.mjs';
import {TERMS_UPDATED} from './src/db.mjs';
import * as P from './src/plans.mjs';
import {mountCommunity, loadDrippy, syncRoles} from './src/community.mjs';
import {dcCall, dcStatus} from './src/security.mjs';
import {DRIPPY_IMG} from './src/security.mjs'; // frente B: Drippy pictures for friendly notices
import * as B from './src/blog.mjs'; // FRENTE C
import * as VB from './src/views-blog.mjs'; // FRENTE C
import * as Bill from './src/billing.mjs'; // FRENTE D
import * as Bugs from './src/bugs.mjs';
import * as PayGw from './src/gateway-mercadopago.mjs';
import * as VBill from './src/views-billing.mjs'; // FRENTE D

const PORT = Number(process.env.PORT || 18771);
const SIGNUP = (process.env.KUKYLINK_SIGNUP || process.env.DRIPPY_SIGNUP) === 'open' ? 'open' : 'invite';
const CHALLENGE_FILE = process.env.KUKYLINK_CHALLENGE_FILE || '/var/lib/drippy-mcp/openai-apps-challenge.txt';
const started = now();
const app = express();
app.disable('x-powered-by');
app.set('trust proxy', 'loopback');

app.use((req, res, next) => {
  res.set({'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer', 'Cache-Control': 'no-store',
    'Content-Security-Policy': "default-src 'self'; img-src 'self' data:; style-src 'self'; script-src 'self'; frame-ancestors 'none'; base-uri 'none'"});
  next();
});
// Public API endpoints (MCP, OAuth metadata/token) are called cross-origin by browser-based clients; they never use cookies.
const cors = (req, res, next) => {
  res.set({'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'Authorization, Content-Type, Mcp-Session-Id, Mcp-Protocol-Version, Last-Event-ID',
    'Access-Control-Expose-Headers': 'WWW-Authenticate, Mcp-Session-Id', 'Access-Control-Allow-Methods': 'GET, POST, DELETE, OPTIONS'});
  if (req.method === 'OPTIONS') return res.sendStatus(204);
  next();
};
app.use(T.meter);
app.use(['/mcp', '/.well-known', '/oauth/token', '/oauth/register', '/oauth/revoke'], cors);

app.use('/static', express.static(fileURLToPath(new URL('./public/static', import.meta.url)), {maxAge: '1h'}));
// Agent for `npx`. The /drippy* paths stay for agents installed before the rename (they self-update from them).
const TGZ = fileURLToPath(new URL('./public/downloads/kukylink.tgz', import.meta.url));
const AGENT = fileURLToPath(new URL('./client-node/kukylink.mjs', import.meta.url));
app.get(['/kukylink.tgz', '/drippy.tgz'], (_q, r) => r.sendFile(TGZ, {headers: {'Content-Type': 'application/gzip', 'Cache-Control': 'public, max-age=60'}}));
app.get(['/kukylink/versao', '/drippy/versao'], (_q, r) => r.set('Access-Control-Allow-Origin', '*').json({version: agentVersion()}));
app.get(['/kukylink/kukylink.mjs', '/drippy/drippy.mjs'], (_q, r) => r.type('text/javascript').sendFile(AGENT));
// Native agent (agent-rs): binaries, the signed manifest and the one-line installers. The files are put in RS_DIR by
// deploy/agente-rs.sh at release time (they are not in git). Only plain file names are served.
const RS_DIR = process.env.KUKYLINK_RS_DIR || (process.env.DRIPPY_DB ? process.env.DRIPPY_DB.replace(/[^/]*$/, '') + 'kukylink-rs' : '');
const RS_FILE = /^(manifest\.json|manifest\.sig|kukylink-[a-z0-9_]+(-[a-z0-9_]+){1,3}(\.exe)?)$/;
app.get('/kukylink/rs/:file', (q, r) => {
  if (!RS_DIR || !RS_FILE.test(q.params.file)) return r.sendStatus(404);
  const bin = q.params.file.startsWith('kukylink-');
  r.sendFile(q.params.file, {root: RS_DIR, dotfiles: 'deny', headers: {'Access-Control-Allow-Origin': '*', 'Cache-Control': bin ? 'public, max-age=3600' : 'no-cache',
    ...(bin ? {'Content-Type': 'application/octet-stream', 'Content-Disposition': `attachment; filename="${q.params.file}"`} : q.params.file.endsWith('.json') ? {'Content-Type': 'application/json'} : {'Content-Type': 'text/plain'})}}, e => { if (e && !r.headersSent) r.sendStatus(404); });
});
const INSTALLERS = {'/instalar.sh': ['instalar.sh', 'text/x-shellscript'], '/instalar.ps1': ['instalar.ps1', 'text/plain']};
for (const [route, [file, type]] of Object.entries(INSTALLERS)) {
  const body = readFileSync(fileURLToPath(new URL('./public/downloads/' + file, import.meta.url)), 'utf8').replaceAll('__BASE__', BASE);
  app.get(route, (_q, r) => r.set('Cache-Control', 'no-cache').type(type).send(body));
}
// OpenAI app directory domain verification: the token pasted from the developer portal, as plain text.
app.get('/.well-known/openai-apps-challenge', (_q, r) => {
  let t = ''; try { t = readFileSync(CHALLENGE_FILE, 'utf8').trim(); } catch {}
  t ? r.type('text/plain').send(t) : r.sendStatus(404);
});
// Claude Code marketplace as a read-only git repo (smart HTTP, fetch only):
//   /plugin marketplace add https://mcp.kuky.solutions/claude.git
const REPO = fileURLToPath(new URL('./public/claude.git', import.meta.url));
const pkt = l => (l.length + 4).toString(16).padStart(4, '0') + l;
// git runs with a neutral environment: no user config, nothing from the service account leaks to clients.
const gitEnv = v2 => ({PATH: process.env.PATH, HOME: REPO, XDG_CONFIG_HOME: REPO, GIT_CONFIG_NOSYSTEM: '1', ...(v2 ? {GIT_PROTOCOL: 'version=2'} : {})});
app.get('/claude.git/info/refs', (req, res) => {
  if (req.query.service !== 'git-upload-pack') return res.status(403).send('somente leitura');
  const v2 = /version=2/.test(req.get('git-protocol') || '');
  const p = spawn('git', ['upload-pack', '--stateless-rpc', '--advertise-refs', REPO], {env: gitEnv(v2)});
  res.set({'Content-Type': 'application/x-git-upload-pack-advertisement', 'Cache-Control': 'no-cache'});
  if (!v2) res.write(pkt('# service=git-upload-pack\n') + '0000');
  p.stdout.pipe(res); p.on('error', () => res.end());
});
app.post('/claude.git/git-upload-pack', (req, res) => {
  const v2 = /version=2/.test(req.get('git-protocol') || '');
  const p = spawn('git', ['upload-pack', '--stateless-rpc', REPO], {env: gitEnv(v2)});
  res.set({'Content-Type': 'application/x-git-upload-pack-result', 'Cache-Control': 'no-cache'});
  const body = req.get('content-encoding') === 'gzip' ? req.pipe(createGunzip()) : req;
  body.on('error', () => p.kill()); body.pipe(p.stdin);
  p.stdout.pipe(res); p.on('error', () => res.end());
});
app.use('/downloads', express.static(fileURLToPath(new URL('./public/downloads', import.meta.url)), {
  setHeaders: res => res.set('Cache-Control', 'public, max-age=300')
}));
app.use('/node/result', express.json({limit: '8mb'}));
app.use('/node/bug', express.json({limit: '14mb'})); // bug reports: up to 4 pictures of 2.5 MB in base64
app.use('/pagamentos/webhook', express.json({limit: '32kb'})); // FRENTE D: gateway notice (tiny: only ids; the signature covers headers and query, not the body)
app.use(express.json({limit: '3mb'}));
app.use(express.urlencoded({extended: false, limit: '64kb'}));
app.use(loadSession);

function validCpf(d) {
  if (!/^\d{11}$/.test(d) || /^(\d)\1{10}$/.test(d)) return false;
  const dv = n => { let t = 0; for (let i = 0; i < n; i++) t += Number(d[i]) * (n + 1 - i); const r = (t * 10) % 11; return r === 10 ? 0 : r; };
  return dv(9) === Number(d[9]) && dv(10) === Number(d[10]);
}
app.get('/health', (_q, r) => r.json({service: 'kukylink', version: VERSION, agent: agentVersion(), status: 'ok'}));
app.get('/', (req, res) => res.send(V.landing(req.user)));
app.get('/baixar', (req, res) => res.send(V.downloadPage(req.user)));
app.get('/apps', (req, res) => res.send(V.appsPage(req.user)));
app.get('/seguranca', (req, res) => res.send(V.securityPage(req.user)));
app.get(['/privacidade', '/privacy'], (req, res) => res.send(V.privacyPage(req.user)));
app.get(['/termos', '/terms'], (req, res) => res.send(V.termsPage(req.user)));
app.get(['/guia', '/docs'], (req, res) => res.send(V.guidePage(req.user)));
startBackups();
// ---------- "pague um cafezinho" (Pix donation) ----------
const PIX_QR = 'data:image/svg+xml;base64,' + Buffer.from(await QRCode.toString(PIX_CODE, {type: 'svg', margin: 1})).toString('base64');
// any amount is welcome: ?valor=1 or 2,50 puts it in the code; without it the bank app asks for the value
const cents = v => { const n = Math.round(Number(String(v || '').replace(/[^\d,.]/g, '').replace(',', '.')) * 100); return n >= 1 && n <= 1e6 ? n : null; };
for (const p of ['/cafe', '/pix', '/doar']) app.get(p, async (req, res) => {
  const amount = cents(req.query.valor);
  if (!amount) return res.send(V.cafePage(req.user, {qr: PIX_QR, code: PIX_CODE, pix: PIX, bad: req.query.valor !== undefined && req.query.valor !== ''}));
  const code = pixCode({amount});
  const qr = 'data:image/svg+xml;base64,' + Buffer.from(await QRCode.toString(code, {type: 'svg', margin: 1})).toString('base64');
  res.send(V.cafePage(req.user, {qr, code, pix: PIX, amount}));
});
app.get(['/suporte', '/support'], (req, res) => res.send(V.supportPage(req.user, {sent: req.query.ok === '1', csrf: req.csrf})));
app.post('/suporte', (req, res) => {
  const b = req.body || {}, again = error => res.status(400).send(V.supportPage(req.user, {error, csrf: req.csrf}));
  if (b.site) return res.redirect(303, '/suporte?ok=1'); // honeypot
  if (req.user && b._csrf !== req.csrf) return again('Sessão expirada. Tente de novo.');
  if (limited('support:' + req.ip, 5, 3600e3)) return again('Muitas mensagens. Tente mais tarde.');
  const email = String(b.email || '').trim().slice(0, 120), message = String(b.mensagem || '').trim().slice(0, 4000);
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return again('Informe um e-mail válido.');
  if (message.length < 10) return again('Escreva um pouco mais sobre o problema.');
  db.prepare('INSERT INTO support(ts, user_id, name, email, message) VALUES(?,?,?,?,?)').run(now(), req.user?.id || null, String(b.nome || '').slice(0, 60), email, message);
  res.redirect(303, '/suporte?ok=1');
});
app.get('/status', (req, res) => res.send(V.statusPage({user: req.user, s: stats()})));

function stats() {
  const ids = db.prepare('SELECT id FROM devices').all();
  const up = (now() - started) / 1000;
  return {
    users: db.prepare('SELECT count(*) n FROM users').get().n, devices: ids.length,
    online: ids.filter(d => presence(d.id).online).length,
    actions24: db.prepare('SELECT count(*) n FROM audit WHERE ts>? AND device_id IS NOT NULL').get(now() - 864e5).n,
    uptime: up > 86400 ? `${Math.floor(up / 86400)} d` : up > 3600 ? `${Math.floor(up / 3600)} h` : `${Math.floor(up / 60)} min`, version: VERSION
  };
}

// ---------- accounts ----------
const safeNext = n => (typeof n === 'string' && n.startsWith('/') && !n.startsWith('//') ? n : '/painel');

app.get('/entrar', (req, res) => req.user ? res.redirect(303, safeNext(req.query.voltar)) : res.send(V.loginPage({next: safeNext(req.query.voltar), note: req.query.voltar && safeNext(req.query.voltar) !== '/painel' ? 'Entre para continuar: essa página é só para quem tem conta.' : ''})));
app.post('/entrar', (req, res) => {
  const email = String(req.body.email || '').trim().toLowerCase(), next = safeNext(req.body.voltar);
  if (limited('login:' + req.ip, 20, 900e3) || limited('login:' + email, 8, 900e3))
    return res.status(429).send(V.loginPage({next, email, error: 'Muitas tentativas. Espere 15 minutos.'}));
  const u = db.prepare('SELECT id, pass, disabled FROM users WHERE email=?').get(email);
  if (!u || u.disabled || !checkPassword(String(req.body.senha || ''), u.pass))
    return res.status(401).send(V.loginPage({next, email, error: 'E-mail ou senha incorretos.'}));
  if (afterPassword(req, res, u.id, next)) return; // two-step login: asks for the authenticator code
  startSession(res, u.id);
  audit(u.id, null, 'login', 'com e-mail e senha', 'ok');
  notifyLogin(u.id, req, 'com e-mail e senha');
  res.redirect(303, next);
});
app.post('/sair', checkCsrf, (req, res) => { endSession(req, res); res.redirect(303, '/'); });

app.get('/criar-conta', (req, res) => req.user ? res.redirect(303, '/painel')
  : res.send(V.signupPage({invite: req.query.convite || '', next: safeNext(req.query.voltar), mode: SIGNUP})));
app.post('/criar-conta', (req, res) => {
  const b = req.body, name = String(b.nome || '').trim().slice(0, 60), email = String(b.email || '').trim().toLowerCase();
  const pw = String(b.senha || ''), code = String(b.convite || '').trim(), next = safeNext(b.voltar);
  const again = error => res.status(400).send(V.signupPage({error, invite: code, name, email, next, mode: SIGNUP}));
  if (limited('signup:' + req.ip, 10, 3600e3)) return again('Muitas tentativas. Tente mais tarde.');
  if (!name || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return again('Preencha nome e um e-mail válido.');
  if (pw.length < 10) return again('A senha precisa ter pelo menos 10 caracteres.');
  const age = ageFrom(b.nascimento);
  if (age === null) return again('Preencha a sua data de nascimento.');
  if (age < 18) return again(MINOR_MSG);
  if (b.maior !== '1') return again('Marque a caixa confirmando que você tem 18 anos ou mais.');
  if (b.termos !== '1') return again('Para criar a conta, aceite os Termos de uso e a Política de privacidade.');
  if (db.prepare('SELECT 1 FROM users WHERE email=?').get(email)) return again('Já existe uma conta com esse e-mail.');
  if (SIGNUP === 'invite') {
    const inv = db.prepare('SELECT * FROM invites WHERE code=? AND uses_left>0 AND (expires_at IS NULL OR expires_at>?)').get(code, now());
    if (!inv) return again('Convite inválido ou já usado.');
    db.prepare('UPDATE invites SET uses_left=uses_left-1 WHERE code=?').run(code);
  }
  const id = randomUUID();
  db.prepare('INSERT INTO users(id,email,name,pass,is_admin,disabled,created_at,adult_at,terms_at) VALUES(?,?,?,?,0,0,?,?,?)').run(id, email, name, hashPassword(pw), now(), now(), now());
  audit(id, null, 'conta_criada', code ? 'convite ' + code : '', 'ok');
  startSession(res, id);
  welcome(id);
  // New accounts go to the Security page first, unless they came from an AI app's login.
  res.redirect(303, next === '/painel' ? '/painel/seguranca?m=novo' : next);
});

// ---------- age (ECA Digital) ----------
// Simple self-declaration: allowed here because Kukylink has no adult-only content (art. 9 bans it only for that).
// The birth date is used for this check and thrown away; only "declared 18+ at" is stored (art. 13).
const MINOR_MSG = 'O Kukylink é só para maiores de 18 anos, porque dá a uma IA acesso aos arquivos e comandos de um computador. Se você tem menos de 18, peça para um adulto responsável usar com você.';
function ageFrom(v) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(v || ''));
  if (!m) return null;
  const [y, mo, d] = m.slice(1).map(Number);
  const t = new Date().toLocaleDateString('sv-SE', {timeZone: 'America/Sao_Paulo'}).split('-').map(Number);
  if (y < 1900 || mo < 1 || mo > 12 || d < 1 || d > 31 || y > t[0]) return null;
  return t[0] - y - (t[1] < mo || (t[1] === mo && t[2] < d) ? 1 : 0);
}
const ageNext = v => { const n = safeNext(v); return n.startsWith('/idade') ? '/painel' : n; };
app.get('/idade', (req, res) => {
  if (!req.user) return res.redirect(303, '/entrar');
  if (req.user.age === 'ok') return res.redirect(303, ageNext(req.query.voltar));
  res.send(V.agePage({user: req.user, csrf: req.csrf, next: ageNext(req.query.voltar), blocked: req.user.age === 'minor'}));
});
app.post('/idade', checkCsrf, (req, res) => {
  if (!req.user) return res.redirect(303, '/entrar');
  if (req.user.age !== 'pending') return res.redirect(303, '/idade');
  const next = ageNext(req.body.voltar), age = ageFrom(req.body.nascimento);
  const again = error => res.status(400).send(V.agePage({user: req.user, csrf: req.csrf, next, error}));
  if (age === null) return again('Preencha a sua data de nascimento.');
  if (age >= 18) {
    if (req.body.maior !== '1') return again('Marque a caixa confirmando que você tem 18 anos ou mais.');
    db.prepare('UPDATE users SET adult_at=? WHERE id=?').run(now(), req.user.id);
    audit(req.user.id, null, 'idade_confirmada', 'maior de 18', 'ok');
    return res.redirect(303, next);
  }
  // Under 18: a brand-new account (no computers yet, made in the last day) is simply not created; an older one is blocked.
  const u = db.prepare('SELECT created_at, (SELECT count(*) FROM devices WHERE user_id=users.id) n FROM users WHERE id=?').get(req.user.id);
  if (u.n === 0 && now() - u.created_at < 864e5) {
    deleteAccount(req.user.id); endSession(req, res);
    return res.send(V.errorPage('Conta não criada', MINOR_MSG));
  }
  db.prepare('UPDATE users SET minor=1 WHERE id=?').run(req.user.id);
  db.prepare('DELETE FROM sessions WHERE user_id=? AND csrf<>?').run(req.user.id, req.csrf);
  audit(req.user.id, null, 'idade_menor', 'conta bloqueada', 'ok');
  res.redirect(303, '/idade');
});
// ---------- terms, cookies and "Seus dados" ----------
// Signed in and 18+, terms not required yet: lets someone who does not accept the new terms still download and delete their data.
function requireAccount(req, res, next) {
  if (!req.user) return res.redirect(303, '/entrar?voltar=' + encodeURIComponent(req.originalUrl));
  if (req.user.age !== 'ok') return res.redirect(303, '/idade');
  next();
}
app.get('/termos/aceitar', (req, res) => {
  if (!req.user) return res.redirect(303, '/entrar');
  if (req.user.terms === 'ok') return res.redirect(303, safeNext(req.query.voltar));
  res.send(V.termsAcceptPage({user: req.user, csrf: req.csrf, next: safeNext(req.query.voltar)}));
});
app.post('/termos/aceitar', checkCsrf, (req, res) => {
  const next = safeNext(req.body.voltar);
  if (req.body.termos !== '1') return res.status(400).send(V.termsAcceptPage({user: req.user, csrf: req.csrf, next, error: 'Marque a caixa para aceitar.'}));
  db.prepare('UPDATE users SET terms_at=? WHERE id=?').run(now(), req.user.id);
  audit(req.user.id, null, 'termos_aceitos', new Date(TERMS_UPDATED).toISOString().slice(0, 10), 'ok');
  res.redirect(303, next);
});
const COOKIE_NAMES = ['__Host-drippy', 'drippy', '__Host-kl-mfa', 'kl-mfa', '__Host-kl-oauth', 'kl-oauth', '__Host-kl-code', 'kl-code'];
app.get('/cookies', (req, res) => res.send(V.cookiesPage({user: req.user, msg: req.query.m === 'apagados' ? 'Pronto: os cookies e dados do Kukylink neste navegador foram apagados.' : req.query.m === 'recusados' ? 'Cookies recusados. Você saiu da conta neste navegador.' : ''})));
// Refuse or wipe: ends this browser's session on the server and tells the browser to drop every cookie (and, with tudo=1, local storage too).
app.post('/cookies/apagar', (req, res) => {
  if (req.user && req.body?._csrf !== req.csrf) return res.status(403).send('Sessão expirada. Volte e tente de novo.');
  const all = req.body?.tudo === '1';
  if (req.user) endSession(req, res);
  for (const n of COOKIE_NAMES) res.append('Set-Cookie', `${n}=; Path=/; Max-Age=0${n.startsWith('__Host-') ? '; Secure' : ''}; HttpOnly; SameSite=Lax`);
  res.set('Clear-Site-Data', all ? '"cookies", "storage"' : '"cookies"');
  res.redirect(303, '/cookies?m=' + (all ? 'apagados' : 'recusados'));
});
function myData(uid) {
  const one = (q, ...a) => db.prepare(q).get(...a);
  const u = one('SELECT * FROM users WHERE id=?', uid);
  return {name: u.name, email: u.email, created_at: u.created_at, has_password: u.has_password !== 0, adult_at: u.adult_at, terms_at: u.terms_at,
    recovery: !!u.recovery_email, phone: !!u.phone, totp: !!u.totp_secret,
    ids: db.prepare('SELECT provider FROM identities WHERE user_id=?').all(uid).map(r => r.provider === 'google' ? 'Google' : r.provider === 'discord' ? 'Discord' : r.provider),
    sessions: one('SELECT count(*) n FROM sessions WHERE user_id=? AND expires_at>?', uid, now()).n,
    devices: one('SELECT count(*) n FROM devices WHERE user_id=?', uid).n,
    conns: one("SELECT count(DISTINCT client_id) n FROM oauth_tokens WHERE user_id=? AND kind='refresh'", uid).n,
    tokens: one('SELECT count(*) n FROM api_tokens WHERE user_id=?', uid).n,
    audit: one('SELECT count(*) n FROM audit WHERE user_id=?', uid).n,
    trafficDays: one('SELECT count(DISTINCT day) n FROM traffic WHERE user_id=?', uid).n,
    support: one('SELECT count(*) n FROM support WHERE user_id=?', uid).n,
    backups: listBackups().length, keep: KEEP_DAYS};
}
app.get('/painel/dados', requireAccount, (req, res) => res.send(V.dataPage({user: req.user, csrf: req.csrf, d: myData(req.user.id), flash: (f => (flashes.delete(req.csrf), typeof f === 'string' ? f : null))(flashes.get(req.csrf))})));
// Data portability (LGPD art. 18): everything tied to the account, minus passwords, secrets and token hashes.
app.get('/painel/dados/baixar', requireAccount, (req, res) => {
  exportWatch(req, 'meus_dados', 8);
  const uid = req.user.id, SECRET = /pass|secret|token|hash|csrf|totp|key|code|seal|^id$/i;
  const clean = rows => rows.map(r => Object.fromEntries(Object.entries(r).filter(([k]) => !SECRET.test(k))
    .map(([k, v]) => [k, /(_at|_seen|ts|last_used|expires|since|until)$/.test(k) && typeof v === 'number' && v > 1e12 ? new Date(v).toISOString() : v])));
  const all = (q, ...a) => clean(db.prepare(q).all(...a));
  const out = {
    gerado_em: new Date().toISOString(), servico: 'Kukylink (' + BASE + ')',
    observacao: 'Todos os dados ligados à sua conta. Senhas, segredos e chaves não entram (ficam só embaralhados no servidor). O conteúdo dos seus arquivos nunca é guardado.',
    conta: clean([db.prepare('SELECT * FROM users WHERE id=?').get(uid)])[0],
    formas_de_entrar: all('SELECT provider, email, username, created_at FROM identities WHERE user_id=?', uid),
    aparelhos_conectados: all('SELECT ip, ua navegador, created_at, last_seen, expires_at FROM sessions WHERE user_id=?', uid).map(r => ({...r, local_aproximado: place(r.ip)})),
    computadores: all('SELECT name, os, agent, created_at, last_seen, last_ip, settings FROM devices WHERE user_id=?', uid).map(r => ({...r, local_aproximado: place(r.last_ip)})),
    ias_conectadas: all("SELECT c.name, min(t.created_at) created_at FROM oauth_tokens t JOIN oauth_clients c ON c.id=t.client_id WHERE t.user_id=? AND t.kind='refresh' GROUP BY c.id", uid),
    chaves_de_acesso: all('SELECT name, created_at, last_used, full FROM api_tokens WHERE user_id=?', uid),
    registro_de_atividade: all('SELECT a.ts, d.name computador, a.action, a.detail, a.outcome FROM audit a LEFT JOIN devices d ON d.id=a.device_id WHERE a.user_id=? ORDER BY a.ts', uid),
    uso_de_rede: all('SELECT day, ip, reqs, bytes_in, bytes_out FROM traffic WHERE user_id=? ORDER BY day', uid),
    mensagens_ao_suporte: all('SELECT * FROM support WHERE user_id=?', uid),
    relatos_de_problema: Bugs.forUser(uid),
    copias_de_seguranca: `Seus dados também estão nas cópias de segurança diárias dos últimos ${KEEP_DAYS} dias (criptografadas). Depois disso cada cópia é destruída de vez.`
  };
  audit(uid, null, 'dados_baixados', '', 'ok');
  res.set('Content-Disposition', `attachment; filename="kukylink-meus-dados-${new Date().toISOString().slice(0, 10)}.json"`).type('application/json').send(JSON.stringify(out, null, 2));
});

app.post('/idade/apagar', checkCsrf, (req, res) => {
  if (req.user?.age !== 'minor') return res.redirect(303, '/idade');
  deleteAccount(req.user.id); endSession(req, res);
  res.send(V.errorPage('Conta apagada', 'Sua conta e todos os dados dela foram apagados.'));
});

// === FRENTE D === automatic billing (Mercado Pago), Drippy reminders and the cafezinho. Off without the key: manual Pix stays as is.
// Placed before the dashboard and plan routes so these handlers run first and fall through (next) when the gateway is off.
app.post('/planos/:plan/assinar', requireUser, checkCsrf, (req, res, next) =>
  Bill.enabled() && Object.hasOwn(P.PLANS, req.params.plan) ? res.redirect(303, `/pagamentos/${req.params.plan}/dados`) : next());
app.get('/planos/pedido/:id', requireUser, (req, res, next) => { const id = Bill.paymentForOrder(req.params.id, req.user.id); id ? res.redirect(303, '/pagamentos/p/' + id) : next(); });
app.get('/pagamentos/:plan/dados', requireUser, (req, res) => {
  if (!Bill.enabled() || !Object.hasOwn(P.PLANS, req.params.plan)) return res.redirect(303, '/planos');
  res.send(VBill.confirmPage({user: req.user, csrf: req.csrf, plan: req.params.plan}));
});
app.post('/pagamentos/:plan/dados', requireUser, checkCsrf, async (req, res) => {
  const plan = req.params.plan;
  if (!Bill.enabled() || !Object.hasOwn(P.PLANS, plan)) return res.redirect(303, '/planos');
  const again = (error, needDoc) => res.status(400).send(VBill.confirmPage({user: req.user, csrf: req.csrf, plan, error, needDoc}));
  if (limited('checkout:' + req.user.id, 10, 3600e3)) return again('Muitas tentativas. Tente de novo daqui a uma hora.');
  // The CPF (only when the gateway asked for it) goes straight to the gateway: never stored, logged or audited.
  const doc = typeof req.body?.cpf === 'string' ? req.body.cpf.replace(/\D/g, '') : '';
  if (doc && !validCpf(doc)) return again('Esse CPF não parece certo. Confira os números.', true);
  const r = await Bill.checkout(req.user, plan, {doc: doc || undefined});
  if (r.needDoc) return again(r.error, true);
  if (r.error) return again(r.error);
  audit(req.user.id, null, 'pedido_criado', plan, 'ok');
  res.redirect(303, r.redirect || '/pagamentos/p/' + r.payId);
});
app.get('/pagamentos/obrigado', requireUser, (req, res) => res.send(VBill.thanksPage({user: req.user, csrf: req.csrf})));
app.get('/pagamentos/p/:id', requireUser, (req, res) => {
  // In Test Mode an admin can open anyone's Pix page, to press "Simular pagamento".
  const b = Bill.myPayment(req.params.id, req.user.id) || (req.user.admin && PayGw.mode() === 'teste' ? Bill.getPayment(req.params.id) : null);
  if (!b) return res.status(404).send(V.errorPage('Pagamento não encontrado', 'Essa cobrança não existe ou não é da sua conta.'));
  const canSimulate = req.user.admin && PayGw.simulable() && !!b.gw_payment && !b.sub_id && b.status === 'pending';
  res.send(VBill.payPage({user: req.user, csrf: req.csrf, b, sub: b.sub_id ? db.prepare('SELECT mode FROM subscriptions WHERE id=?').get(b.sub_id) : null, canSimulate}));
});
// Local mock only (the real API has no simulation), admins only: marks this Pix as paid there (the confirmation still comes by the webhook).
app.post('/pagamentos/p/:id/simular', requireUser, requireAdmin, checkCsrf, async (req, res) => {
  const ok = await Bill.simulate(req.params.id);
  audit(req.user.id, null, 'pagamento_simulado', req.params.id.slice(0, 40), ok ? 'ok' : 'falhou');
  res.redirect(303, '/pagamentos/p/' + encodeURIComponent(req.params.id));
});
app.get('/pagamentos/estado/:id', requireUser, (req, res) => res.json({status: Bill.myPayment(req.params.id, req.user.id)?.status || null}));
app.get('/pagamentos', requireUser, (req, res) => {
  const f = flashes.get(req.csrf); flashes.delete(req.csrf);
  res.send(VBill.myBillingPage({user: req.user, csrf: req.csrf, sub: Bill.activeSub(req.user.id), pays: Bill.myPayments(req.user.id), msg: typeof f === 'string' ? f : null}));
});
app.post('/pagamentos/assinatura/cancelar', requireUser, checkCsrf, async (req, res) => {
  const ok = await Bill.cancelMine(req.user.id);
  if (ok) audit(req.user.id, null, 'assinatura_cancelada', '', 'ok');
  flash(req, ok ? 'Assinatura cancelada. Você continua com o Pro até o fim do período pago.' : 'Não consegui cancelar agora. Tente de novo em instantes ou fale com o Suporte.');
  res.redirect(303, '/pagamentos');
});
// Gateway notice: signed headers + the resource id in the query (checked before anything else); the body is never trusted: the
// adapter asks the API for the real state of that id and billing applies that. 401 is not retried by the gateway; 5xx is.
// Idempotent by event id. An id the API does not know is answered 200 (nothing to do).
app.post('/pagamentos/webhook', async (req, res) => {
  if (limited('pagwh:' + req.ip, 600, 60e3)) return res.status(429).json({error: 'muitos pedidos'});
  const v = PayGw.verifyWebhook(null, req.headers, req.query);
  if (!v.ok) return res.status(401).json({error: 'não autorizado'});
  const type = String(req.body?.type || req.query.type || req.query.topic || ''), id = req.query['data.id'];
  if (!PayGw.TYPES.includes(type)) return res.status(200).json({ok: true, status: 'ignorado'});
  try {
    const env = await PayGw.fetchEvent(type, id);
    if (!env) return res.status(200).json({ok: true, status: 'ignorado'});
    const r = Bill.handleWebhook(env);
    res.status(r.status === 'invalido' ? 400 : 200).json({ok: r.status !== 'invalido', status: r.status});
  } catch (e) { console.error('pagamento: webhook', e.status || '', e.message); res.status(500).json({error: 'tente de novo'}); }
});
// Banners on the dashboard (charge to pay / cafezinho) and the cafezinho preference on the security page, added to the finished HTML.
app.get(['/painel', '/painel/seguranca'], (req, res, next) => {
  if (!req.user || req.user.age !== 'ok' || req.user.terms !== 'ok') return next();
  const send = res.send.bind(res);
  res.send = body => {
    if (typeof body !== 'string') return send(body);
    if (req.path === '/painel') {
      const html = VBill.bannerHtml(Bill.banner(req.user.id), req.csrf);
      if (html) body = body.replace(/(<main class="shell[^"]*">(?:<div id="aprovacoes"[^>]*><\/div>)?)/, m => m + html);
    } else {
      const i = body.indexOf('id="avisos"'), j = i < 0 ? -1 : body.indexOf('</section>', i);
      if (j > 0) body = body.slice(0, j + 10) + VBill.cafePrefCard(req.csrf, Bill.noCafe(req.user.id)) + body.slice(j + 10);
    }
    return send(body);
  };
  next();
});
app.post('/painel/cafezinho/dispensar', requireUser, checkCsrf, (req, res) => { Bill.hideCafe(req.user.id); res.redirect(303, '/painel'); });
app.post('/painel/cafezinho/preferencia', requireUser, checkCsrf, (req, res) => {
  Bill.setNoCafe(req.user.id, req.body.nao === '1');
  res.redirect(303, '/painel/seguranca#cafezinho');
});
Bill.setHooks({planDone: (uid, plan, until) => planDone(uid, plan, until),
  // Paid at the gateway but the plan could not be given (e.g. Infinito sold out): the admins refund it.
  paidError: (b, why) => { const u = getUserSec(b.user_id);
    for (const a of admins()) notify(getUserSec(a.id), `Kukylink: pagamento do Mercado Pago para devolver (${P.brl(b.cents)})`,
      `${u?.email || 'Uma conta'} pagou o plano ${P.PLANS[b.plan]?.name || b.plan} (${P.brl(b.cents)}) pelo Mercado Pago, mas o plano não foi liberado: ${why}\nCobrança no Mercado Pago: ${b.gw_payment || '-'}\n${b.sub_id ? 'Faça o reembolso no painel do Mercado Pago.' : 'Devolva em Admin, Planos (o Pix volta sozinho pela API) ou no painel do Mercado Pago.'}`).catch(() => {}); },
  // Refunded, disputed or lost at the gateway: tell the admins (the plan was already taken back when the money is gone).
  adminNotice: b => { const u = getUserSec(b.user_id), what = {refunded: 'devolvido', disputa: 'contestado no banco', perdido: 'contestação perdida'}[b.status] || b.status;
    for (const a of admins()) notify(getUserSec(a.id), `Kukylink: pagamento ${what} (${P.brl(b.cents)})`,
      `${u?.email || 'Uma conta'}: plano ${P.PLANS[b.plan]?.name || b.plan} (${P.brl(b.cents)}), cobrança ${b.gw_payment || '-'} no Mercado Pago, ficou ${what}.${b.status === 'disputa' ? ' O plano continua até a contestação terminar; confira no painel do Mercado Pago.' : ' O plano que esse pagamento deu foi retirado.'}`).catch(() => {}); }});
setTimeout(Bill.hourly, 60e3).unref(); setInterval(Bill.hourly, 3600e3).unref();
// Tests only (KUKYLINK_TEST_CLOCK=1, from this machine): run the hourly reminders now.
if (Bill.testMode) app.post('/pagamentos/_teste/lembretes', async (req, res) => {
  if (!['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(req.socket.remoteAddress)) return res.sendStatus(404);
  res.json(await Bill.remindersTick());
});
// === FIM FRENTE D ===

// ---------- dashboard ----------
function dashData(user) {
  const devices = db.prepare('SELECT id, name, os, last_seen, agent, legacy, last_ip, paused, kind FROM devices WHERE user_id=? ORDER BY created_at').all(user.id).map(d => ({...d, place: place(d.last_ip), last_ip: undefined, ...presence(d.id), adminUntil: adminStatus(d.id), tela: telaStatus(d.id), trustUntil: trustStatus(d.id)}));
  const conns = db.prepare(`SELECT c.id client_id, c.name, min(t.created_at) since FROM oauth_tokens t JOIN oauth_clients c ON c.id=t.client_id
    WHERE t.user_id=? AND t.kind='refresh' GROUP BY c.id ORDER BY since DESC`).all(user.id);
  const tokens = db.prepare('SELECT id, name, last_used, full FROM api_tokens WHERE user_id=? ORDER BY created_at DESC').all(user.id);
  const activity = db.prepare(`SELECT a.ts, a.action, a.detail, a.outcome, d.name device_name FROM audit a LEFT JOIN devices d ON d.id=a.device_id
    WHERE a.user_id=? ORDER BY a.ts DESC LIMIT 40`).all(user.id);
  return {devices, conns, tokens, activity, plan: {t: P.tier(user.id), used: P.callsUsed(user.id), devices: devices.length}};
}
const flashes = new Map(); // one-shot messages keyed by session csrf
const flash = (req, msg) => flashes.set(req.csrf, msg);

app.get('/painel', requireUser, (req, res) => {
  // the dashboard's own background refresh (orbita.js) must not use up a one-time message such as a new API key
  const bg = req.get('x-kl-refresh') === '1';
  const f = bg ? undefined : flashes.get(req.csrf); if (!bg) flashes.delete(req.csrf);
  const newToken = typeof f === 'object' ? f.token : null;
  const dash = dashData(req.user);
  res.send(V.dashboard({user: req.user, csrf: req.csrf, ...dash, devData: dash.devices.map(devJson), sec: securityStatus(req.user.id), newToken, flash: typeof f === 'string' ? f : null}));
});
// What kind of device it is, for the icon: chosen by the owner, else guessed from the system and the name.
const KINDS = ['notebook', 'desktop', 'phone', 'server', 'cloud'];
const guessKind = d => KINDS.includes(d.kind) ? d.kind : /android/i.test(d.os || '') ? 'phone' : /\b(vm|cloud|nuvem|muse)\b/i.test(d.name) ? 'cloud'
  : /linux/i.test(d.os || '') && /\b(vps|server|servidor|srv)\b/i.test(d.name) ? 'server' : 'notebook';
const osFamily = d => /android/i.test(d.os || '') ? 'and' : /darwin|mac/i.test(d.os || '') ? 'mac' : /windows/i.test(d.os || '') ? 'win' : 'lin';
// Live data for the animated dashboard (also the signature the page polls to notice changes).
app.get('/painel/dispositivos.json', requireUser, (req, res) => res.json(dashData(req.user).devices.map(devJson)));
const devJson = d => {
  const v = String(d.agent || '').replace(/-(node|rust)$/, '');
  return {id: d.id, name: d.name, kind: guessKind(d), os: osFamily(d), online: d.online, paused: !!d.paused, version: v || null,
    old: !!v && newer(agentVersion(), v), folder: d.workspace || null, seen: d.last_seen || null,
    write: !!d.caps?.write, commands: !!d.caps?.commands, approval: d.caps?.approval || null, admin: d.caps?.admin || 'off', tela: d.caps?.tela || 'off'};
};
const wantsJson = req => String(req.get('accept') || '').includes('application/json');
const done = (req, res, body, msg, to = '/painel') => wantsJson(req) ? res.json(body) : (msg && flash(req, msg), res.redirect(303, to));
// Pause / turn back on one device, or all of them (the panic button). Paused = still paired, no AI can use it.
app.post('/painel/dispositivos/pausar-todos', requireUser, checkCsrf, (req, res) => {
  const n = setPausedAll(req.user.id, true);
  if (n) notify(req.user, 'Kukylink: computadores pausados', `Todos os seus computadores foram pausados pelo painel. Nenhuma IA consegue usar esses computadores até você religar em ${BASE}/painel.\n\nSe não foi você, troque sua senha agora.`).catch(() => {});
  done(req, res, {ok: true, changed: n}, n ? 'Todos os computadores foram pausados. Nenhuma IA consegue usá-los até você religar.' : 'Nada para pausar.');
});
app.post('/painel/dispositivos/religar-todos', requireUser, checkCsrf, (req, res) => {
  const n = setPausedAll(req.user.id, false);
  done(req, res, {ok: true, changed: n}, n ? 'Computadores religados.' : 'Nada estava pausado.');
});
app.post('/painel/dispositivos/permissoes-todos', requireUser, checkCsrf, (req, res) => {
  const preset = String(req.body.preset || '');
  const perms = preset === 'tudo' ? PERMS_ALL : preset === 'padrao' ? PERMS_DEFAULT : preset === 'leitura' ? cleanPerms({write: false, commands: false, approval: 'ask', admin: 'off'}) : null;
  if (!perms) return done(req, res, {ok: false}, null);
  const done_ = [], skipped = [];
  for (const d of db.prepare('SELECT id, name, agent FROM devices WHERE user_id=?').all(req.user.id)) {
    const ver = String(d.agent || '').replace(/-(node|rust)$/, '');
    if (!ver || newer(PERMS_MIN_AGENT, ver)) { skipped.push(d.name); continue; }
    db.prepare('UPDATE devices SET settings=?, settings_at=? WHERE id=?').run(JSON.stringify(perms), now(), d.id);
    audit(req.user.id, d.id, 'permissoes_alteradas', PERM_TEXT(perms), 'ok');
    pushSettings(d.id); done_.push(d.name);
  }
  if (done_.length && (perms.approval === 'always' || perms.admin === 'always'))
    notify(req.user, 'Kukylink: permissões ampliadas', `As permissões de ${done_.length} computador(es) foram mudadas pelo site para: ${PERM_TEXT(perms)}.\n\nSe não foi você, entre em ${BASE}/painel, volte ao padrão e troque sua senha.`).catch(() => {});
  const msg = `${done_.length ? `Aplicado em ${done_.length} computador(es): ${PERM_TEXT(perms)}.` : 'Nenhum computador mudou.'}${skipped.length ? ` Ficaram de fora (app antigo, atualiza sozinho): ${skipped.join(', ')}.` : ''}`;
  done(req, res, {ok: true, applied: done_.length, skipped}, msg);
});
app.post('/painel/dispositivos/:id/pausar', requireUser, checkCsrf, (req, res) => {
  const r = setPaused(req.user.id, req.params.id, true);
  if (!r) return wantsJson(req) ? res.status(404).json({ok: false}) : res.redirect(303, '/painel');
  done(req, res, {ok: true}, `${r.name} foi pausado. Nenhuma IA consegue usá-lo até você religar.`);
});
app.post('/painel/dispositivos/:id/religar', requireUser, checkCsrf, (req, res) => {
  const r = setPaused(req.user.id, req.params.id, false);
  if (!r) return wantsJson(req) ? res.status(404).json({ok: false}) : res.redirect(303, '/painel');
  done(req, res, {ok: true}, `${r.name} foi religado.`);
});
app.post('/painel/dispositivos/:id/tipo', requireUser, checkCsrf, (req, res) => {
  const k = String(req.body.tipo || '');
  if (KINDS.includes(k)) db.prepare('UPDATE devices SET kind=? WHERE id=? AND user_id=?').run(k, req.params.id, req.user.id);
  done(req, res, {ok: KINDS.includes(k)}, null);
});

app.get('/painel/aprovacoes.json', requireUser, (req, res) => res.json(pendingApprovals(req.user.id)));
app.post('/painel/aprovacoes/:id', requireUser, checkCsrf, (req, res) => {
  const v = req.body.decisao;
  const prazo = v === 'sempre' ? String(req.body.prazo || '1h') : null;
  const pend = pendingApprovals(req.user.id).find(a => a.id === req.params.id);
  const ok = decide(req.user.id, req.params.id, v === 'aprovar' || v === 'sempre', prazo);
  const LONG = {'7d': '7 dias', '30d': '30 dias', '1a': '1 ano'};
  if (ok && LONG[prazo]) notify(req.user, 'Kukylink: comandos liberados sem aprovação', `Os comandos da IA em "${pend?.device || 'um computador'}" vão rodar sem pedir aprovação por ${LONG[prazo]}.\n\nPara voltar a pedir, abra ${BASE}/painel e clique em "Voltar a pedir aprovação".`).catch(() => {});
  res.json({ok});
});
// Permissions of one computer, chosen on the website. The agent (3.10+) applies them within seconds.
const PERMS_MIN_AGENT = '3.10.0';
const PERM_TEXT = p => [p.write ? 'edição ligada' : 'só leitura', !p.commands ? 'sem comandos' : p.approval === 'always' ? 'comandos SEM aprovação' : 'comandos com aprovação',
  {off: 'admin desligado', ask: 'admin com aprovação', always: 'admin SEMPRE ligado'}[p.admin]].join(', ');
app.post('/painel/dispositivos/:id/permissoes', requireUser, checkCsrf, (req, res) => {
  const d = db.prepare('SELECT id, name, agent FROM devices WHERE id=? AND user_id=?').get(req.params.id, req.user.id);
  if (!d) return res.redirect(303, '/painel');
  const ver = String(d.agent || '').replace(/-(node|rust)$/, '');
  if (!ver || newer(PERMS_MIN_AGENT, ver)) { flash(req, `O app de ${d.name} ainda é antigo para mudar permissões pelo site. Ele se atualiza sozinho em alguns minutos; tente de novo depois.`); return res.redirect(303, '/painel'); }
  const b = req.body, on = v => v === 'on' || v === '1' || v === 'sim';
  const perms = b.preset === 'tudo' ? PERMS_ALL : b.preset === 'padrao' ? PERMS_DEFAULT
    : cleanPerms({write: on(b.edicao), commands: on(b.comandos), approval: b.aprovacao === 'sempre' ? 'always' : 'ask', admin: {off: 'off', pedir: 'ask', sempre: 'always'}[b.admin] || 'ask'});
  db.prepare('UPDATE devices SET settings=?, settings_at=? WHERE id=?').run(JSON.stringify(perms), now(), d.id);
  audit(req.user.id, d.id, 'permissoes_alteradas', PERM_TEXT(perms), 'ok');
  pushSettings(d.id);
  if (perms.approval === 'always' || perms.admin === 'always')
    notify(req.user, 'Kukylink: permissões ampliadas', `As permissões de "${d.name}" foram mudadas pelo site para: ${PERM_TEXT(perms)}.\n\nSe não foi você, entre em ${BASE}/painel, volte ao padrão e troque sua senha.`).catch(() => {});
  flash(req, `Permissões de ${d.name}: ${PERM_TEXT(perms)}. Valem em poucos segundos.`);
  res.redirect(303, '/painel#dev-' + d.id);
});
app.post('/painel/dispositivos/:id/comandos/encerrar', requireUser, checkCsrf, (req, res) => {
  if (endTrust(req.user.id, req.params.id)) flash(req, 'Pronto: os próximos comandos voltam a pedir aprovação.');
  res.redirect(303, '/painel');
});
app.post('/painel/dispositivos/:id/admin/encerrar', requireUser, checkCsrf, (req, res) => {
  if (endAdmin(req.user.id, req.params.id)) flash(req, 'Modo admin encerrado.');
  res.redirect(303, '/painel');
});
app.post('/painel/dispositivos/:id/tela/encerrar', requireUser, checkCsrf, (req, res) => {
  if (endTela(req.user.id, req.params.id)) {
    flash(req, 'Controle de tela encerrado.');
    // also tell the device to release keys and stop sending the screen (ignored if it is offline)
    dispatch(req.user, req.params.id, 'tela_parar', {}, {timeout: 15_000, tela: 'parar'}).catch(() => {});
  }
  res.redirect(303, '/painel');
});
// Phase 5: the owner sees and controls the device's screen from the dashboard (from the phone, for example).
const ownDevice = (req) => db.prepare('SELECT id, name, os, paused FROM devices WHERE id=? AND user_id=?').get(req.params.id, req.user.id);
app.get('/painel/tela/:id', requireUser, (req, res) => {
  const d = ownDevice(req);
  if (!d) return res.redirect(303, '/painel');
  const p = presence(d.id);
  res.send(V.telaPage({user: req.user, csrf: req.csrf, device: {id: d.id, name: d.name, android: /android/i.test(d.os || ''), online: p.online, paused: !!d.paused, tela: p.caps.tela || 'off'}, sess: telaStatus(d.id)}));
});
app.post('/painel/tela/:id/iniciar', requireUser, checkCsrf, (req, res) => {
  const mode = req.body.modo === 'controlar' ? 'controlar' : 'ver';
  const r = startTelaOwner(req.user, req.params.id, mode);
  // a stolen session would show up here: tell the owner like the other security events
  if (r.ok) notify(req.user, `Kukylink: controle de tela aberto pelo painel em "${r.name}"`,
    `Alguém com a sua conta abriu o controle de tela (${mode === 'controlar' ? 'ver e controlar' : 'só ver'}) de "${r.name}" pelo painel, por até 30 minutos.\n\nSe não foi você, encerre em ${BASE}/painel, troque sua senha e saia dos outros aparelhos em Segurança.`).catch(() => {});
  res.json({ok: r.ok, error: r.ok ? undefined : r.output});
});
app.post('/painel/tela/:id/quadro', requireUser, checkCsrf, async (req, res) => {
  if (!ownDevice(req)) return res.json({ok: false, error: 'Dispositivo não encontrado.'});
  const r = await dispatch(req.user, req.params.id, 'tela_ver', {}, {timeout: 20_000, tela: 'ver'});
  res.set('Cache-Control', 'no-store');
  if (!r.ok || r.kind !== 'image') return res.json({ok: false, error: r.output || 'Sem imagem.'});
  let info = null; try { info = JSON.parse(r.extra || 'null'); } catch {}
  res.json({ok: true, jpeg: r.output, mime: r.mime, info, sess: telaStatus(req.params.id)});
});
app.post('/painel/tela/:id/agir', requireUser, checkCsrf, async (req, res) => {
  const lines = Array.isArray(req.body.linhas) ? req.body.linhas.filter(l => typeof l === 'string' && l.length > 0 && l.length <= 500).slice(0, 20) : [];
  if (!lines.length) return res.json({ok: false, error: 'Nada para fazer.'});
  const r = await dispatch(req.user, req.params.id, 'tela_agir', {lines}, {timeout: 30_000, tela: 'controlar'});
  res.json({ok: r.ok, output: r.output});
});
app.post('/painel/tela/:id/parar', requireUser, checkCsrf, (req, res) => {
  const ended = endTela(req.user.id, req.params.id);
  dispatch(req.user, req.params.id, 'tela_parar', {}, {timeout: 15_000, tela: 'parar'}).catch(() => {});
  res.json({ok: true, ended});
});
app.post('/painel/dispositivos/:id/renomear', requireUser, checkCsrf, (req, res) => {
  const name = String(req.body.nome || '').trim().slice(0, 60);
  if (name) db.prepare('UPDATE devices SET name=? WHERE id=? AND user_id=?').run(name, req.params.id, req.user.id);
  res.redirect(303, '/painel');
});
app.post('/painel/dispositivos/:id/remover', requireUser, checkCsrf, (req, res) => {
  const r = db.prepare('DELETE FROM devices WHERE id=? AND user_id=?').run(req.params.id, req.user.id);
  if (r.changes) db.prepare('DELETE FROM api_tokens WHERE device_id=? AND user_id=?').run(req.params.id, req.user.id);
  if (r.changes) { audit(req.user.id, null, 'computador_removido', req.params.id, 'ok'); flash(req, 'Computador removido.'); }
  res.redirect(303, '/painel');
});
app.post('/painel/conexoes/:client/revogar', requireUser, checkCsrf, (req, res) => {
  db.prepare('DELETE FROM oauth_tokens WHERE user_id=? AND client_id=?').run(req.user.id, req.params.client);
  audit(req.user.id, null, 'conexao_revogada', req.params.client, 'ok');
  flash(req, 'Conexão revogada.'); res.redirect(303, '/painel');
});
app.post('/painel/tokens', requireUser, checkCsrf, (req, res) => {
  const name = String(req.body.nome || '').trim().slice(0, 60) || 'Token';
  if (db.prepare('SELECT count(*) n FROM api_tokens WHERE user_id=?').get(req.user.id).n >= 20) { flash(req, 'Limite de 20 tokens.'); return res.redirect(303, '/painel'); }
  const token = 'drp_' + secret();
  db.prepare('INSERT INTO api_tokens(id,user_id,name,token,created_at) VALUES(?,?,?,?,?)').run(randomUUID(), req.user.id, name, hash(token), now());
  audit(req.user.id, null, 'token_criado', name, 'ok');
  notify(getUserSec(req.user.id), 'Kukylink: nova chave de acesso criada', `Uma chave de acesso chamada "${name}" foi criada na sua conta. Ela permite que um programa use seus computadores.\nSe não foi você, apague a chave no painel (${BASE}/painel) e troque sua senha.`);
  flashes.set(req.csrf, {token}); res.redirect(303, '/painel');
});
app.post('/painel/tokens/:id/remover', requireUser, checkCsrf, (req, res) => {
  db.prepare('DELETE FROM api_tokens WHERE id=? AND user_id=?').run(req.params.id, req.user.id);
  flash(req, 'Token apagado.'); res.redirect(303, '/painel');
});
function deleteAccount(uid) {
  db.prepare('DELETE FROM audit WHERE user_id=?').run(uid);
  db.prepare('DELETE FROM support WHERE user_id=?').run(uid);
  db.prepare(`DELETE FROM outbox WHERE target IN (SELECT email FROM users WHERE id=? UNION SELECT recovery_email FROM users WHERE id=? UNION SELECT phone FROM users WHERE id=?)`).run(uid, uid, uid);
  // Rows without a foreign key to users go by hand; the rest cascades (sessions, devices, tokens, identities, codes).
  db.prepare('DELETE FROM traffic WHERE user_id=?').run(uid);
  db.prepare('DELETE FROM calls WHERE user_id=?').run(uid);
  db.prepare("DELETE FROM orders WHERE user_id=? AND status<>'paid' AND status<>'refunded'").run(uid); // paid orders stay (tax records), without name or e-mail
  db.prepare('DELETE FROM pairings WHERE user_id=?').run(uid);
  db.prepare('DELETE FROM login_flows WHERE user_id=?').run(uid);
  db.prepare('DELETE FROM users WHERE id=?').run(uid);
}
app.post('/painel/atividade/apagar', requireUser, checkCsrf, (req, res) => {
  db.prepare('DELETE FROM audit WHERE user_id=?').run(req.user.id);
  flash(req, 'Histórico apagado.');
  res.redirect(303, '/painel');
});
app.post('/painel/conta/apagar', requireAccount, checkCsrf, (req, res) => {
  const u = db.prepare('SELECT pass, has_password FROM users WHERE id=?').get(req.user.id);
  const ok = u.has_password ? checkPassword(String(req.body.senha || ''), u.pass) : String(req.body.confirmar || '').trim().toUpperCase() === 'APAGAR';
  if (!ok) { flash(req, u.has_password ? 'Senha incorreta. A conta não foi apagada.' : 'Digite APAGAR para confirmar. A conta não foi apagada.'); return res.redirect(303, '/painel'); }
  deleteAccount(req.user.id);
  endSession(req, res);
  res.send(V.errorPage('Conta apagada', 'Sua conta e todos os dados dela foram apagados. Para remover o agente de um computador, rode nele o comando de instalação com "desinstalar".'));
});
app.post('/painel/senha', requireUser, checkCsrf, (req, res) => {
  const u = db.prepare('SELECT pass, has_password FROM users WHERE id=?').get(req.user.id);
  const nova = String(req.body.nova || '');
  if (u.has_password && !checkPassword(String(req.body.atual || ''), u.pass)) flash(req, 'Senha atual incorreta.');
  else if (nova.length < 10) flash(req, 'A nova senha precisa ter 10+ caracteres.');
  else {
    db.prepare('UPDATE users SET pass=?, has_password=1 WHERE id=?').run(hashPassword(nova), req.user.id);
    db.prepare('DELETE FROM sessions WHERE user_id=? AND csrf<>?').run(req.user.id, req.csrf);
    flash(req, u.has_password ? 'Senha alterada. Outras sessões foram encerradas.' : 'Senha criada. Agora você também pode entrar com e-mail e senha.');
    notify(getUserSec(req.user.id), u.has_password ? 'Kukylink: sua senha foi alterada' : 'Kukylink: senha criada na sua conta', `A senha da sua conta foi ${u.has_password ? 'alterada' : 'criada'} e as outras sessões foram encerradas.\nSe não foi você, use "Esqueci minha senha" em ${BASE}/entrar e fale com o suporte.`);
  }
  res.redirect(303, '/painel');
});

// ---------- device pairing (RFC 8628-style) ----------
const ALPH = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const userCode = () => { let s = ''; for (let i = 0; i < 8; i++) s += ALPH[randomInt(ALPH.length)]; return s.slice(0, 4) + '-' + s.slice(4); };
const normCode = c => { const s = String(c || '').toUpperCase().replace(/[^A-Z0-9]/g, ''); return s.length === 8 ? s.slice(0, 4) + '-' + s.slice(4) : ''; };

app.post('/api/pair/start', (req, res) => {
  if (limited('pair:' + req.ip, 20, 3600e3)) return res.status(429).json({error: 'Muitas tentativas; espere um pouco.'});
  const name = String(req.body?.name || 'Computador').trim().slice(0, 60) || 'Computador';
  const os = String(req.body?.os || '').slice(0, 60);
  const device_code = secret(), code = userCode();
  // An agent already paired can ask only for the AI key: it proves which computer it is with its device token.
  const dt = typeof req.body?.device_token === 'string' && db.prepare('SELECT id, name FROM devices WHERE token=?').get(hash(req.body.device_token));
  if (req.body?.device_token && !dt) return res.status(401).json({error: 'computador não encontrado'});
  db.prepare('INSERT INTO pairings(device_code,user_code,name,os,created_at,expires_at,device_id) VALUES(?,?,?,?,?,?,?)')
    .run(hash(device_code), code, dt ? dt.name : name, os, now(), now() + 600e3, dt ? dt.id : null);
  res.json({device_code, user_code: code, verification_uri: BASE + '/parear', verification_uri_complete: BASE + '/parear?codigo=' + code, expires_in: 600, interval: 3});
});
app.post('/api/pair/poll', (req, res) => {
  const h = hash(String(req.body?.device_code || ''));
  const p = db.prepare('SELECT * FROM pairings WHERE device_code=?').get(h);
  if (!p || p.expires_at < now()) return res.status(400).json({status: 'expired'});
  if (p.user_id === 'denied') { db.prepare('DELETE FROM pairings WHERE device_code=?').run(h); return res.json({status: 'denied'}); }
  if (!p.token) return res.json({status: 'pending'});
  db.prepare('DELETE FROM pairings WHERE device_code=?').run(h);
  res.json({status: 'approved', token: p.token === 'existing' ? undefined : p.token, ai_token: p.ai_token || undefined, device_id: p.device_id, name: p.name});
});

app.get('/parear', requireUser, (req, res) => {
  const code = normCode(req.query.codigo);
  if (!req.query.codigo) return res.send(V.pairPage({user: req.user, csrf: req.csrf}));
  const p = code && db.prepare('SELECT * FROM pairings WHERE user_code=? AND expires_at>? AND token IS NULL AND user_id IS NULL').get(code, now());
  if (!p) return res.send(V.pairPage({user: req.user, csrf: req.csrf, code: req.query.codigo, error: 'Código não encontrado ou expirado. Confira no app (os códigos valem 10 minutos).'}));
  res.send(V.pairPage({user: req.user, csrf: req.csrf, pending: p}));
});
app.post('/parear', requireUser, checkCsrf, (req, res) => {
  const code = normCode(req.body.codigo);
  const p = code && db.prepare('SELECT * FROM pairings WHERE user_code=? AND expires_at>? AND token IS NULL AND user_id IS NULL').get(code, now());
  if (!p) return res.send(V.pairPage({user: req.user, csrf: req.csrf, error: 'Código expirado. Gere um novo no app.'}));
  if (req.body.acao !== 'aprovar') {
    db.prepare("UPDATE pairings SET user_id='denied' WHERE device_code=?").run(p.device_code);
    return res.redirect(303, '/painel');
  }
  const existing = p.device_id && db.prepare('SELECT id FROM devices WHERE id=? AND user_id=?').get(p.device_id, req.user.id);
  if (p.device_id && !existing) return res.send(V.pairPage({user: req.user, csrf: req.csrf, error: 'Esse computador está em outra conta.'}));
  const maxDev = P.limits(req.user.id).devices;
  if (!existing && db.prepare('SELECT count(*) n FROM devices WHERE user_id=?').get(req.user.id).n >= maxDev)
    return res.send(V.pairPage({user: req.user, csrf: req.csrf, error: P.tier(req.user.id).pro ? `Limite de ${maxDev} computadores por conta. Remova algum no painel.`
      : `O plano Free permite ${maxDev} aparelhos. Remova algum no painel ou assine o Pro em ${BASE}/planos.`}));
  let id = existing?.id, token = 'existing';
  if (!existing) {
    id = randomUUID(); token = 'drd_' + secret();
    db.prepare('INSERT INTO devices(id,user_id,name,os,token,created_at) VALUES(?,?,?,?,?,?)').run(id, req.user.id, p.name, p.os, hash(token), now());
  }
  // The AI running on that computer (Muse, Codex, a VM agent...) gets full access to the account through this key.
  const ai = 'dka_' + secret();
  db.prepare('DELETE FROM api_tokens WHERE device_id=? AND user_id=?').run(id, req.user.id);
  db.prepare('INSERT INTO api_tokens(id,user_id,name,token,created_at,full,device_id) VALUES(?,?,?,?,?,1,?)').run(randomUUID(), req.user.id, 'IA em ' + p.name, hash(ai), now(), id);
  db.prepare('UPDATE pairings SET user_id=?, device_id=?, token=?, ai_token=? WHERE device_code=?').run(req.user.id, id, token, ai, p.device_code);
  audit(req.user.id, id, existing ? 'ia_conectada' : 'computador_pareado', p.name, 'ok');
  notify(getUserSec(req.user.id), existing ? 'Kukylink: chave de IA criada' : 'Kukylink: novo computador conectado',
    `${existing ? `Uma chave de acesso total foi criada para a IA do computador "${p.name}".` : `O computador "${p.name}"${p.os ? ` (${p.os})` : ''} foi conectado à sua conta, com uma chave de acesso total para a IA dele.`}\nSe não foi você, remova o computador no painel (${BASE}/painel) e troque sua senha.`);
  res.send(V.pairPage({user: req.user, csrf: req.csrf, done: p.name}));
});

// ---------- device transport ----------
function deviceAuth(req, res, next) {
  const m = /^Bearer\s+(\S{20,200})$/i.exec(req.get('authorization') || '');
  const d = m && db.prepare('SELECT d.id, d.user_id, d.name FROM devices d JOIN users u ON u.id=d.user_id WHERE d.token=? AND u.disabled=0').get(hash(m[1]));
  if (!d) return res.status(401).json({error: 'unauthorized'});
  if (limited('dev:' + d.id, 1200, 60e3)) return res.status(429).json({error: 'rate limit'});
  req.device = d; next();
}
app.post('/node/poll', deviceAuth, (req, res) => poll(req.device, req.body, res));
app.post('/node/result', deviceAuth, (req, res) => {
  const b = req.body;
  if (typeof b?.ok !== 'boolean' || typeof b.output !== 'string' || b.output.length > 6_000_000) return res.sendStatus(400);
  result(req.device, b) ? res.json({ok: true}) : res.sendStatus(404);
});
// Bug reports from the apps (shake to report). Only a paired device sends; only admins read.
const bugFlash = req => { const f = flashes.get(req.csrf); flashes.delete(req.csrf); return typeof f === 'string' ? f : null; };
app.post('/node/bug', deviceAuth, (req, res) => {
  if (limited('bug:' + req.device.id, 20, 3600e3)) return res.status(429).json({error: 'rate limit'});
  const r = Bugs.receive(req.device, req.body);
  if (r.error) return res.status(r.status).json({error: r.error});
  audit(req.device.user_id, req.device.id, 'relato_enviado', '', 'ok');
  res.json({ok: true, id: r.id});
});
app.get('/admin/relatos', requireUser, requireAdmin, (req, res) => {
  const status = String(req.query.status || ''), category = String(req.query.categoria || '');
  res.send(V.bugsPage({user: req.user, csrf: req.csrf, bugs: Bugs.list({status, category}), counts: Bugs.counts(), status, category, msg: bugFlash(req)}));
});
app.get('/admin/relatos/:id', requireUser, requireAdmin, (req, res) => {
  const b = Bugs.get(req.params.id);
  b ? res.send(V.bugPage({user: req.user, csrf: req.csrf, b, msg: bugFlash(req)})) : res.sendStatus(404);
});
app.get('/admin/relatos/:id/foto/:n', requireUser, requireAdmin, (req, res) => {
  const im = Bugs.image(req.params.id, req.params.n);
  if (!im) return res.sendStatus(404);
  res.set({'Content-Type': im.mime, 'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'private, no-store', 'Content-Security-Policy': "default-src 'none'", 'Content-Disposition': 'inline'}).send(Buffer.from(im.data));
});
app.post('/admin/relatos/:id', requireUser, requireAdmin, checkCsrf, (req, res) => {
  if (!Bugs.update(req.params.id, {status: req.body.status, category: req.body.categoria, tags: req.body.tags, note: req.body.nota})) return res.sendStatus(404);
  flash(req, 'Relato atualizado.'); res.redirect(303, '/admin/relatos/' + encodeURIComponent(req.params.id));
});
app.post('/admin/relatos/:id/apagar', requireUser, requireAdmin, checkCsrf, (req, res) => {
  Bugs.remove(req.params.id);
  audit(req.user.id, null, 'relato_apagado', '', 'ok');
  flash(req, 'Relato apagado.'); res.redirect(303, '/admin/relatos');
});

// ---------- MCP ----------
// /mcp: file tools only (what the public app directory reviews). /mcp/avancado: adds run_command, for personal clients.
function mcpAuth(req, res, next) {
  const u = bearerUser(req);
  if (!u) {
    res.set('WWW-Authenticate', `Bearer resource_metadata="${metadataUrlFor(req.baseUrl + req.path)}", scope="mcp"`);
    return res.status(401).json({error: 'invalid_token', error_description: 'Faça login pelo seu cliente MCP.'});
  }
  req.mcpUser = u; // attributes this request's bytes even when it is refused below
  if (limited('mcp:' + u.id, P.tier(u.id).pro ? (Number(T.getSetting('rate_per_min')) || 600) : P.LIMITS.free.rate, 60e3)) { T.noteLimited(u.id); return res.status(429).json({error: 'rate limit'}); }
  const blocked = T.quotaBlock(u.id);
  if (blocked) { T.noteLimited(u.id); return res.status(200).json({jsonrpc: '2.0', id: req.body?.id ?? null, error: {code: -32000, message: blocked}}); }
  next();
}
const mcpHandler = advanced => async (req, res) => {
  const server = buildServer(req.mcpUser, {advanced});
  const transport = new StreamableHTTPServerTransport({sessionIdGenerator: undefined, enableJsonResponse: true});
  res.on('close', () => { transport.close(); server.close(); });
  try { await server.connect(transport); await transport.handleRequest(req, res, req.body); }
  catch (e) { console.error('mcp error', e.message); if (!res.headersSent) res.status(500).json({jsonrpc: '2.0', id: null, error: {code: -32603, message: 'Internal error'}}); }
};
app.post('/mcp', mcpAuth, mcpHandler(false));
app.post('/mcp/avancado', mcpAuth, mcpHandler(true));
app.all(['/mcp', '/mcp/avancado'], mcpAuth, (_q, r) => r.status(405).set('Allow', 'POST').json({jsonrpc: '2.0', id: null, error: {code: -32000, message: 'Use POST'}}));

mountOAuth(app);
mountSocial(app, {signup: SIGNUP});
mountAccount(app);
mountCommunity(app);
// Drippy (closed source, optional): /drippy panel, Discord update cards, roles and knowledge base
await loadDrippy(app, {db, audit, requireUser, requireAdmin, checkCsrf, BASE, dcCall, dcStatus, getSetting: T.getSetting, setSetting: T.setSetting, VERSION, P, V});

// ---------- plans ----------
const admins = () => db.prepare('SELECT id FROM users WHERE is_admin=1 AND disabled=0').all();
const userByEmail = e => db.prepare('SELECT id, email FROM users WHERE lower(email)=lower(?)').get(String(e || '').trim());
app.get('/planos', (req, res) => {
  const u = req.user && req.user.age === 'ok' ? req.user : null;
  res.send(V.plansPage({user: u, csrf: req.csrf, t: u ? P.tier(u.id) : null, used: u ? P.callsUsed(u.id) : 0, left: P.infinitoLeft(), chosen: Object.hasOwn(P.PLANS, String(req.query.plano)) ? String(req.query.plano) : '', error: req.query.erro ? String(req.query.erro).slice(0, 200) : null}));
});
app.post('/planos/:plan/assinar', requireUser, checkCsrf, (req, res) => {
  const r = P.createOrder(req.user.id, req.params.plan);
  if (r.error) return res.redirect(303, '/planos?erro=' + encodeURIComponent(r.error));
  if (r.order.created_at > now() - 2000) audit(req.user.id, null, 'pedido_criado', req.params.plan, 'ok');
  res.redirect(303, '/planos/pedido/' + r.order.id);
});
app.get('/planos/pedido/:id', requireUser, async (req, res) => {
  const o = P.getOrder(req.params.id, req.user.id);
  if (!o) return res.status(404).send(V.errorPage('Pedido não encontrado', 'Esse pedido não existe ou não é da sua conta.'));
  const code = pixCode({txid: o.txid, amount: o.amount});
  const qr = 'data:image/svg+xml;base64,' + Buffer.from(await QRCode.toString(code, {type: 'svg', margin: 1})).toString('base64');
  const f = flashes.get(req.csrf); flashes.delete(req.csrf);
  res.send(V.orderPage({user: req.user, csrf: req.csrf, o, qr, code, pix: PIX, done: typeof f === 'string' ? f : null}));
});
app.post('/planos/pedido/:id/paguei', requireUser, checkCsrf, (req, res) => {
  const o = P.getOrder(req.params.id, req.user.id);
  if (o && P.claimOrder(o.id, req.user.id)) {
    audit(req.user.id, null, 'pedido_pago_aviso', o.plan, 'ok');
    for (const a of admins()) notify(getUserSec(a.id), `Kukylink: Pix de ${P.brl(o.amount)} para conferir`,
      `Chegou pedido novo! ${req.user.email} disse que pagou o plano ${P.PLANS[o.plan].name} (${P.brl(o.amount)}).\nPedido: ${o.txid}\n\nDá uma olhadinha no extrato e, se o dinheiro já caiu, confirma lá no admin pra liberar o plano.`,
      {kind: 'drippy', button: {label: 'Conferir pagamentos', url: BASE + '/admin/planos'}}).catch(() => {});
    flash(req, 'Aviso recebido! Assim que o Pix aparecer, liberamos o seu plano e avisamos você.');
  }
  res.redirect(303, '/planos/pedido/' + req.params.id);
});
app.post('/planos/pedido/:id/cancelar', requireUser, checkCsrf, (req, res) => {
  P.cancelOrder(req.params.id, req.user.id);
  res.redirect(303, '/planos');
});
app.get('/admin/planos', requireUser, requireAdmin, (req, res) => {
  const f = flashes.get(req.csrf); flashes.delete(req.csrf);
  res.send(V.adminPlansPage({user: req.user, csrf: req.csrf, pending: P.pendingOrders(), recent: P.recentOrders(), rev: P.revenue(), sold: P.infinitoSold(), left: P.infinitoLeft(), msg: typeof f === 'string' ? f : null}));
});
const planDone = (uid, plan, until) => (syncRoles(uid), notify(getUserSec(uid), plan === 'infinito' ? 'Kukylink: sua licença Infinito está ativa' : 'Kukylink: plano Pro ativado',
  plan === 'infinito' ? `Boas-vindas à realeza! Sua licença Infinito está ativa: tudo do Pro enquanto o Kukylink existir, sem mensalidade e sem renovar nada.\n\nObrigada de coração por apoiar a gente. Agora pode usar à vontade que eu cuido do resto.`
    : `Seu plano Pro ${P.PLANS[plan].name} está ativo até ${new Date(until).toLocaleDateString('pt-BR', {timeZone: 'America/Sao_Paulo'})}. Chamadas sem limite para uso normal, pode usar sem medo!\n\n${PayGw.enabled() ? 'Quando estiver perto de acabar, eu te aviso.' : 'Nada renova sozinho: quando estiver perto de acabar, é só renovar pelo painel.'} Obrigada por apoiar o Kukylink!`,
  {kind: 'drippy', button: {label: 'Ver meu plano', url: BASE + '/painel#plano'}, image: DRIPPY_IMG.coracao}).catch(() => {}));
app.post('/admin/planos/:id/confirmar', requireUser, requireAdmin, checkCsrf, (req, res) => {
  const r = P.confirmOrder(req.params.id, req.user.id);
  if (r.error) flash(req, r.error);
  else { audit(req.user.id, null, 'admin_pagamento_confirmado', r.order.txid, 'ok'); planDone(r.order.user_id, r.order.plan, r.until); flash(req, `Pagamento ${r.order.txid} confirmado e plano liberado.`); }
  res.redirect(303, '/admin/planos');
});
app.post('/admin/planos/:id/recusar', requireUser, requireAdmin, checkCsrf, (req, res) => {
  P.rejectOrder(req.params.id, req.user.id); flash(req, 'Pedido recusado.'); res.redirect(303, '/admin/planos');
});
app.post('/admin/planos/:id/devolver', requireUser, requireAdmin, checkCsrf, async (req, res) => {
  const r = P.refundOrder(req.params.id, req.user.id);
  if (r.error) flash(req, r.error);
  else {
    audit(req.user.id, null, 'admin_pagamento_devolvido', r.order.txid, 'ok'); syncRoles(r.order.user_id);
    if (r.order.gateway) { // FRENTE D: a one-off Pix is refunded through the API; a subscription is stopped and refunded in the panel
      const c = await Bill.refundForOrder(r.order.id);
      const sub = c.sub === 'cancelada' || c.sub === 'já cancelada' ? ' e assinatura cancelada no Mercado Pago' : c.sub === 'falhou' ? '. Não consegui cancelar a assinatura no Mercado Pago agora: cancele lá também (tento de novo todo dia)' : '';
      const money = c.refund === 'feito' ? `O Pix de ${P.brl(r.order.amount)} foi devolvido pelo Mercado Pago.`
        : c.refund === 'falhou' ? `Não consegui devolver o Pix pelo Mercado Pago (${c.why || 'erro'}): faça o reembolso de ${P.brl(r.order.amount)} no painel dele.`
          : `Faça o reembolso de ${P.brl(r.order.amount)} no painel do Mercado Pago, não por Pix.`;
      flash(req, `Pedido ${r.order.txid} devolvido no Kukylink${sub}. ${money}`);
    } else flash(req, `Pedido ${r.order.txid} devolvido. Faça o Pix de volta de ${P.brl(r.order.amount)} pelo banco.`);
  }
  res.redirect(303, '/admin/planos');
});
app.post('/admin/planos/dar', requireUser, requireAdmin, checkCsrf, (req, res) => {
  const u = userByEmail(req.body.email);
  if (!u) { flash(req, 'Conta não encontrada.'); return res.redirect(303, '/admin/planos'); }
  const r = P.grantPlan(u.id, String(req.body.plano));
  if (!r || r.error) flash(req, r?.error || 'Plano inválido.');
  else { audit(req.user.id, null, 'admin_plano_dado', `usuario ${u.id} ${String(req.body.plano).slice(0, 20)}`, 'ok'); planDone(u.id, String(req.body.plano), r.until); flash(req, `Plano ${req.body.plano} dado para ${u.email}.`); }
  res.redirect(303, '/admin/planos');
});
app.post('/admin/planos/encerrar', requireUser, requireAdmin, checkCsrf, (req, res) => {
  const u = userByEmail(req.body.email);
  if (!u) flash(req, 'Conta não encontrada.');
  else { P.endPlan(u.id); syncRoles(u.id); audit(req.user.id, null, 'admin_plano_encerrado', `usuario ${u.id}`, 'ok'); flash(req, `${u.email} voltou para o Free.`); }
  res.redirect(303, '/admin/planos');
});

// ---------- admin ----------
// Apps in test (APK, Windows installer): only admins download them, from a data folder outside git.
const APPS_DIR = process.env.KUKYLINK_APPS_DIR || (RS_DIR ? RS_DIR.replace(/kukylink-rs$/, 'apps-teste') : '');
const APP_FILE = /^kukylink-[a-z0-9_-]+(\.[0-9]+){0,3}\.(apk|exe|zip)$/;
const appSums = new Map();
function testApps() {
  if (!APPS_DIR) return [];
  let names = []; try { names = readdirSync(APPS_DIR).filter(n => APP_FILE.test(n)).sort(); } catch { return []; }
  return names.map(name => {
    const st = statSync(APPS_DIR + '/' + name), key = name + ':' + st.mtimeMs + ':' + st.size;
    if (!appSums.has(key)) appSums.set(key, createHash('sha256').update(readFileSync(APPS_DIR + '/' + name)).digest('hex'));
    return {name, size: st.size, date: st.mtimeMs, sha256: appSums.get(key)};
  });
}
app.get('/admin/apps/:file', requireUser, requireAdmin, (req, res) => {
  if (!APPS_DIR || !APP_FILE.test(req.params.file)) return res.sendStatus(404);
  audit(req.user.id, null, 'app_teste_baixado', req.params.file, 'ok');
  res.download(req.params.file, req.params.file, {root: APPS_DIR, dotfiles: 'deny', headers: {'Cache-Control': 'private, no-store'}}, e => { if (e && !res.headersSent) res.sendStatus(404); });
});
app.get('/admin', requireUser, requireAdmin, (req, res) => {
  const f = flashes.get(req.csrf); flashes.delete(req.csrf);
  res.send(V.adminPage({user: req.user, csrf: req.csrf, stats: stats(), mode: SIGNUP, newInvite: typeof f === 'object' ? f.invite : null,
    users: db.prepare('SELECT u.*, (SELECT count(*) FROM devices d WHERE d.user_id=u.id) devices FROM users u ORDER BY created_at').all(),
    invites: db.prepare('SELECT * FROM invites WHERE uses_left>0 ORDER BY created_at DESC').all(),
    support: db.prepare('SELECT * FROM support ORDER BY done, ts DESC LIMIT 100').all(), apps: testApps()}));
});
app.post('/admin/convites', requireUser, requireAdmin, checkCsrf, (req, res) => {
  const code = userCode(), uses = Math.min(Math.max(parseInt(req.body.usos) || 1, 1), 100);
  db.prepare('INSERT INTO invites VALUES(?,?,?,?,?,?)').run(code, req.user.id, String(req.body.nota || '').slice(0, 60), uses, now(), now() + 30 * 864e5);
  flashes.set(req.csrf, {invite: code}); res.redirect(303, '/admin');
});
app.get('/admin/trafego', requireUser, requireAdmin, (req, res) => {
  const period = [7, 30, 90].includes(Number(req.query.periodo)) ? Number(req.query.periodo) : 7;
  const st = stats();
  res.send(V.trafficPage({user: req.user, csrf: req.csrf, r: T.report(period), online: {on: st.online, total: st.devices}, saved: req.query.ok === '1'}));
});
app.get('/admin/trafego.json', requireUser, requireAdmin, (_q, res) => res.json(T.liveStats()));
// Mass-export watch (privacy checklist): every export of personal data is audited by who and what (never the content), and when someone
// exports too often in one hour, every admin gets a notice (at most one per hour).
let lastExportAlert = 0;
function exportWatch(req, what, perHour) {
  audit(req.user.id, null, 'dados_exportados', what, 'ok');
  const n = db.prepare("SELECT count(*) n FROM audit WHERE action='dados_exportados' AND user_id=? AND ts>?").get(req.user.id, now() - 3600e3).n;
  if (n < perHour || now() - lastExportAlert < 3600e3) return;
  lastExportAlert = now(); audit(req.user.id, null, 'alerta_exportacao', what + ' x' + n, 'ok');
  for (const a of db.prepare('SELECT id FROM users WHERE is_admin=1 AND disabled=0').all())
    notify(getUserSec(a.id) || a, 'Kukylink: muitas exportações de dados', `A conta ${req.user.id.slice(0, 8)} exportou dados (${what}) ${n} vezes na última hora. Confira em Admin, Tráfego, ou na tabela de auditoria. Se não foi você nem alguém da equipe, troque as senhas e encerre as sessões.`).catch(() => {});
}
app.get('/admin/trafego.csv', requireUser, requireAdmin, (req, res) => {
  const period = Math.min(Math.max(Number(req.query.periodo) || 30, 1), 400);
  exportWatch(req, 'trafego.csv', 3);
  res.set({'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': `attachment; filename="kukylink-trafego-${period}d.csv"`}).send(T.csv(period));
});
app.post('/admin/trafego/config', requireUser, requireAdmin, checkCsrf, (req, res) => {
  const b = req.body, num = (v, min, max) => Math.min(Math.max(Number(String(v).replace(',', '.')) || 0, min), max);
  T.setSetting('mode', b.mode === 'unlimited' ? 'unlimited' : 'limited');
  T.setSetting('franchise_tb', num(b.franchise_tb, 0.1, 1000));
  T.setSetting('user_quota_gb', num(b.user_quota_gb, 0, 100000));
  T.setSetting('alert_pct', num(b.alert_pct, 10, 100));
  T.setSetting('rate_per_min', Math.round(num(b.rate_per_min, 10, 100000)));
  T.setSetting('auto_block', b.auto_block === '1' ? '1' : '0');
  audit(req.user.id, null, 'admin_trafego_config', '', 'ok');
  res.redirect(303, '/admin/trafego?ok=1');
});
app.post('/admin/usuarios/:id/franquia', requireUser, requireAdmin, checkCsrf, (req, res) => {
  const v = String(req.body.gb ?? '').trim().replace(',', '.');
  T.setSetting('quota:' + req.params.id, v === '' ? '' : String(Math.max(Number(v) || 0, 0)));
  res.redirect(303, '/admin/trafego?ok=1');
});
app.post('/admin/suporte/:id/resolver', requireUser, requireAdmin, checkCsrf, (req, res) => {
  db.prepare('UPDATE support SET done=1 WHERE id=?').run(Number(req.params.id)); res.redirect(303, '/admin');
});
app.post('/admin/convites/:code/apagar', requireUser, requireAdmin, checkCsrf, (req, res) => {
  db.prepare('DELETE FROM invites WHERE code=?').run(req.params.code); res.redirect(303, '/admin');
});
app.post('/admin/usuarios/:id/:acao', requireUser, requireAdmin, checkCsrf, (req, res) => {
  if (req.params.id !== req.user.id && ['ativar', 'desativar'].includes(req.params.acao)) {
    const off = req.params.acao === 'desativar' ? 1 : 0;
    db.prepare('UPDATE users SET disabled=? WHERE id=?').run(off, req.params.id);
    if (off) { db.prepare('DELETE FROM sessions WHERE user_id=?').run(req.params.id); db.prepare('DELETE FROM oauth_tokens WHERE user_id=?').run(req.params.id); }
    audit(req.user.id, null, 'admin_' + req.params.acao, req.params.id, 'ok');
  }
  res.redirect(303, '/admin');
});

// === FRENTE C === Oficina: Pro-only posts (src/blog.mjs) and the announcement in the Discord #oficina channel
{
  const siteUser = req => req.user && req.user.age === 'ok' ? req.user : null;
  const canRead = u => !!u && (u.admin || P.tier(u.id).pro);
  const notFound = res => res.status(404).send(V.errorPage('Post não encontrado', 'Esse post não existe ou saiu do ar.'));
  app.get(['/blog', '/blog/*rest'], (req, res) => res.redirect(301, req.originalUrl.replace(/^\/blog/, '/oficina')));
  app.get('/oficina', (req, res) => { const u = siteUser(req); res.send(VB.blogList({user: u, posts: B.published(), canRead: canRead(u)})); });
  app.get('/oficina/arquivo/:slug/:file', (req, res) => {
    const u = siteUser(req), p = B.get(req.params.slug);
    if (!p || (p.status !== 'publicado' && !u?.admin)) return res.status(404).send('Não encontrado');
    const f = B.attachment(p, req.params.file);
    if (!f) return res.status(404).send('Não encontrado');
    // the cover of a published post is public (list, Discord card); everything else is for Pro
    if (!canRead(u) && !(p.capa === req.params.file && B.isImage(p.capa))) return res.status(403).send('Exclusivo para Pro.');
    res.set({'Content-Type': B.typeOf(req.params.file), 'Content-Disposition': `attachment; filename="${req.params.file}"`, 'Cache-Control': 'private, max-age=300'});
    res.sendFile(f, {dotfiles: 'deny'});
  });
  app.get('/oficina/:slug', (req, res) => {
    const u = siteUser(req), p = B.get(req.params.slug);
    if (!p || (p.status !== 'publicado' && !u?.admin)) return notFound(res);
    res.send(VB.blogPost({user: u, p, canRead: canRead(u)}));
  });
  const announcePost = async p => {
    try {
      const r = await dcCall('POST', '/oficina', {base: BASE, slug: p.slug, title: p.titulo, summary: p.resumo || '', url: `${BASE}/oficina/${p.slug}`,
        image: p.capa && B.isImage(p.capa) ? `${BASE}/oficina/arquivo/${p.slug}/${encodeURIComponent(p.capa)}` : null});
      return !!r?.ok;
    } catch { return false; }
  };
  const takeFlash = req => { const f = flashes.get(req.csrf); flashes.delete(req.csrf); return typeof f === 'string' ? f : null; };
  app.get('/admin/oficina', requireUser, requireAdmin, (req, res) => res.send(VB.adminBlog({user: req.user, csrf: req.csrf, posts: B.list(), msg: takeFlash(req)})));
  app.post('/admin/oficina/novo', requireUser, requireAdmin, checkCsrf, (req, res) => {
    const titulo = String(req.body.titulo || '').trim().slice(0, 140);
    let slug = B.slugify(titulo) || 'post', n = 1;
    while (B.get(slug)) slug = `${B.slugify(titulo).slice(0, 74) || 'post'}-${++n}`;
    try { B.save(slug, {titulo, status: 'rascunho', data: B.today()}, ''); } catch (e) { flash(req, e.message); return res.redirect(303, '/admin/oficina'); }
    res.redirect(303, '/admin/oficina/' + slug);
  });
  app.get('/admin/oficina/:slug', requireUser, requireAdmin, (req, res) => {
    const p = B.get(req.params.slug); if (!p) return notFound(res);
    res.send(VB.adminBlogEdit({user: req.user, csrf: req.csrf, p, msg: takeFlash(req)}));
  });
  app.post('/admin/oficina/:slug/:acao', requireUser, requireAdmin, checkCsrf, async (req, res) => {
    const p = B.get(req.params.slug); if (!p) return notFound(res);
    const b = req.body, s = (v, n) => String(v ?? '').slice(0, n), back = () => res.redirect(303, '/admin/oficina/' + p.slug);
    if (req.params.acao === 'salvar') {
      B.update(p.slug, {titulo: s(b.titulo, 140), resumo: s(b.resumo, 300), tags: s(b.tags, 200), capa: s(b.capa, 120).trim(), body: s(b.corpo, 200000)});
      flash(req, 'Salvo.');
    } else if (req.params.acao === 'publicar') {
      const np = B.update(p.slug, {status: 'publicado', motivo: '', data: p.status === 'publicado' ? p.data : B.today()});
      audit(req.user.id, null, 'admin_oficina_publicado', p.slug, 'ok');
      let note = '';
      if (!np.anunciado) { if (await announcePost(np)) { B.update(p.slug, {anunciado: 'sim'}); note = ' Anunciado no Discord.'; } else note = ' O Discord não respondeu: o anúncio não foi feito.'; }
      flash(req, 'Publicado.' + note);
    } else if (req.params.acao === 'recusar') {
      B.update(p.slug, {status: 'recusado', motivo: s(b.motivo, 200).trim() || 'Sem motivo'});
      audit(req.user.id, null, 'admin_oficina_recusado', p.slug, 'ok'); flash(req, 'Recusado.');
    } else if (req.params.acao === 'rascunho') {
      B.update(p.slug, {status: 'rascunho'}); flash(req, 'Voltou para rascunho.');
    } else return notFound(res);
    back();
  });
}
// === fim FRENTE C ===

app.use((req, res) => res.status(404).send(V.errorPage('Página não encontrada', 'Esse endereço não existe.')));
app.use((err, req, res, _next) => {
  if (err.type === 'entity.too.large') return res.status(413).json({error: 'payload too large'});
  if (err.type === 'entity.parse.failed') return res.status(400).json({error: 'invalid json'});
  console.error(err); if (!res.headersSent) res.status(500).send(V.errorPage('Erro', 'Algo deu errado. Tente de novo.'));
});

cleanup(); T.cleanupTraffic(); cleanupSecurity(); P.cleanupOrders(); setInterval(() => { cleanup(); T.cleanupTraffic(); cleanupSecurity(); P.cleanupOrders(); Bugs.cleanupBugs(); }, 3600e3).unref();
T.startMonitor();
app.listen(PORT, '127.0.0.1', () => console.log(`kukylink ${VERSION} em 127.0.0.1:${PORT} (${BASE}, cadastro: ${SIGNUP})`));
